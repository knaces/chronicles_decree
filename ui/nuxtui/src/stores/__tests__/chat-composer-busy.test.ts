import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { BehaviorSubject, Subject } from 'rxjs';
import type { JobDoc, OutboxRow, RecordDoc } from '@/sync';
import type { Party, PromptContextResponse } from '../../contracts/wire.generated';

// Chat-store composer busy over outbox send rows: a row stranded inflight by a
// dead worker (fresh lease, ownership boot skipped its reclaim) while its job
// already reached a terminal state after reload-resume must not read as an
// in-flight generation.

const mocks = vi.hoisted(() => ({
  outbox$: undefined as unknown as BehaviorSubject<OutboxRow[]>,
  jobs$: undefined as unknown as BehaviorSubject<JobDoc[]>,
  open: vi.fn(),
  contextPreview: vi.fn(),
  partyGet: vi.fn(),
  runCommand: vi.fn(),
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
    observeChatRows: () => of([]),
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
      runCommand: mocks.runCommand,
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
    UI_OWNER_ID: 'nuxtui',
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
    written: true,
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

describe('composer busy over stale outbox send rows', () => {
  it('an inflight send row whose job is done reads idle (reload-resume orphan)', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.outbox$.next([strandedRow()]);
    mocks.jobs$.next([jobDoc({ state: 'done' })]);
    await vi.waitFor(() => expect(chat.isGenerating).toBe(false));
    expect(chat.composerBusy).toBe('idle');
    expect(chat.composerPhase).toBe('idle');
    expect(chat.canStop).toBe(false);
  });

  it('the same inflight row reads busy while its job is running', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.outbox$.next([strandedRow()]);
    mocks.jobs$.next([jobDoc({ state: 'running' })]);
    await vi.waitFor(() => expect(chat.isGenerating).toBe(true));
    expect(chat.composerBusy).toBe('running');
    expect(chat.composerPhase).toBe('running');
  });

  it('an inflight send row without a job mirror yet still reads busy', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.outbox$.next([strandedRow({ jobId: 'j-missing' })]);
    mocks.jobs$.next([]);
    await vi.waitFor(() => expect(chat.isGenerating).toBe(true));
    expect(chat.composerPhase).toBe('sending');
  });

  it('ending a reading aloud does not read as stopping the reply', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.jobs$.next([
      jobDoc(),
      jobDoc({ id: 'j-say', kind: 'tts', action_id: 'say' }),
    ]);
    const cancel = (id: string) =>
      strandedRow({ actionType: 'cancel', group: 'chat:c1:cancel', jobId: undefined, payload: { action_id: id } });
    mocks.outbox$.next([cancel('say')]);
    await vi.waitFor(() => expect(chat.composerPhase).toBe('running'));
    mocks.outbox$.next([cancel('other')]);
    await vi.waitFor(() => expect(chat.composerPhase).toBe('stopping'));
  });
});

describe('editing a stored value', () => {
  const record = { ext_uid: 'demo.a', namespace: 'stats', entry: 'The "Wall"', revision: 4, value: { hp: 3 } } as unknown as Parameters<
    ReturnType<typeof useChatStore>['setStoredValue']
  >[0];

  it('sends one /store set with the revision that was read, and returns the error text', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.runCommand.mockResolvedValueOnce({ kind: 'toast', message: 'stored' });
    expect(await chat.setStoredValue(record, { hp: 5 })).toBeNull();
    expect(mocks.runCommand).toHaveBeenCalledWith('c1', {
      text: '/store demo.a stats "The \\"Wall\\"" set --rev 4 {"hp":5}',
    });
    mocks.runCommand.mockResolvedValueOnce({ kind: 'error', message: 'hp must be a number' });
    expect(await chat.setStoredValue(record, { hp: 'x' })).toBe('hp must be a number');
  });

  it('is refused while a reply is being written', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.outbox$.next([strandedRow()]);
    mocks.jobs$.next([jobDoc({ state: 'running' })]);
    await vi.waitFor(() => expect(chat.isGenerating).toBe(true));
    expect(await chat.setStoredValue(record, { hp: 5 })).toContain('once the reply is finished');
    expect(mocks.runCommand).not.toHaveBeenCalled();
  });
});
