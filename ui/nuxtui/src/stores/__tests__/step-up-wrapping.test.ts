import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  chatsList: vi.fn(),
  discardFailed: vi.fn(),
  readUiState: vi.fn(),
  retryFailed: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of } = await import('rxjs');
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
  const mergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = mergePatch(base[key], value as Record<string, unknown>);
      } else {
        base[key] = value;
      }
    }
    return base;
  };
  const sync = {
    isSupported: () => true,
    status$: of(status),
    auth: { stepUp: mocks.stepUp },
    observeChats: () => of([]),
    observeRecords: () => of([]),
    observeUiState: () => of([]),
    observeOutbox: () => of([]),
    observeUiStateHydrated: () => of(false),
    retryFailed: mocks.retryFailed,
    discardFailed: mocks.discardFailed,
    readUiState: mocks.readUiState,
    chats: {
      list: mocks.chatsList,
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  };
  return { BOOTING_SYNC_STATUS, applyMergePatch: mergePatch, sync };
});

import { useChatsStore } from '../chats';
import { useSessionStore } from '../session';
import { useUiStateStore } from '../uiState';

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function stepUpRequiredError(): { status: number; code: string; message: string } {
  return { status: 403, code: 'step_up_required', message: 'verify your session' };
}

function chatFixture() {
  return {
    id: 'c1',
    name: 'Chat One',
    created_at: 1,
    updated_at: 2,
    revision: 1,
    settings: {
      values: {},
      revision: 1,
      updated_at: 1,
    },
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.chatsList.mockReset();
  mocks.discardFailed.mockReset();
  mocks.readUiState.mockReset();
  mocks.retryFailed.mockReset();
  mocks.stepUp.mockReset();
  mocks.stepUp.mockResolvedValue({ step_up: true });
});

describe('store step-up wrapping', () => {
  it('retries a wrapped store action once after verified step-up', async () => {
    const store = useChatsStore();
    const session = useSessionStore();
    mocks.chatsList
      .mockRejectedValueOnce(stepUpRequiredError())
      .mockResolvedValueOnce({ chats: [chatFixture()] });

    const pending = store.refresh();
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    expect(store.error).toBeNull();

    await expect(session.submitStepUp('localpass1')).resolves.toBe(true);
    const result = await pending;
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: 'localpass1' });
    expect(mocks.chatsList).toHaveBeenCalledTimes(2);
    expect(result?.map((chat) => chat.id)).toEqual(['c1']);
    expect(store.error).toBeNull();
  });

  it('surfaces the step_up_required error without retrying when the prompt is cancelled', async () => {
    const store = useChatsStore();
    const session = useSessionStore();
    mocks.chatsList.mockRejectedValueOnce(stepUpRequiredError());

    const pending = store.refresh();
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    session.cancelStepUp();
    expect(await pending).toBeNull();
    expect(mocks.chatsList).toHaveBeenCalledTimes(1);
    expect(mocks.stepUp).not.toHaveBeenCalled();
    expect(store.error?.code).toBe('step_up_required');
  });
});

describe('ui-state failed-write refresh step-up gate', () => {
  it('requires step-up for the refresh after discard and surfaces the error when cancelled', async () => {
    const ui = useUiStateStore();
    const session = useSessionStore();
    mocks.discardFailed.mockResolvedValueOnce(true);
    mocks.readUiState.mockRejectedValueOnce(stepUpRequiredError());

    const pending = ui.discardFailedWrite(11);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    session.cancelStepUp();
    await expect(pending).resolves.toBe(true);
    expect(mocks.readUiState).toHaveBeenCalledTimes(1);
    expect(mocks.stepUp).not.toHaveBeenCalled();
    expect(ui.errors._outbox?.code).toBe('step_up_required');
  });

  it('refreshes authoritative UI state after verified step-up', async () => {
    const ui = useUiStateStore();
    const session = useSessionStore();
    mocks.discardFailed.mockResolvedValueOnce(true);
    mocks.readUiState
      .mockRejectedValueOnce(stepUpRequiredError())
      .mockResolvedValueOnce({ rows: [] });

    const pending = ui.discardFailedWrite(12);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    await expect(session.submitStepUp('localpass1')).resolves.toBe(true);
    await expect(pending).resolves.toBe(true);
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: 'localpass1' });
    expect(mocks.readUiState).toHaveBeenCalledTimes(2);
    expect(ui.errors._outbox).toBeUndefined();
  });
});
