import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { BehaviorSubject, Subject } from 'rxjs';
import type { JobDoc, OutboxRow, RecordDoc } from '@/sync';
import type { Party, PromptContextResponse } from '../../contracts/wire.generated';

// A Continue that waits in the outbox makes the chat busy like a send does.

const mocks = vi.hoisted(() => ({
  outbox$: undefined as unknown as BehaviorSubject<OutboxRow[]>,
  jobs$: undefined as unknown as BehaviorSubject<JobDoc[]>,
  open: vi.fn(),
  contextPreview: vi.fn(),
  partyGet: vi.fn(),
  rows$: undefined as unknown as BehaviorSubject<unknown[]>,
  continueChat: vi.fn(async () => ({ messageKey: 'mk-cont' })),
  imageChat: vi.fn(async () => ({ messageKey: 'mk-image' })),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject, Subject, of } = await import('rxjs');
  const { createMirrorMock } = await import('./mirror-mock');
  const mirror = createMirrorMock();
  const outbox$ = new BehaviorSubject<OutboxRow[]>([]);
  const jobs$ = new BehaviorSubject<JobDoc[]>([]);
  const never$ = new Subject<unknown>();
  const party$ = new Subject<RecordDoc<Party> | undefined>();
  mocks.outbox$ = outbox$;
  mocks.jobs$ = jobs$;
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
  const chatState = {
    chat: { id: 'c1', name: 'Chat 1', created_at: 1, updated_at: 1, revision: 1 },
    settings: { values: {}, revision: 0, updated_at: 1 },
    rows: [],
    has_more_rows: false,
    images: [],
    actions: [],
    jobs: [],
    stages: [],
  };
  mocks.open.mockResolvedValue(chatState);
  const contextState: PromptContextResponse = {
    chat_id: 'c1',
    blocks: [],
    main: [],
    budget: null,
    lore_activation: null,
    party_prompts: {},
    prefix_hash: 'prefix-1',
    previous_response_id: '',
    prompt_cache_key: 'cache-1',
    token_estimate: 0,
    warnings: [],
  };
  mocks.contextPreview.mockResolvedValue(contextState);
  const partyFixture: Party = {
    created_at: 1,
    members: [],
    fallback: 'none', order: 'roster',
    response_mode: 'parallel',
    revision: 1,
    universe_reaction: 'off',
    updated_at: 1,
    user: { character_id: '', name: 'User' },
  };
  mocks.partyGet.mockResolvedValue(partyFixture);
  const sync = {
    isSupported: () => true,
    status$: of(status),
    observeChats: () => of([]),
    observeChat: () => never$.asObservable(),
    observeChatRows: () => (mocks.rows$ = new BehaviorSubject<unknown[]>([])).asObservable(),
    observeChatImages: () => of([]),
    observeLiveForChat: () => of([]),
    observeChatJobs: () => jobs$.asObservable(),
    observeDraft: () => of(undefined),
    observeOutbox: () => outbox$.asObservable(),
    observeUiState: () => of([]),
    observeUiStateHydrated: () => of(false),
    observeRecords: mirror.observeRecords,
    observeRecord: (kind: string, id: string) =>
      kind === 'party' ? party$.asObservable() : mirror.observeRecord(kind, id),
    getDraft: vi.fn(async () => ''),
    setDraft: vi.fn(async () => undefined),
    clearDraft: vi.fn(async () => undefined),
    continueChat: mocks.continueChat,
    imageChat: mocks.imageChat,
    sendChat: vi.fn(async () => ({ messageKey: 'mk-send-1' })),
    stopChat: vi.fn(async () => ({ messageKey: 'mk-cancel-1' })),
    stopAndSendChat: vi.fn(async () => ({
      cancel: { messageKey: 'mk-cancel-1' },
      send: { messageKey: 'mk-send-1' },
    })),
    writeUiStateValue: vi.fn(async () => ({ row: {}, outbox: {} })),
    retryFailed: vi.fn(async () => true),
    discardFailed: vi.fn(async () => true),
    providers: mirror.providers({ connections: { list: vi.fn(async () => []) } }),
    profile: mirror.profile({ effective: { get: vi.fn(async () => ({ values: {} })) } }),
    prompting: {
      tokens: { count: vi.fn(async () => ({ counts: [0], encoding: 'cl100k' })) },
    },
    chats: {
      open: mocks.open,
      contextPreview: mocks.contextPreview,
      partyGet: mocks.partyGet,
      partyUpdate: vi.fn(),
      search: vi.fn(async () => ({ hits: [] })),
      updateSettings: vi.fn(),
      loadOlderRows: vi.fn(),
      loadOlderImages: vi.fn(),
      updateRow: vi.fn(),
      deleteRow: vi.fn(),
      deleteRowsRange: vi.fn(),
      moveRow: vi.fn(),
      branch: vi.fn(),
      selectVariant: vi.fn(),
      removeVariant: vi.fn(),
      runCommand: vi.fn(),
      cacheIntent: vi.fn(async () => undefined),
    },
    auth: { stepUp: vi.fn() },
  };
  return {
    BOOTING_SYNC_STATUS,
    sync,
    applyMergePatch: (target: unknown) => target,
    isPlainJsonObject: (value: unknown) =>
      typeof value === 'object' && value !== null && !Array.isArray(value),
    SINGLETON_RECORD_ID: 'default',
    RECORD_KINDS: [],
    UI_NAMESPACES: {
      layout: 'ui.layout',
      prefs: 'ui.prefs',
      editor: 'ui.editor',
      surfaces: 'ui.surfaces',
      windows: 'ui.windows',
    },
  };
});

import { useChatStore } from '../chat';

function strandedRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    seq: 3,
    messageKey: 'chat:c1:send:3',
    group: 'chat:c1:turn',
    intentKind: 'action-stream',
    method: 'POST',
    path: '/chats/c1/actions',
    actionType: 'send',
    payload: { text: 'third' },
    chatId: 'c1',
    jobId: 'j-resume',
    state: 'inflight',
    attempts: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function jobDoc(overrides: Record<string, unknown> = {}): JobDoc {
  return {
    id: 'j-resume',
    kind: 'reply',
    state: 'running',
    localUpdatedAt: 1,
    ...overrides,
  } as unknown as JobDoc;
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.outbox$.next([]);
  mocks.jobs$.next([]);
});

describe('a second press while the first waits', () => {
  it('does not queue Continue twice', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.rows$.next([
      { id: 'u1', chatId: 'c1', role: 'user', text: 'hi', position: 1, turn: 1, revision: 1, created_at: 1, updated_at: 1, meta: {} },
      { id: 'a1', chatId: 'c1', role: 'assistant', text: 'yo', position: 2, turn: 1, revision: 1, created_at: 1, updated_at: 1, meta: {} },
    ]);
    await vi.waitFor(() => expect(chat.canContinue).toBe(true));
    expect((await chat.continueTail()).ok).toBe(true);
    mocks.outbox$.next([strandedRow({ actionType: 'continue', state: 'pending', jobId: undefined, payload: {} })]);
    await new Promise((r) => setTimeout(r, 20));
    expect.soft(chat.canStop, 'Stop offered').toBe(true);
    expect.soft(chat.isGenerating, 'busy').toBe(true);
    await chat.continueTail();
    expect(mocks.continueChat).toHaveBeenCalledTimes(1);
  });
});

describe('a picture', () => {
  it('names the turn it was asked for, or follows the message still on its way', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.rows$.next([
      { id: 'u1', chatId: 'c1', role: 'user', text: 'hi', position: 1, turn: 1, revision: 1, created_at: 1, updated_at: 1, meta: {} },
      { id: 'a1', chatId: 'c1', role: 'assistant', text: 'yo', position: 2, turn: 1, revision: 1, created_at: 1, updated_at: 1, meta: {} },
    ]);
    await vi.waitFor(() => expect(chat.canContinue).toBe(true));
    await chat.generateImage({ mode: 'scene' });
    expect(mocks.imageChat).toHaveBeenLastCalledWith(
      'c1',
      { anchor_turn_id: 'u1', mode: 'scene' },
      expect.objectContaining({ afterMessageKey: undefined }),
    );
    mocks.outbox$.next([strandedRow({ state: 'pending', jobId: undefined })]);
    await vi.waitFor(() => expect(chat.pendingSends).toHaveLength(1));
    await chat.generateImage({ mode: 'scene' });
    expect(mocks.imageChat).toHaveBeenLastCalledWith(
      'c1',
      { mode: 'scene' },
      expect.objectContaining({ afterMessageKey: 'chat:c1:send:3' }),
    );
  });
});
