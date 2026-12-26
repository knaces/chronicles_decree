import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Subject } from 'rxjs';
import type { OutboxRow, RecordDoc } from '@/sync';
import type { Party, PromptContextResponse } from '../../contracts/wire.generated';

// Chat-store presence session tests: mocked sync facade (real store), fake
// timers for throttle/idle windows, explicit now/visible on the public
// record/clear actions. Asserts only dispatched intent payloads.

const mocks = vi.hoisted(() => ({
  outbox$: undefined as unknown as Subject<OutboxRow[]>,
  open: vi.fn(),
  contextPreview: vi.fn(),
  partyGet: vi.fn(),
  cacheIntent: vi.fn(async () => undefined),
  connectionsList: vi.fn(),
  profileEffective: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject, Subject, of } = await import('rxjs');
  const { createMirrorMock } = await import('./mirror-mock');
  const mirror = createMirrorMock();
  const outbox$ = new BehaviorSubject<OutboxRow[]>([]);
  const never$ = new Subject<unknown>();
  const party$ = new Subject<RecordDoc<Party> | undefined>();
  mocks.outbox$ = outbox$;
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
    observeChat: () => never$.asObservable(),
    observeChatRows: () => of([]),
    observeChatImages: () => of([]),
    observeLiveForChat: () => of([]),
    observeChatJobs: () => of([]),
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
      cacheIntent: mocks.cacheIntent,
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

const T0 = 1_700_000_000_000;

function payloads(): Array<{ chatId: string; body: Record<string, unknown> }> {
  const calls = mocks.cacheIntent.mock.calls as unknown as Array<
    [string, Record<string, unknown>]
  >;
  return calls.map(([chatId, body]) => ({ chatId, body }));
}

beforeEach(async () => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  mocks.cacheIntent.mockResolvedValue(undefined);
  mocks.outbox$.next([]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('chat presence reporting', () => {
  it('reports on the leading edge, throttles to 10s, and flushes trailing activity', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');

    chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(1);
    expect(payloads()[0]?.chatId).toBe('c1');
    expect(payloads()[0]?.body).toMatchObject({ visible: true, interaction: 'typing' });
    const windowId = payloads()[0]?.body.window_id as string;
    expect(windowId.trim().length).toBeGreaterThan(0);
    expect(windowId.length).toBeLessThanOrEqual(64);

    // +9s: throttled (pending), trailing report lands at +10s.
    vi.setSystemTime(T0 + 9_000);
    chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    expect(payloads()).toHaveLength(2);
    expect(payloads()[1]?.body).toMatchObject({
      window_id: windowId,
      visible: true,
      interaction: 'typing',
    });

    // +18s: throttled again; trailing flush at +20s carries the latest kind.
    vi.setSystemTime(T0 + 18_000);
    chat.recordChatPresenceInteraction('scroll', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(2);
    vi.advanceTimersByTime(2_000);
    expect(payloads()).toHaveLength(3);
    expect(payloads()[2]?.body).toMatchObject({ interaction: 'scroll' });
  });

  it('sends no request for composer-focus, hidden, or visibility alone', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');

    chat.recordChatPresenceInteraction('composer-focus', { visible: true, now: Date.now() });
    chat.recordChatPresenceInteraction('none', { visible: true, now: Date.now() });
    chat.recordChatPresenceInteraction('typing', { visible: false, now: Date.now() });
    chat.setChatPresenceVisible(false);
    chat.setChatPresenceVisible(true);
    expect(mocks.cacheIntent).not.toHaveBeenCalled();

    // Real interaction reports; hiding clears once and reappearing alone
    // (within the old window) does not re-report.
    chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(1);
    chat.setChatPresenceVisible(false);
    expect(payloads()).toHaveLength(2);
    expect(payloads()[1]?.body).toMatchObject({ visible: false, interaction: 'none' });
    vi.setSystemTime(T0 + 5_000);
    chat.setChatPresenceVisible(true);
    vi.advanceTimersByTime(120_000);
    expect(payloads()).toHaveLength(2);
  });

  it('reads the chat again when it is shown after the sync may have paused', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.open.mockClear();
    chat.setChatPresenceVisible(false);
    vi.setSystemTime(Date.now() + 60_000);
    chat.setChatPresenceVisible(true);
    expect(mocks.open).not.toHaveBeenCalled();
    chat.setChatPresenceVisible(false);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    chat.setChatPresenceVisible(true);
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  it('expires to a single clear at the idle window with no heartbeat after', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');

    chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(1);

    // Interaction at +30s reports immediately (throttle elapsed) and pushes
    // idle expiry to +90s.
    vi.setSystemTime(T0 + 30_000);
    chat.recordChatPresenceInteraction('key', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(2);
    expect(payloads()[1]?.body).toMatchObject({ interaction: 'key' });

    vi.setSystemTime(T0 + 89_000);
    vi.advanceTimersByTime(59_000);
    expect(payloads()).toHaveLength(2);
    vi.advanceTimersByTime(1_000);
    expect(payloads()).toHaveLength(3);
    expect(payloads()[2]?.body).toMatchObject({ visible: true, interaction: 'none' });

    vi.advanceTimersByTime(300_000);
    expect(payloads()).toHaveLength(3);
  });

  it('clears once on blur-style clear and is a no-op when nothing was reported', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');

    chat.clearChatPresence({ visible: true });
    expect(mocks.cacheIntent).not.toHaveBeenCalled();

    chat.recordChatPresenceInteraction('pointer', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(1);
    chat.clearChatPresence({ visible: true });
    expect(payloads()).toHaveLength(2);
    expect(payloads()[1]?.body).toMatchObject({ visible: true, interaction: 'none' });
    chat.clearChatPresence({ visible: true });
    vi.advanceTimersByTime(120_000);
    expect(payloads()).toHaveLength(2);
  });

  it('clears the old chat on close and ignores interactions with no active chat', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(1);

    chat.closeChat();
    expect(payloads()).toHaveLength(2);
    expect(payloads()[1]).toMatchObject({
      chatId: 'c1',
      body: { visible: true, interaction: 'none' },
    });

    chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() });
    vi.advanceTimersByTime(120_000);
    expect(payloads()).toHaveLength(2);
  });

  it('clears the previous chat on switch, then reports for the new chat', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(1);
    expect(payloads()[0]?.chatId).toBe('c1');

    await chat.openChat('c2');
    expect(payloads()).toHaveLength(2);
    expect(payloads()[1]).toMatchObject({
      chatId: 'c1',
      body: { interaction: 'none' },
    });

    chat.recordChatPresenceInteraction('wheel', { visible: true, now: Date.now() });
    expect(payloads()).toHaveLength(3);
    expect(payloads()[2]).toMatchObject({
      chatId: 'c2',
      body: { visible: true, interaction: 'wheel' },
    });
    // Same document window id across chats.
    expect(payloads()[2]?.body.window_id).toBe(payloads()[0]?.body.window_id);
  });

  it('swallows transport failures (never retries, surfaces, or throws)', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.cacheIntent.mockRejectedValueOnce(new Error('worker gone'));
    expect(() =>
      chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() }),
    ).not.toThrow();
    vi.setSystemTime(T0 + 10_000);
    mocks.cacheIntent.mockImplementationOnce(() => {
      throw new Error('sync boom');
    });
    expect(() =>
      chat.recordChatPresenceInteraction('typing', { visible: true, now: Date.now() }),
    ).not.toThrow();
    await Promise.resolve();
    // Two attempts total; the synchronous-throw dispatch is fire-and-forget.
    expect(payloads()).toHaveLength(2);
  });
});
