import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse, makeChat, makeImage, makeJob, makeRow, makeSettings, sseResponse } from './fixtures';

type DbModule = typeof import('../db');
type StreamsModule = typeof import('../streams');
type TransportModule = typeof import('../transport');
type WorkerModule = typeof import('../worker');

const CAPABILITIES = {
  api_version: '1',
  build_version: 'test',
  features: {},
};

const ACCOUNT = {
  id: 'acc:1',
  username: 'local',
  is_admin: true,
  active: true,
  has_password: false,
  idle_logout_minutes: 0,
  ui: '',
  media_limit_bytes: 0,
  created_at: 1,
  updated_at: 1,
  revision: 1,
};

const UI_STATE_LIMITS = {
  bytes_per_profile: 1_048_576,
  bytes_per_ui: 1_048_576,
  row_bytes: 65_536,
  rows_per_ui: 1024,
};

function authStatus(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mode: 'single',
    has_accounts: true,
    user_count: 1,
    login_required: false,
    auto_login: false,
    setup_allowed: false,
    authenticated: false,
    step_up_required: false,
    ...overrides,
  };
}

const AUTHENTICATED = authStatus({ authenticated: true, account: ACCOUNT });
const ANONYMOUS = authStatus();
const STEP_UP = authStatus({ step_up_required: true, login_required: true });

function uiStateReadResponse(): Response {
  return jsonResponse({ ui: 'nuxtui', rows: [], limits: UI_STATE_LIMITS });
}

function pendingAbort(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    if (!signal) return;
    const abort = (): void => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

function openStreamResponse(): Response {
  const body = new ReadableStream<Uint8Array>({
    start() {
      // Stays open until the client aborts the SSE connection.
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function sseFrames(entries: Array<{ id: number; event: string; data: unknown }>): string[] {
  return entries.map(
    (entry) => `id: ${entry.id}\nevent: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`,
  );
}

let dbMod: DbModule;
let streams: StreamsModule;
let transport: TransportModule;
let worker: WorkerModule | null = null;

beforeEach(async () => {
  vi.resetModules();
  dbMod = await import('../db');
  await dbMod.clearAllTables();
  streams = await import('../streams');
  transport = await import('../transport');
  worker = await import('../worker');
});

afterEach(async () => {
  // Ends it as the app does; a worker left running sends rows of the next test.
  await worker?.retire();
  transport?.resetSessionRefreshState();
  worker = null;
  vi.unstubAllGlobals();
});

async function workerStatus(): Promise<SyncStatus | undefined> {
  const row = await dbMod.db.meta.get(dbMod.META_SYNC_STATUS);
  return row?.value as SyncStatus | undefined;
}

async function seedProfileMirror(): Promise<void> {
  await dbMod.db.chats.put({
    ...makeChat({ id: 'c1', name: 'Profile Chat' }),
    settings: makeSettings(),
    has_more_rows: false,
    has_more_images: false,
    synced_at: 1,
  });
  await dbMod.db.rows.put({ ...makeRow({ id: 'r1', position: 10 }), chatId: 'c1' });
  await dbMod.db.images.put({ ...makeImage({ id: 'img1', position: 5 }), chatId: 'c1' });
  await dbMod.db.jobs.put({
    ...makeJob({ id: 'j1', chat_id: 'c1' }),
    chatId: 'c1',
    localUpdatedAt: 1,
  });
  await dbMod.db.live.put({
    jobId: 'j1',
    chatId: 'c1',
    operation: 'send',
    status: 'running',
    stages: [],
    artifacts: [],
    committedRowIds: [],
    committedRows: [],
    cursors: { job: 1, stages: {} },
    updatedAt: 1,
    createdAt: 1,
  });
  await dbMod.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'unsent draft', updatedAt: 1 });
  await dbMod.db.uiState.put({
    ui: 'nuxtui',
    namespace: 'ui.prefs',
    key: 'pending',
    scope: 'ui',
    value: true,
    revision: 0,
    schemaVersion: 1,
    updatedAt: 1,
    pending: true,
    localUpdatedAt: 1,
  });
  await dbMod.db.outbox.add({
    messageKey: 'chat:c1:send:1',
    group: 'chat:c1:turn',
    intentKind: 'action-stream',
    state: 'pending',
    attempts: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  await dbMod.db.records.put({ kind: 'party', id: 'c1', data: {}, updatedAt: 1 });
  await dbMod.db.extensions.put({
    chatId: 'c1',
    extUid: 'ext',
    namespace: 'ns',
    entry: 'e',
    value: { n: 1 },
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    storedAt: 1,
  });
  await dbMod.db.meta.bulkPut([
    { key: dbMod.META_CAPABILITIES, value: CAPABILITIES, updatedAt: 1 },
    { key: dbMod.META_UI_STATE_CURSOR, value: 7, updatedAt: 1 },
    { key: dbMod.META_UI_STATE_HYDRATED, value: 7, updatedAt: 1 },
    { key: dbMod.jobCursorKey('j1'), value: 4, updatedAt: 1 },
    { key: dbMod.jobChatKey('j1'), value: 'c1', updatedAt: 1 },
    { key: dbMod.chatLastSeqKey('c1'), value: 12, updatedAt: 1 },
  ]);
}

async function profileMirrorCounts(): Promise<number[]> {
  return [
    await dbMod.db.chats.count(),
    await dbMod.db.rows.count(),
    await dbMod.db.images.count(),
    await dbMod.db.jobs.count(),
    await dbMod.db.live.count(),
    await dbMod.db.drafts.count(),
    await dbMod.db.uiState.count(),
    await dbMod.db.outbox.count(),
    await dbMod.db.records.count(),
    await dbMod.db.extensions.count(),
  ];
}

describe('worker refreshAuth single-flight', () => {
  it('shares one upstream auth fetch across concurrent callers and resolves only after final status', async () => {
    let authCalls = 0;
    let releaseAuth!: (response: Response) => void;
    const authGate = new Promise<Response>((resolve) => {
      releaseAuth = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        authCalls++;
        return authGate;
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = worker!.refreshAuth();
    const second = worker!.refreshAuth();
    expect(second).toBe(first);
    await vi.waitFor(() => expect(authCalls).toBe(1));
    let firstSettled = false;
    let secondSettled = false;
    void first.then(() => {
      firstSettled = true;
    });
    void second.then(() => {
      secondSettled = true;
    });
    await Promise.resolve();
    expect(firstSettled).toBe(false);
    expect(secondSettled).toBe(false);

    releaseAuth(jsonResponse(ANONYMOUS));
    await Promise.all([first, second]);
    expect(authCalls).toBe(1);
    expect(fetchMock.mock.calls.filter((call) => call[0] === '/auth/status')).toHaveLength(1);
    expect((await workerStatus())?.state).toBe('anonymous');
  });

  it('queues one coalesced trailing rerun when forceResync is requested while a pass is running', async () => {
    let authCalls = 0;
    let uiReadCalls = 0;
    let feedCalls = 0;
    let phase: 'warmup' | 'gate' | 'rerun' = 'warmup';
    let releaseGate!: (response: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      releaseGate = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        authCalls++;
        if (phase === 'gate') return gate;
        return Promise.resolve(jsonResponse(AUTHENTICATED));
      }
      if (url === '/account') return Promise.resolve(jsonResponse({ account: ACCOUNT }));
      if (url === '/ui-state/read') {
        if (JSON.parse(String(init?.body)).ui === 'nuxtui') uiReadCalls++;
        return Promise.resolve(uiStateReadResponse());
      }
      if (url === '/ui-state/events') {
        feedCalls++;
        return pendingAbort(init?.signal);
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    // Establish an authenticated hydrated state so only the forceResync pass resyncs.
    await worker!.refreshAuth();
    expect((await workerStatus())?.state).toBe('authenticated');
    expect(uiReadCalls).toBe(1);
    authCalls = 0;
    uiReadCalls = 0;
    feedCalls = 0;

    phase = 'gate';
    const plain = worker!.refreshAuth();
    await vi.waitFor(() => expect(authCalls).toBe(1));
    const forced = worker!.refreshAuth({ forceResync: true });
    const forcedAgain = worker!.refreshAuth({ forceResync: true });
    expect(forced).toBe(plain);
    expect(forcedAgain).toBe(plain);

    phase = 'rerun';
    releaseGate(jsonResponse(AUTHENTICATED));
    await Promise.all([plain, forced, forcedAgain]);

    // Exactly one trailing pass ran despite two forceResync requests during the pass.
    expect(authCalls).toBe(2);
    expect(uiReadCalls).toBe(1);
    expect(feedCalls).toBe(1);
    expect((await workerStatus())?.state).toBe('authenticated');
  });

  it('records status.error before propagating refresh errors to awaiters and clears the flight for retry', async () => {
    let fail = true;
    let authCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        authCalls++;
        if (fail) return Promise.reject(new Error('network down'));
        return Promise.resolve(jsonResponse(ANONYMOUS));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = worker!.refreshAuth();
    const second = worker!.refreshAuth();
    const settled = await Promise.allSettled([first, second]);
    expect(settled[0]?.status).toBe('rejected');
    expect(settled[1]?.status).toBe('rejected');
    for (const result of settled) {
      if (result.status !== 'rejected') throw new Error('expected rejection');
      expect(result.reason).toMatchObject({
        name: 'ApiError',
        code: 'network',
        network: true,
      });
    }
    expect(authCalls).toBe(1);
    const failedStatus = await workerStatus();
    expect(failedStatus?.state).toBe('error');
    expect(failedStatus?.online).toBe(false);
    expect(failedStatus?.error).toMatchObject({
      name: 'ApiError',
      code: 'network',
    });

    fail = false;
    await worker!.refreshAuth();
    expect(authCalls).toBe(2);
    const recovered = await workerStatus();
    expect(recovered?.state).toBe('anonymous');
    expect(recovered?.error).toBeNull();
  });
});

describe('worker openProfile after a sign-in', () => {
  it('does not fail the sign-in when the profile is slow, and opens it by itself later', async () => {
    let signedIn = false;
    let accountCalls = 0;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        return Promise.resolve(
          jsonResponse(signedIn ? AUTHENTICATED : authStatus({ has_accounts: false, setup_allowed: true })),
        );
      }
      if (url === '/account') {
        accountCalls++;
        return accountCalls === 1
          ? Promise.reject(new Error('stalled'))
          : Promise.resolve(jsonResponse({ account: ACCOUNT }));
      }
      if (url.startsWith('/ui-state/events')) return Promise.resolve(openStreamResponse());
      if (url.startsWith('/ui-state')) return Promise.resolve(uiStateReadResponse());
      if (url.startsWith('/jobs')) return Promise.resolve(jsonResponse({ jobs: [] }));
      return pendingAbort(init?.signal);
    }));
    await worker!.refreshAuth();
    expect((await workerStatus())?.state).toBe('needs_setup');

    signedIn = true;
    await worker!.openProfile();
    expect(await workerStatus()).toMatchObject({ state: 'needs_setup', opening: true, error: { code: 'network' } });

    await vi.waitFor(async () => expect((await workerStatus())?.state).toBe('authenticated'), { timeout: 3_000 });
    expect(await workerStatus()).toMatchObject({ opening: false, error: null });
    expect(accountCalls).toBe(2);
  });
});

describe('worker openProfile when the server cannot read the profile', () => {
  it('stops at the answer instead of asking for ever', async () => {
    let signedIn = false;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') return Promise.resolve(jsonResponse(signedIn ? AUTHENTICATED : authStatus()));
      if (url === '/account') {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'made with an older version', code: 'not_configured' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return pendingAbort(init?.signal);
    }));
    await worker!.refreshAuth();
    signedIn = true;
    await worker!.openProfile();
    expect(await workerStatus()).toMatchObject({
      state: 'anonymous',
      opening: false,
      error: { code: 'not_configured', message: 'made with an older version' },
    });
  });
});

describe('worker disposable local mirror reset', () => {
  function authFetch(handlers: {
    authenticated: () => boolean;
    account?: () => Record<string, unknown>;
    uiRows?: () => unknown[];
  }): ReturnType<typeof vi.fn> {
    return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        return Promise.resolve(
          jsonResponse(
            authStatus({
              authenticated: handlers.authenticated(),
              ...(handlers.authenticated() && handlers.account
                ? { account: handlers.account() }
                : {}),
            }),
          ),
        );
      }
      if (url === '/account') {
        if (!handlers.account) throw new Error('unexpected account fetch');
        return Promise.resolve(jsonResponse({ account: handlers.account() }));
      }
      if (url === '/ui-state/read') {
        return Promise.resolve(
          jsonResponse({
            ui: 'nuxtui',
            rows: handlers.uiRows ? handlers.uiRows() : [],
            limits: UI_STATE_LIMITS,
          }),
        );
      }
      if (url === '/ui-state/events') return pendingAbort(init?.signal);
      throw new Error(`unexpected fetch ${url}`);
    });
  }

  it('without a session drops the server copy but keeps drafts and unsent work for their account', async () => {
    let authenticated = true;
    vi.stubGlobal('fetch', authFetch({ authenticated: () => authenticated, account: () => ACCOUNT }));
    await worker!.refreshAuth();
    expect((await workerStatus())?.state).toBe('authenticated');
    await seedProfileMirror();
    await dbMod.db.meta.bulkPut([
      { key: dbMod.META_ACCOUNT, value: ACCOUNT, updatedAt: 1 },
      { key: dbMod.META_AUTH_STATUS, value: AUTHENTICATED, updatedAt: 1 },
    ]);

    authenticated = false;
    await worker!.refreshAuth();

    // chats, rows, images, jobs, live, drafts, uiState, outbox, records, extensions
    expect(await profileMirrorCounts()).toEqual([0, 0, 0, 0, 0, 1, 0, 1, 0, 0]);
    for (const key of [
      dbMod.META_UI_STATE_CURSOR,
      dbMod.META_UI_STATE_HYDRATED,
      dbMod.jobCursorKey('j1'),
      dbMod.jobChatKey('j1'),
      dbMod.chatLastSeqKey('c1'),
    ]) {
      expect(await dbMod.db.meta.get(key)).toBeUndefined();
    }
    expect((await dbMod.db.meta.get(dbMod.META_CAPABILITIES))?.value).toEqual(CAPABILITIES);
    expect(await dbMod.getMeta(dbMod.META_ACCOUNT)).toEqual(ACCOUNT);
    const authMeta = await dbMod.db.meta.get(dbMod.META_AUTH_STATUS);
    expect(authMeta?.value).toMatchObject({ authenticated: false });
    const status = await workerStatus();
    expect(status).toMatchObject({ state: 'anonymous', account: null });
    expect((await dbMod.db.meta.get(dbMod.META_SYNC_STATUS))?.value).toEqual(status);
  });

  it('preserves drafts, pending outbox and pending uiState across an authenticated reload/refresh for the matching schema', async () => {
    vi.stubGlobal('fetch', authFetch({ authenticated: () => true, account: () => ACCOUNT }));
    await seedProfileMirror();
    await dbMod.setMeta(dbMod.META_ACCOUNT, ACCOUNT);

    await worker!.refreshAuth();

    expect((await workerStatus())?.state).toBe('authenticated');
    expect((await dbMod.db.drafts.get('chat:c1'))?.text).toBe('unsent draft');
    expect(await dbMod.db.outbox.count()).toBe(1);
    expect(await dbMod.db.uiState.get(['nuxtui', 'ui.prefs', 'pending', 'ui'])).toBeDefined();
    expect(await dbMod.db.records.count()).toBe(1);
    expect((await dbMod.db.meta.get(dbMod.META_CAPABILITIES))?.value).toEqual(CAPABILITIES);
  });

  it.each([ACCOUNT, undefined])('discards a different or unowned mirror before authenticating after a worker restart (owner %j)', async (previous) => {
    const other = { ...ACCOUNT, id: 'acc:2', username: 'other' };
    await seedProfileMirror();
    if (previous) await dbMod.setMeta(dbMod.META_ACCOUNT, previous);
    const fetch = authFetch({ authenticated: () => true, account: () => other });
    vi.stubGlobal('fetch', fetch);

    await worker!.refreshAuth();

    expect(await profileMirrorCounts()).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect((await workerStatus())?.account?.id).toBe(other.id);
    expect(await dbMod.getMeta(dbMod.META_ACCOUNT)).toEqual(other);
    expect(fetch.mock.calls.map(([url]) => url)).not.toContain('/chats/c1/actions');
  });

  it('wipes the previous profile mirror on an authenticated account switch and rehydrates the new account', async () => {
    const ACCOUNT_B = { ...ACCOUNT, id: 'acc:2', username: 'other' };
    let currentAccount = ACCOUNT;
    vi.stubGlobal(
      'fetch',
      authFetch({ authenticated: () => true, account: () => currentAccount }),
    );
    await worker!.refreshAuth();
    expect((await workerStatus())?.account?.id).toBe('acc:1');
    await seedProfileMirror();

    currentAccount = ACCOUNT_B;
    await worker!.refreshAuth();

    expect(await profileMirrorCounts()).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    for (const key of [
      dbMod.META_UI_STATE_CURSOR,
      dbMod.jobCursorKey('j1'),
      dbMod.jobChatKey('j1'),
      dbMod.chatLastSeqKey('c1'),
    ]) {
      expect(await dbMod.db.meta.get(key)).toBeUndefined();
    }
    // Rehydration rewrites the hydrated marker for the new account.
    expect((await dbMod.db.meta.get(dbMod.META_UI_STATE_HYDRATED))?.value).toEqual(
      expect.any(Number),
    );
    expect((await dbMod.db.meta.get(dbMod.META_CAPABILITIES))?.value).toEqual(CAPABILITIES);
    const status = await workerStatus();
    expect(status).toMatchObject({
      state: 'authenticated',
      account: { id: 'acc:2', username: 'other' },
    });
    expect((await dbMod.db.meta.get(dbMod.META_ACCOUNT))?.value).toEqual(ACCOUNT_B);
    expect((await dbMod.db.meta.get(dbMod.META_AUTH_STATUS))?.value).toMatchObject({
      authenticated: true,
      account: ACCOUNT_B,
    });
  });

  it('reads the profile from the server again after signing back in', async () => {
    let authenticated = true;
    let serverRows: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      authFetch({
        authenticated: () => authenticated,
        account: () => ACCOUNT,
        uiRows: () => serverRows,
      }),
    );
    await worker!.refreshAuth();
    await seedProfileMirror();

    authenticated = false;
    await worker!.refreshAuth();
    expect(await dbMod.db.drafts.count()).toBe(1);
    expect(await dbMod.db.records.count()).toBe(0);

    // Normal login pass after logout: rehydrates from server rows, no reset needed.
    authenticated = true;
    serverRows = [
      {
        namespace: 'ui.prefs',
        key: 'theme',
        scope: 'ui',
        revision: 2,
        schema_version: 1,
        updated_at: 1_700_000_000_000,
        bytes: 12,
        value: { mode: 'dark' },
      },
    ];
    await worker!.refreshAuth();

    expect((await workerStatus())?.state).toBe('authenticated');
    expect((await workerStatus())?.account?.id).toBe('acc:1');
    const mirrored = await dbMod.db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(mirrored?.value).toEqual({ mode: 'dark' });
    expect(mirrored?.revision).toBe(2);
    expect((await dbMod.db.meta.get(dbMod.META_UI_STATE_HYDRATED))?.value).toEqual(
      expect.any(Number),
    );
  });
});

describe('worker onSessionExpired refresh', () => {
  it('triggers a refresh when no pass is running and catches/records background failures', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/auth/refresh') {
        return Promise.resolve(
          jsonResponse({ error: 'no refresh', code: 'unauthorized' }, 401),
        );
      }
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') return Promise.reject(new Error('status fetch failed'));
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(transport.refreshSession()).resolves.toBe(false);
    await vi.waitFor(async () => {
      const status = await workerStatus();
      expect(status?.state).toBe('error');
      expect(status?.error).toMatchObject({ name: 'ApiError', code: 'network' });
    });
    expect(fetchMock.mock.calls.some((call) => call[0] === '/auth/status')).toBe(true);
  });

  it('queues a trailing rerun when session expiry arrives while a refresh pass is running', async () => {
    let authCalls = 0;
    let releaseFirst!: (response: Response) => void;
    const firstGate = new Promise<Response>((resolve) => {
      releaseFirst = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/auth/refresh') {
        return Promise.resolve(
          jsonResponse({ error: 'no refresh', code: 'unauthorized' }, 401),
        );
      }
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        authCalls++;
        if (authCalls === 1) return firstGate;
        return Promise.resolve(jsonResponse(STEP_UP));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const running = worker!.refreshAuth();
    await vi.waitFor(() => expect(authCalls).toBe(1));
    await expect(transport.refreshSession()).resolves.toBe(false);
    releaseFirst(jsonResponse(ANONYMOUS));
    await running;

    expect(authCalls).toBe(2);
    expect((await workerStatus())?.state).toBe('step_up');
  });

  it('carries the last known account into a drifted step_up status', async () => {
    let drifted = false;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        return Promise.resolve(
          jsonResponse(drifted ? STEP_UP : AUTHENTICATED),
        );
      }
      if (url === '/account') return Promise.resolve(jsonResponse({ account: ACCOUNT }));
      if (url === '/ui-state/read') return Promise.resolve(uiStateReadResponse());
      if (url === '/ui-state/events') return pendingAbort(init?.signal);
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await worker!.refreshAuth();
    expect((await workerStatus())?.state).toBe('authenticated');
    expect((await workerStatus())?.account?.has_password).toBe(false);

    drifted = true;
    await worker!.refreshAuth();
    const status = await workerStatus();
    expect(status).toMatchObject({
      state: 'step_up',
      account: { id: ACCOUNT.id, has_password: false },
    });
    expect(status?.authStatus).toMatchObject({
      authenticated: false,
      step_up_required: true,
    });
    expect(status?.authStatus?.account).toBeUndefined();
    expect((await dbMod.db.meta.get(dbMod.META_ACCOUNT))?.value).toMatchObject({
      id: ACCOUNT.id,
      has_password: false,
    });
  });

  it('carries an account from a drifted status response when no prior account is known', async () => {
    const STEP_UP_WITH_ACCOUNT = authStatus({
      step_up_required: true,
      login_required: true,
      account: { ...ACCOUNT, has_password: true },
    });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') return Promise.resolve(jsonResponse(STEP_UP_WITH_ACCOUNT));
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await worker!.refreshAuth();
    const status = await workerStatus();
    expect(status).toMatchObject({
      state: 'step_up',
      account: { id: ACCOUNT.id, has_password: true },
    });
  });
});

describe('worker attachStreamOnce stream ownership', () => {
  it('aborts the opened SSE connection when StreamSession.open throws', async () => {
    let requestSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/jobs/j1/events') {
        requestSignal = init?.signal;
        return Promise.resolve(openStreamResponse());
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const openSpy = vi
      .spyOn(streams.StreamSession, 'open')
      .mockRejectedValueOnce(new Error('session open failed'));
    const disposeSpy = vi.spyOn(streams.StreamSession.prototype, 'dispose');

    await expect(
      worker!.attachStreamOnce('j1', 'c1', new AbortController().signal),
    ).rejects.toThrow('session open failed');

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(requestSignal?.aborted).toBe(true);
    expect(disposeSpy).not.toHaveBeenCalled();
    expect(await dbMod.db.live.count()).toBe(0);
  });

  it('aborts the connection and disposes the session when frame application throws', async () => {
    let requestSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/jobs/j1/events') {
        requestSignal = init?.signal;
        return Promise.resolve(
          sseResponse(sseFrames([{ id: 1, event: 'delta', data: { stage: 'main', sequence: 1, text: 'x' } }])),
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const disposeSpy = vi.spyOn(streams.StreamSession.prototype, 'dispose');
    vi.spyOn(streams.StreamSession.prototype, 'apply').mockRejectedValueOnce(
      new Error('apply failed'),
    );

    await expect(
      worker!.attachStreamOnce('j1', 'c1', new AbortController().signal),
    ).rejects.toThrow('apply failed');

    expect(requestSignal?.aborted).toBe(true);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('returns the terminal result and still aborts/disposes through the finally path', async () => {
    let requestSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/jobs/j1/events') {
        requestSignal = init?.signal;
        return Promise.resolve(
          sseResponse(
            sseFrames([
              {
                id: 1,
                event: 'start',
                data: {
                  job_id: 'j1',
                  action_id: 'a1',
                  chat_id: 'c1',
                  operation: 'send',
                  stages: [],
                },
              },
              { id: 2, event: 'job_done', data: { job_id: 'j1', outcome: { ok: true } } },
            ]),
          ),
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const disposeSpy = vi.spyOn(streams.StreamSession.prototype, 'dispose');

    const terminal = await worker!.attachStreamOnce(
      'j1',
      'c1',
      new AbortController().signal,
    );
    expect(terminal).toMatchObject({
      kind: 'done',
      jobId: 'j1',
      outcome: { ok: true },
    });
    expect(requestSignal?.aborted).toBe(true);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect((await dbMod.db.jobs.get('j1'))?.state).toBe('done');
    expect(await dbMod.db.live.get('j1')).toBeUndefined();
  });
});
