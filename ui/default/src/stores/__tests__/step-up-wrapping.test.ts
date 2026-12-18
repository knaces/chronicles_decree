import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { OutboxRow } from '@/sync';

const mocks = vi.hoisted(() => ({
  outbox$: undefined as unknown as { next: (rows: OutboxRow[]) => void },
  reorder: vi.fn(),
  retryFailed: vi.fn(),
  discardFailed: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BehaviorSubject, of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const outbox$ = new BehaviorSubject<OutboxRow[]>([]);
  mocks.outbox$ = outbox$;
  const sync = {
    isSupported: () => true,
    status$: of(status),
    auth: { stepUp: mocks.stepUp },
    observeChats: () => of([]),
    observeChat: () => of(undefined),
    observeChatRows: () => of([]),
    observeChatImages: () => of([]),
    observeLiveForChat: () => of([]),
    observeChatJobs: () => of([]),
    observeDraft: () => of(undefined),
    observeOutbox: () => outbox$.asObservable(),
    observeUiState: () => of([]),
    observeUiStateHydrated: () => of(false),
    observeRecords: () => of([]),
    observeRecord: () => of(undefined),
    observeExtensions: () => of([]),
    observeJobs: () => of([]),
    observeLive: () => of(undefined),
    observeMeta: () => of(undefined),
    getDraft: vi.fn(async () => ''),
    setDraft: vi.fn(async () => {}),
    clearDraft: vi.fn(async () => {}),
    retryFailed: mocks.retryFailed,
    discardFailed: mocks.discardFailed,
    chats: {
      list: vi.fn(async () => ({ chats: [] })),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    library: {
      lorebooks: {
        entries: {
          list: vi.fn(),
          create: vi.fn(),
          update: vi.fn(),
          delete: vi.fn(),
          reorder: mocks.reorder,
        },
      },
    },
  };
  return {
    sync,
    SINGLETON_RECORD_ID: 'default',
    chatBookKey: (chatId: string, bookId: string) =>
      `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}`,
    chatEntryScopePrefix: (chatId: string, bookId: string) =>
      `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}:`,
    chatScopeOfRecordId: () => null,
    chatScopePrefix: (chatId: string) => `${encodeURIComponent(chatId)}:`,
  };
});

import { useChatStore } from '../chat';
import { useLorebookStore } from '../lorebook';
import { useSessionStore } from '../session';

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function stepUpRequiredError(): { status: number; code: string; message: string } {
  return { status: 403, code: 'step_up_required', message: 'verify your session' };
}

function failedStepUpRow(seq: number): OutboxRow {
  return {
    seq,
    messageKey: `chat:c1:send:${seq}`,
    group: 'chat:c1:turn',
    intentKind: 'action-stream',
    method: 'POST',
    path: '/chats/c1/actions',
    actionType: 'send',
    payload: { text: 'hello' },
    chatId: 'c1',
    state: 'failed',
    attempts: 1,
    error: {
      name: 'ApiError',
      status: 403,
      code: 'step_up_required',
      message: 'Verify your session',
      retryable: false,
      network: false,
    },
    createdAt: 1,
    updatedAt: 1,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.reorder.mockReset();
  mocks.retryFailed.mockReset();
  mocks.discardFailed.mockReset();
  mocks.stepUp.mockReset();
  mocks.stepUp.mockResolvedValue({ step_up: true });
  mocks.outbox$.next([]);
});

describe('store step-up wrapping', () => {
  it('retries a wrapped store action once after verified step-up', async () => {
    const store = useLorebookStore();
    const session = useSessionStore();
    mocks.reorder
      .mockRejectedValueOnce(stepUpRequiredError())
      .mockResolvedValueOnce([
        {
          id: 'a',
          book_id: 'b1',
          key: 'a',
          position: 0,
          spec: {},
          revision: 2,
          created_at: 1,
          updated_at: 1,
        },
      ]);

    const pending = store.reorderEntries('b1', ['a'], 5);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    expect(store.errors.b1).toBeNull();

    await expect(session.submitStepUp('localpass1')).resolves.toBe(true);
    const result = await pending;
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: 'localpass1' });
    expect(mocks.reorder).toHaveBeenCalledTimes(2);
    expect(result?.map((entry) => entry.id)).toEqual(['a']);
    expect(store.errors.b1).toBeNull();
  });

  it('surfaces the step_up_required error without retrying when the prompt is cancelled', async () => {
    const store = useLorebookStore();
    const session = useSessionStore();
    mocks.reorder.mockRejectedValueOnce(stepUpRequiredError());

    const pending = store.reorderEntries('b1', ['a'], 5);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    session.cancelStepUp();
    expect(await pending).toBeNull();
    expect(mocks.reorder).toHaveBeenCalledTimes(1);
    expect(mocks.stepUp).not.toHaveBeenCalled();
    expect(store.errors.b1?.code).toBe('step_up_required');
  });
});

describe('chat failed action retry gate', () => {
  it('requires step-up for a failed step_up_required row before retrying', async () => {
    const chat = useChatStore();
    const session = useSessionStore();
    mocks.outbox$.next([failedStepUpRow(1)]);
    await nextTick();

    const cancelled = chat.retryFailedAction(1);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    expect(mocks.retryFailed).not.toHaveBeenCalled();
    session.cancelStepUp();
    await expect(cancelled).resolves.toBe(false);
    expect(mocks.retryFailed).not.toHaveBeenCalled();
  });

  it('retries the failed row after verified step-up', async () => {
    const chat = useChatStore();
    const session = useSessionStore();
    mocks.outbox$.next([failedStepUpRow(2)]);
    await nextTick();
    mocks.retryFailed.mockResolvedValueOnce(true);

    const pending = chat.retryFailedAction(2);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    await expect(session.submitStepUp('localpass1')).resolves.toBe(true);
    await expect(pending).resolves.toBe(true);
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: 'localpass1' });
    expect(mocks.retryFailed).toHaveBeenCalledWith(2);
  });
});
