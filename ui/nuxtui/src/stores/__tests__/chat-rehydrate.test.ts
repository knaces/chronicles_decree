import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { Pinia } from 'pinia';
import { nextTick } from 'vue';
import type { Subject } from 'rxjs';
import type { ChatDoc, JobDoc, OutboxRow, RecordDoc } from '@/sync';
import type {
  Chat,
  ChatSearchHit,
  Party,
  PromptContextResponse,
} from '../../contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  outbox$: undefined as unknown as Subject<OutboxRow[]>,
  draft$: undefined as unknown as Subject<unknown>,
  chat$: undefined as unknown as Subject<unknown>,
  rows$: undefined as unknown as Subject<unknown[]>,
  images$: undefined as unknown as Subject<unknown[]>,
  live$: undefined as unknown as Subject<unknown[]>,
  jobs$: undefined as unknown as Subject<unknown[]>,
  regenerateChat: vi.fn(async (_id: string, _payload: unknown) => ({ messageKey: 'mk-regen-1' })),
  party$: undefined as unknown as Subject<RecordDoc<Party> | undefined>,
  open: vi.fn(),
  contextPreview: vi.fn(),
  partyGet: vi.fn(),
  search: vi.fn(),
  setDraft: vi.fn(async () => {}),
  clearDraft: vi.fn(async () => {}),
  getDraft: vi.fn(async () => ''),
  sendChat: vi.fn(async () => ({ messageKey: 'mk-send-1' })),
  stopChat: vi.fn(async () => ({ messageKey: 'mk-cancel-1' })),
  stopAndSendChat: vi.fn(async () => ({
    cancel: { messageKey: 'mk-cancel-1' },
    send: { messageKey: 'mk-send-1' },
  })),
  branch: vi.fn(),
  writeUiStateValue: vi.fn(async () => ({ row: {}, outbox: {} })),
  retryFailed: vi.fn(async () => true),
  discardFailed: vi.fn(async () => true),
  connectionsList: vi.fn(),
  profileEffective: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject, Subject, of } = await import('rxjs');
  const { createMirrorMock } = await import('./mirror-mock');
  const mirror = createMirrorMock();
  const outbox$ = new BehaviorSubject<OutboxRow[]>([]);
  const draft$ = new BehaviorSubject<unknown>(undefined);
  const chat$ = new BehaviorSubject<unknown>(undefined);
  const rows$ = new BehaviorSubject<unknown[]>([]);
  const images$ = new BehaviorSubject<unknown[]>([]);
  const live$ = new BehaviorSubject<unknown[]>([]);
  const jobs$ = new BehaviorSubject<unknown[]>([]);
  const party$ = new Subject<RecordDoc<Party> | undefined>();
  mocks.outbox$ = outbox$;
  mocks.draft$ = draft$;
  mocks.chat$ = chat$;
  mocks.rows$ = rows$;
  mocks.images$ = images$;
  mocks.live$ = live$;
  mocks.jobs$ = jobs$;
  mocks.party$ = party$;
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
  mocks.connectionsList.mockResolvedValue([
    {
      api_id: 'api1',
      context_size: 8192,
      created_at: 1,
      extra_headers: {},
      id: 'conn-1',
      max_concurrency: 2,
      model: 'gpt-4o-mini',
      name: 'Chat',
      options: {},
      party: {},
      provider_config: {},
      revision: 1,
      scroll: {},
      tokenizer: '',
      type: 'chat',
      updated_at: 1,
    },
  ]);
  mocks.profileEffective.mockResolvedValue({ values: {} });
  mocks.search.mockResolvedValue({ hits: [] });
  const applyMergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = applyMergePatch(base[key], value as Record<string, unknown>);
      } else {
        base[key] = value;
      }
    }
    return base;
  };
  const sync = {
    isSupported: () => true,
    status$: of(status),
    observeChats: () => of([]),
    observeChat: () => chat$.asObservable(),
    observeChatRows: () => rows$.asObservable(),
    observeChatImages: () => images$.asObservable(),
    observeLiveForChat: () => live$.asObservable(),
    observeChatJobs: () => jobs$.asObservable(),
    observeDraft: () => draft$.asObservable(),
    observeOutbox: () => outbox$.asObservable(),
    observeUiState: () => of([]),
    observeUiStateHydrated: () => of(false),
    observeRecords: mirror.observeRecords,
    observeRecord: (kind: string, id: string) => {
      if (kind === 'party') return party$.asObservable();
      return mirror.observeRecord(kind, id);
    },
    getDraft: mocks.getDraft,
    setDraft: mocks.setDraft,
    clearDraft: mocks.clearDraft,
    sendChat: mocks.sendChat,
    regenerateChat: mocks.regenerateChat,
    stopChat: mocks.stopChat,
    stopAndSendChat: mocks.stopAndSendChat,
    writeUiStateValue: mocks.writeUiStateValue,
    retryFailed: mocks.retryFailed,
    discardFailed: mocks.discardFailed,
    providers: mirror.providers({ connections: { list: mocks.connectionsList } }),
    profile: mirror.profile({ effective: { get: mocks.profileEffective } }),
    prompting: {
      tokens: { count: vi.fn(async () => ({ counts: [0], encoding: 'cl100k' })) },
    },
    chats: {
      open: mocks.open,
      contextPreview: mocks.contextPreview,
      partyGet: mocks.partyGet,
      partyUpdate: vi.fn(),
      search: mocks.search,
      updateSettings: vi.fn(),
      loadOlderRows: vi.fn(),
      loadOlderImages: vi.fn(),
      updateRow: vi.fn(),
      deleteRow: vi.fn(),
      deleteRowsRange: vi.fn(),
      moveRow: vi.fn(),
      branch: mocks.branch,
      selectVariant: vi.fn(),
      removeVariant: vi.fn(),
      runCommand: vi.fn(),
    },
    auth: { stepUp: vi.fn() },
  };
  return {
    BOOTING_SYNC_STATUS,
    sync,
    applyMergePatch,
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
import { useSettingsStore } from '../settings';
import { sync } from '@/sync';

function outboxRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    seq: 1,
    messageKey: 'chat:c1:send:1',
    group: 'chat:c1:turn',
    intentKind: 'action-stream',
    method: 'POST',
    path: '/chats/c1/actions',
    actionType: 'send',
    payload: { text: 'hello' },
    chatId: 'c1',
    state: 'failed',
    attempts: 0,
    error: {
      name: 'ApiError',
      code: 'validation',
      message: 'bad request',
      status: 400,
      retryable: false,
      network: false,
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function jobDoc(overrides: Record<string, unknown> = {}): JobDoc {
  return {
    id: 'job-1',
    kind: 'reply',
    state: 'running',
    localUpdatedAt: 1,
    ...overrides,
  } as unknown as JobDoc;
}

let pinia: Pinia;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.profileEffective.mockResolvedValue({ values: {} });
  mocks.outbox$.next([]);
  mocks.draft$.next(undefined);
  mocks.chat$.next(undefined);
  mocks.rows$.next([]);
  mocks.images$.next([]);
  mocks.live$.next([]);
  mocks.jobs$.next([]);
  pinia = createPinia();
  setActivePinia(pinia);
});

// The mocked observables are shared, so stop each test's stores from reacting
// to the next test's emissions.
afterEach(() => disposePinia(pinia));

describe('failed actions and the next action', () => {
  async function openReady() {
    mocks.profileEffective.mockResolvedValue({ values: { chat: { connection_id: 'conn-1' } } });
    const chat = useChatStore();
    await useSettingsStore().ensureLoaded();
    await chat.openChat('c1');
    return chat;
  }

  it('discards a never-accepted failed send before queueing the new one', async () => {
    const chat = await openReady();
    mocks.outbox$.next([outboxRow({ seq: 4 })]);
    await nextTick();
    chat.setDraft('second try');
    expect(chat.canSend).toBe(true);
    expect((await chat.send()).ok).toBe(true);
    expect(mocks.discardFailed).toHaveBeenCalledWith(4);
    expect(mocks.discardFailed.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.sendChat.mock.invocationCallOrder[0]!,
    );
  });

  it('blocks Send with a reason for other failed actions and discards nothing', async () => {
    const chat = await openReady();
    chat.setDraft('hello again');
    for (const row of [outboxRow({ actionType: 'regenerate' }), outboxRow({ jobId: 'job-9', written: true })]) {
      mocks.outbox$.next([row]);
      await nextTick();
      expect(chat.canSend).toBe(false);
      expect(chat.sendDisabledReason).toContain('Resolve the failed action above');
      expect((await chat.send('hello again')).ok).toBe(false);
    }
    expect(mocks.sendChat).not.toHaveBeenCalled();
    expect(mocks.discardFailed).not.toHaveBeenCalled();
  });

  it('sends a given text beside a draft, or with none', async () => {
    const chat = await openReady();
    expect(chat.canSend).toBe(false);
    expect(chat.sendBlockFor('Open the door')).toBeNull();
    chat.setDraft('half a thought');
    expect((await chat.send('Run')).ok).toBe(true);
    expect(chat.draftText).toBe('half a thought');
    chat.addToDraft('Hide');
    expect(chat.draftText).toBe('half a thought\nHide');
  });

  it('never drops an unsent message on behalf of a non-send action', async () => {
    const chat = await openReady();
    mocks.outbox$.next([outboxRow()]);
    await nextTick();
    const result = await chat.generateParty();
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toContain('Resolve the failed action above');
    expect(mocks.discardFailed).not.toHaveBeenCalled();
  });
});

describe('variant swipe', () => {
  it('regenerates the newest reply once and refuses while an action is queued', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    const base = {
      author: 'A', member_id: '', origin: '', meta: { phase: 'reply' }, turn_ordinal: 1,
      created_at: 1, updated_at: 1, revision: 1, variants: [], variant_index: 0,
    };
    mocks.rows$.next([
      { ...base, id: 'u1', position: 1, role: 'user', parent: '', text: 'hi' },
      { ...base, id: 'a1', position: 2, role: 'assistant', parent: 'u1', text: 'reply' },
    ]);
    await nextTick();
    expect(chat.canSwipeVariant('a1')).toBe(true);
    expect(chat.canSwipeVariant('u1')).toBe(false);

    const results = await Promise.all([chat.swipeVariant('a1'), chat.swipeVariant('a1')]);
    expect(results.map((result) => result.ok)).toEqual([true, false]);
    expect(mocks.regenerateChat).toHaveBeenCalledTimes(1);

    mocks.outbox$.next([outboxRow({ actionType: 'regenerate', state: 'pending', error: undefined })]);
    await nextTick();
    expect(chat.canSwipeVariant('a1')).toBe(false);
  });
});

describe('party reply swipe', () => {
  it('asks for a new version of that row only', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    const base = {
      author: 'A', member_id: '', origin: '', meta: { phase: 'reply' }, turn_ordinal: 1,
      created_at: 1, updated_at: 1, revision: 1, variants: [], variant_index: 0,
    };
    mocks.party$.next({ data: { members: [{ id: 'm1', name: 'Mira' }] } } as unknown as RecordDoc<Party>);
    mocks.rows$.next([
      { ...base, id: 'u1', position: 1, role: 'user', parent: '', text: 'hi' },
      { ...base, id: 'a1', position: 2, role: 'assistant', parent: 'u1', text: 'reply' },
      { ...base, id: 'p1', position: 3, role: 'assistant', parent: 'u1', text: 'words', origin: 'party', member_id: 'm1' },
    ]);
    await vi.waitFor(() => expect(chat.canSwipeVariant('p1')).toBe(true));
    expect(chat.isRewritableReply('a1')).toBe(false);
    expect((await chat.swipeVariant('p1')).ok).toBe(true);
    expect(mocks.regenerateChat).toHaveBeenCalledTimes(1);
    expect(mocks.regenerateChat.mock.calls[0]![1]).toEqual({ row_id: 'p1' });
  });
});

describe('variant selection', () => {
  it('selects and removes on any turn by row revision', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    const base = {
      author: 'A', member_id: '', origin: '', meta: { phase: 'reply' }, turn_ordinal: 1,
      created_at: 1, updated_at: 1, revision: 1, variants: [], variant_index: 0,
    };
    mocks.rows$.next([
      { ...base, id: 'u1', position: 1, role: 'user', parent: '', text: 'hi' },
      {
        ...base, id: 'a1', position: 2, role: 'assistant', parent: 'u1', text: 'two',
        revision: 4, variants: ['one', 'two'], variant_index: 1,
      },
      { ...base, id: 'u2', position: 3, role: 'user', parent: '', text: 'later', turn_ordinal: 2 },
    ]);
    await nextTick();
    expect(chat.nextVariantIndex('a1', -1)).toBe(0);
    expect(chat.nextVariantIndex('a1', 1)).toBeNull();
    expect(await chat.selectVariant('a1', 0)).toBe(true);
    expect(sync.chats.selectVariant).toHaveBeenCalledWith('c1', 'a1', { expected_revision: 4, index: 0 });
    expect(await chat.removeVariant('a1', 1)).toBe(true);
    expect(sync.chats.removeVariant).toHaveBeenCalledWith('c1', 'a1', { expected_revision: 4, index: 1 });
  });
});

describe('context preview refresh', () => {
  it('reloads once after a burst of row changes and after a text job settles, not mid-job', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    await vi.waitFor(() => expect(chat.contextPreview?.chat_id).toBe('c1'));
    await nextTick();
    mocks.contextPreview.mockClear();
    const row = (revision: number) => ({
      id: 'r1', position: 1, role: 'user', origin: '', text: 'x', author: 'User', member_id: '',
      parent: '', meta: { phase: 'reply' }, turn_ordinal: 1, created_at: 1, updated_at: revision,
      revision,
    });
    vi.useFakeTimers();
    try {
      mocks.rows$.next([row(1)]);
      await nextTick();
      mocks.rows$.next([row(2)]);
      await nextTick();
      expect(mocks.contextPreview).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(700);
      expect(mocks.contextPreview).toHaveBeenCalledTimes(1);

      mocks.jobs$.next([jobDoc({ chatId: 'c1', chat_id: 'c1', operation: 'send' })]);
      await nextTick();
      mocks.rows$.next([row(3)]);
      await nextTick();
      await vi.advanceTimersByTimeAsync(700);
      expect(mocks.contextPreview).toHaveBeenCalledTimes(1);

      mocks.jobs$.next([]);
      await nextTick();
      await vi.advanceTimersByTimeAsync(700);
      expect(mocks.contextPreview).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('pending send rehydration from outbox', () => {
  it('restores draft after reload for a failed pre-seal send and exposes recovery', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.outbox$.next([outboxRow()]);
    await nextTick();
    await vi.waitFor(() => expect(chat.draftText).toBe('hello'));
    expect(chat.error?.message).toBe('bad request');
    expect(chat.failedActionRows).toHaveLength(1);

    expect(await chat.retryFailedAction(1)).toBe(true);
    expect(mocks.retryFailed).toHaveBeenCalledWith(1);
    expect(chat.error).toBeNull();
    expect(await chat.discardFailedAction(1)).toBe(true);
    expect(mocks.discardFailed).toHaveBeenCalledWith(1);
  });

  it('records a post-seal send failure on the failed row and clears the error when discarded', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.outbox$.next([
      outboxRow({
        seq: 7,
        messageKey: 'chat:c1:send:sealed',
        state: 'failed',
        jobId: 'job-9',
        written: true,
        error: {
          name: 'ApiError',
          code: 'upstream',
          message: 'stream lost',
          status: 500,
          retryable: false,
          network: false,
          requestId: 'req-sealed',
        },
      }),
    ]);
    await nextTick();
    await vi.waitFor(() => expect(chat.error?.message).toBe('stream lost'));
    expect(chat.error?.requestId).toBe('req-sealed');
    expect(chat.failedActionRows).toHaveLength(1);
    expect(chat.failedActionRows[0]?.jobId).toBe('job-9');

    expect(await chat.discardFailedAction(7)).toBe(true);
    expect(mocks.discardFailed).toHaveBeenCalledWith(7);
    expect(chat.error).toBeNull();
  });

  it('clears the unchanged draft when a rehydrated inflight send was already accepted', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    chat.setDraft('hello');
    mocks.outbox$.next([outboxRow({ state: 'inflight', jobId: 'j1', written: true, error: undefined })]);
    await nextTick();
    await vi.waitFor(() => expect(chat.draftText).toBe(''));
  });

  it('tracks the party record reactively across windows', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.party$.next({
      kind: 'party',
      id: 'c1',
      updatedAt: 1,
      data: {
        members: [{ id: 'm1', name: 'Mira', enabled: true }],
        fallback: 'none', order: 'roster',
        response_mode: 'parallel',
        universe_reaction: 'off',
        user: { character_id: '', name: 'User' },
        created_at: 1,
        updated_at: 1,
        revision: 2,
      } as unknown as Party,
    } satisfies RecordDoc<Party>);
    await nextTick();
    await vi.waitFor(() => expect(chat.party?.revision).toBe(2));
    expect(chat.party?.members?.[0]?.name).toBe('Mira');
    expect(chat.hasEnabledParty).toBe(true);
  });

  it('knows a chat is stored before the server answered, and tells a list entry apart', async () => {
    const chat = useChatStore();
    mocks.open.mockImplementationOnce(() => new Promise(() => undefined));
    expect(chat.stored).toBeNull();
    void chat.openChat('c1');
    expect(chat.stored).toBe(false);
    mocks.chat$.next({ id: 'c1', name: 'Listed', synced_at: 0 } as ChatDoc);
    expect(chat.stored).toBe(false);
    mocks.chat$.next({ id: 'c1', name: 'Read', synced_at: 5 } as ChatDoc);
    expect(chat.stored).toBe(true);
    expect(chat.loading).toBe(true);
  });

  it('loads party and context preview on open and keeps context errors non-blocking', async () => {
    const chat = useChatStore();
    await expect(chat.openChat('c1')).resolves.toBe(true);
    await vi.waitFor(() => expect(chat.partyLoaded).toBe(true));
    expect(mocks.partyGet).toHaveBeenCalledWith('c1');
    await vi.waitFor(() => expect(chat.contextPreview?.chat_id).toBe('c1'));
    expect(chat.contextLoading).toBe(false);
    expect(chat.contextError).toBeNull();
    expect(mocks.contextPreview).toHaveBeenCalledWith('c1');
    expect(chat.imageUrl({ id: 'img1' })).toBe('/chats/c1/images/img1/bytes');
    expect(chat.imageUrl({ id: 'img 1' }, 'chat:1')).toBe(
      '/chats/chat%3A1/images/img%201/bytes',
    );

    mocks.contextPreview.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'context offline',
    });
    const preview = await chat.loadContextPreview();
    expect(preview).toBeNull();
    expect(chat.contextError?.message).toBe('context offline');
    expect(chat.contextPreview?.chat_id).toBe('c1');
    expect(chat.outOfSync).toBe(false);
  });

  it('searches the active chat with q/limit and clears locally on an empty query', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    const hit = { chat_id: 'c1' } as unknown as ChatSearchHit;
    mocks.search.mockResolvedValueOnce({ hits: [hit] });

    const hits = await chat.searchChat('  hello  ', { limit: 5 });
    expect(hits).toEqual([hit]);
    expect(mocks.search).toHaveBeenCalledWith('c1', { q: 'hello', limit: 5 });
    expect(chat.searchQuery).toBe('hello');
    expect(chat.searchHits).toEqual([hit]);
    expect(chat.searching).toBe(false);
    expect(chat.searchError).toBeNull();

    const cleared = await chat.searchChat('   ');
    expect(cleared).toEqual([]);
    expect(mocks.search).toHaveBeenCalledTimes(1);
    expect(chat.searchQuery).toBe('');
    expect(chat.searchHits).toEqual([]);
  });

  it('records search RPC failures in searchError and clears the searching flag', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.search.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'search unavailable',
    });

    const hits = await chat.searchChat('ember');

    expect(hits).toBeNull();
    expect(mocks.search).toHaveBeenCalledWith('c1', { q: 'ember' });
    expect(chat.searchError?.message).toBe('search unavailable');
    expect(chat.searching).toBe(false);
    expect(chat.searchQuery).toBe('ember');
  });
});

describe('sendSeq', () => {
  it('increments on an accepted send but not on rehydrated pending sends', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    expect(chat.sendSeq).toBe(0);

    mocks.outbox$.next([
      outboxRow({ state: 'pending', messageKey: 'chat:c1:send:rehydrated' }),
    ]);
    await nextTick();
    expect(chat.pendingSends.some((entry) => entry.messageKey === 'chat:c1:send:rehydrated')).toBe(
      true,
    );
    expect(chat.sendSeq).toBe(0);

    // Accept the rehydrated send so the composer is idle again.
    mocks.outbox$.next([outboxRow({ state: 'done', messageKey: 'chat:c1:send:rehydrated' })]);
    await nextTick();
    await vi.waitFor(() => expect(chat.pendingSends).toEqual([]));
    expect(chat.sendSeq).toBe(0);

    // A chat connection override + loaded profile settings make send state 'text'.
    await vi.waitFor(() => expect(useSettingsStore().loaded).toBe(true));
    const doc: ChatDoc = {
      id: 'c1',
      name: 'Chat 1',
      created_at: 1,
      updated_at: 1,
      revision: 1, active_at: 1, preview: {},
      settings: { values: { connection_id: 'conn-1' }, revision: 0, updated_at: 1 },
      has_more_rows: false,
      has_more_images: false,
      synced_at: 1,
    };
    mocks.chat$.next(doc);
    await nextTick();
    expect(chat.connectionOverrideId).toBe('conn-1');
    expect(chat.selectedConnectionId).toBe('conn-1');
    expect(chat.connectionValidity).toBe('ok');
    chat.setDraft('hello');
    expect(chat.sendState).toBe('text');

    const result = await chat.send();
    expect(result).toEqual({ ok: true, messageKey: 'mk-send-1' });
    expect(mocks.sendChat).toHaveBeenCalledTimes(1);
    expect(chat.sendSeq).toBe(1);
  });
});

describe('composerPhase transitions and Stop & Send duplicate guard', () => {
  it('keeps stop_and_send_pending once the cancel row is done while the job still runs', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    const running = jobDoc({ id: 'job-run', state: 'running' });
    mocks.jobs$.next([running]);
    await nextTick();
    expect(chat.composerPhase).toBe('running');

    // The active send's own outbox row stays inflight while its stream runs;
    // that alone must not be mistaken for a queued Stop & Send successor.
    const ownInflight = outboxRow({
      seq: 9,
      messageKey: 'chat:c1:send:own',
      group: 'chat:c1:turn',
      actionType: 'send',
      state: 'inflight',
      payload: { text: 'active' },
    });
    mocks.outbox$.next([ownInflight]);
    await nextTick();
    expect(chat.composerPhase).toBe('running');
    mocks.outbox$.next([]);
    await nextTick();

    const cancelPending = outboxRow({
      seq: 10,
      messageKey: 'chat:c1:cancel:1',
      group: 'chat:c1:cancel',
      actionType: 'cancel',
      state: 'pending',
    });
    const cancelDone = outboxRow({
      seq: 10,
      messageKey: 'chat:c1:cancel:1',
      group: 'chat:c1:cancel',
      actionType: 'cancel',
      state: 'done',
    });
    const sendPending = outboxRow({
      seq: 11,
      messageKey: 'chat:c1:send:2',
      group: 'chat:c1:turn',
      actionType: 'send',
      state: 'pending',
      payload: { text: 'successor' },
    });

    mocks.outbox$.next([cancelPending, sendPending]);
    await nextTick();
    expect(chat.composerPhase).toBe('stop_and_send_pending');

    // The cancel settled but the successor send is still pending and the
    // cancelled job is still running: stay queued (not plain running).
    mocks.outbox$.next([cancelDone, sendPending]);
    await nextTick();
    expect(chat.composerPhase).toBe('stop_and_send_pending');

    mocks.outbox$.next([cancelPending, sendPending]);
    await nextTick();
    expect(chat.composerPhase).toBe('stop_and_send_pending');

    mocks.outbox$.next([cancelPending]);
    await nextTick();
    expect(chat.composerPhase).toBe('stopping');

    mocks.outbox$.next([sendPending]);
    await nextTick();
    expect(chat.composerPhase).toBe('stop_and_send_pending');

    mocks.outbox$.next([]);
    await nextTick();
    expect(chat.composerPhase).toBe('running');

    mocks.jobs$.next([jobDoc({ id: 'job-queued', state: 'queued' })]);
    await nextTick();
    expect(chat.composerPhase).toBe('sending');

    mocks.jobs$.next([]);
    await nextTick();
    expect(chat.composerPhase).toBe('idle');
  });

  it('rejects duplicate stopAndSend calls while stopping or stop_and_send_pending', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.jobs$.next([jobDoc({ id: 'job-run', state: 'running' })]);
    await nextTick();

    const cancelPending = outboxRow({
      seq: 20,
      messageKey: 'chat:c1:cancel:2',
      group: 'chat:c1:cancel',
      actionType: 'cancel',
      state: 'pending',
    });
    mocks.outbox$.next([cancelPending]);
    await nextTick();
    expect(chat.composerPhase).toBe('stopping');
    const stoppingResult = await chat.stopAndSend('follow up');
    expect(stoppingResult).toEqual({ ok: false, reason: 'Stop and send already pending' });
    expect(mocks.stopAndSendChat).not.toHaveBeenCalled();

    const sendPending = outboxRow({
      seq: 21,
      messageKey: 'chat:c1:send:3',
      group: 'chat:c1:turn',
      actionType: 'send',
      state: 'pending',
      payload: { text: 'follow up' },
    });
    mocks.outbox$.next([cancelPending, sendPending]);
    await nextTick();
    expect(chat.composerPhase).toBe('stop_and_send_pending');
    const pendingResult = await chat.stopAndSend('follow up');
    expect(pendingResult).toEqual({ ok: false, reason: 'Stop and send already pending' });
    expect(mocks.stopAndSendChat).not.toHaveBeenCalled();

    // With no cancel/send queued the action is allowed.
    mocks.outbox$.next([]);
    await nextTick();
    expect(chat.composerPhase).toBe('running');
    const okResult = await chat.stopAndSend('follow up');
    expect(okResult).toEqual({ ok: true, messageKey: 'mk-send-1' });
    expect(mocks.stopAndSendChat).toHaveBeenCalledTimes(1);
  });
});

describe('branch error ownership', () => {
  it('records branch failures on actionError instead of the open/resync error', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.branch.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'Branch failed',
      requestId: 'req-branch',
    });
    const failed = await chat.branchFrom('row-1');
    expect(failed).toBeNull();
    expect(chat.actionError?.message).toBe('Branch failed');
    expect(chat.actionError?.requestId).toBe('req-branch');
    expect(chat.error).toBeNull();

    const created = { id: 'c2', name: 'Branch' } as Chat;
    mocks.branch.mockResolvedValueOnce(created);
    const ok = await chat.branchFrom('row-1');
    expect(ok).toEqual(created);
    expect(chat.actionError).toBeNull();
  });
});

describe('composer draft echo guard', () => {
  it('keeps the full draft when a peer sends a shorter quick reply', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    chat.setDraft('Yes but wait');
    const row = outboxRow({
      messageKey: 'quick', group: 'chat:c1:turn', chatId: 'c1',
      actionType: 'send', state: 'inflight', payload: { text: 'Yes' }, fromDraft: false,
    });
    mocks.outbox$.next([row]);
    await nextTick();
    mocks.outbox$.next([{ ...row, jobId: 'accepted', written: true }]);
    await nextTick();
    expect(chat.draftText).toBe('Yes but wait');
    expect(mocks.setDraft).toHaveBeenLastCalledWith('c1', 'Yes but wait');
  });

  it('strips the sent text when the user types while the send is being queued', async () => {
    mocks.profileEffective.mockResolvedValue({ values: { chat: { connection_id: 'conn-1' } } });
    const chat = useChatStore();
    await useSettingsStore().ensureLoaded();
    await chat.openChat('c1');
    chat.setDraft('hello');
    mocks.sendChat.mockImplementationOnce(async () => {
      chat.setDraft('hello, and more');
      return { messageKey: 'mk-typed' };
    });
    expect(await chat.send()).toEqual({ ok: true, messageKey: 'mk-typed' });
    mocks.outbox$.next([
      outboxRow({
        messageKey: 'mk-typed',
        group: 'chat:c1:turn',
        actionType: 'send',
        state: 'inflight',
        jobId: 'job-typed',
        written: true,
        payload: { text: 'hello' },
      }),
    ]);
    await vi.waitFor(() => expect(chat.draftText).toBe(', and more'));
  });

  it('ignores in-flight, own-echo, and stale draft emissions and adopts newer remote drafts', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    chat.setDraft('hello');
    expect(chat.draftText).toBe('hello');

    // Missing doc while the local write is in flight is ignored.
    mocks.draft$.next(undefined);
    await nextTick();
    expect(chat.draftText).toBe('hello');

    // Echo of our own local text (even with a newer timestamp) is ignored.
    mocks.draft$.next({ text: 'hello', updatedAt: Date.now() + 10_000 });
    await nextTick();
    expect(chat.draftText).toBe('hello');

    // Stale snapshot older than the local edit is ignored.
    mocks.draft$.next({ text: 'stale', updatedAt: 1 });
    await nextTick();
    expect(chat.draftText).toBe('hello');

    // Newer remote snapshot is adopted.
    mocks.draft$.next({ text: 'remote', updatedAt: Date.now() + 20_000 });
    await nextTick();
    expect(chat.draftText).toBe('remote');

    mocks.draft$.next(undefined);
    await nextTick();
    expect(chat.draftText).toBe('');
    mocks.draft$.next({ text: 'hello', updatedAt: Date.now() + 30_000 });
    await nextTick();
    expect(chat.draftText).toBe('hello');
  });

  it('clears local echo tracking on chat close/reset so later server drafts adopt', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    chat.setDraft('local');
    chat.closeChat();
    await chat.openChat('c1');
    expect(chat.draftText).toBe('');

    mocks.draft$.next({ text: 'fresh', updatedAt: 1 });
    await nextTick();
    expect(chat.draftText).toBe('fresh');
  });
});

describe('job error notice', () => {
  const errored = (id: string, createdAt: number) =>
    jobDoc({ id, state: 'error', error: 'Generation failed', created_at: createdAt });

  it('shows only while the newest text job is in error', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.jobs$.next([errored('job-e1', 1)]);
    await nextTick();
    await vi.waitFor(() => expect(chat.jobErrorNotice?.jobId).toBe('job-e1'));

    // A successful retry clears the banner even if the old job updates later.
    mocks.jobs$.next([
      { ...errored('job-e1', 1), localUpdatedAt: 50 },
      jobDoc({ id: 'job-2', state: 'done', created_at: 2 }),
    ]);
    await nextTick();
    expect(chat.jobErrorNotice).toBeNull();
  });

  it('keeps a dismissal across chat switches and persists it chat-scoped', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.jobs$.next([errored('job-e1', 1)]);
    await nextTick();
    await vi.waitFor(() => expect(chat.jobErrorNotice?.jobId).toBe('job-e1'));
    chat.dismissJobError();
    expect(chat.jobErrorNotice).toBeNull();
    expect(mocks.writeUiStateValue).toHaveBeenCalledWith(
      { namespace: 'ui.surfaces', key: 'job-error-dismissed', scope: 'chat:c1' },
      'job-e1',
    );

    await chat.openChat('c2');
    await chat.openChat('c1');
    mocks.jobs$.next([errored('job-e1', 1)]);
    await nextTick();
    expect(chat.jobErrorNotice).toBeNull();

    mocks.jobs$.next([errored('job-e1', 1), errored('job-e2', 2)]);
    await nextTick();
    expect(chat.jobErrorNotice?.jobId).toBe('job-e2');
  });
});

describe('silent reply notice', () => {
  it('names asked members still in the party until a newer job or a dismissal', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    const silent = jobDoc({ id: 'job-s', state: 'done', created_at: 1, outcome: { silent: ['m1', 'gone'] } });
    mocks.party$.next({ data: { members: [{ id: 'm1', name: 'Mira' }] } } as unknown as RecordDoc<Party>);
    mocks.jobs$.next([silent]);
    await vi.waitFor(() =>
      expect(chat.silentReplyNotice).toEqual({ jobId: 'job-s', memberIds: ['m1'], names: ['Mira'], rowId: '' }),
    );
    expect(chat.jobErrorNotice).toBeNull();

    mocks.jobs$.next([silent, jobDoc({ id: 'job-2', state: 'running', created_at: 2 })]);
    await nextTick();
    expect(chat.silentReplyNotice).toBeNull();

    mocks.jobs$.next([silent]);
    await nextTick();
    chat.dismissJobError(chat.silentReplyNotice?.jobId);
    expect(chat.silentReplyNotice).toBeNull();

    mocks.jobs$.next([
      jobDoc({ id: 'job-3', kind: 'regenerate', state: 'done', created_at: 3, outcome: { silent: ['m1'], row_id: 'p1' } }),
    ]);
    await nextTick();
    expect(chat.silentReplyNotice?.rowId).toBe('p1');
  });
});

describe('row conflicts', () => {
  it('resyncs after a revision conflict on edit and delete', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.rows$.next([{ id: 'r1', position: 1, revision: 1, text: 'a', turn_ordinal: 1, role: 'user' }]);
    await nextTick();
    const conflict = Object.assign(new Error('changed'), { code: 'conflict', status: 409 });
    for (const [method, run] of [
      ['updateRow', () => chat.updateRow('r1', 'b', 1)],
      ['deleteRow', () => chat.deleteRow('r1')],
    ] as const) {
      vi.mocked(sync.chats[method]).mockRejectedValueOnce(conflict);
      mocks.open.mockClear();
      await run();
      expect(mocks.open).toHaveBeenCalledTimes(1);
    }
  });
});
