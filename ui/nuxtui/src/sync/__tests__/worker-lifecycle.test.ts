import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INACTIVE_AFTER_MS } from '../../shared/page-visibility';
import { createConnectionWatch } from '../worker-heartbeat';
import type { WorkerHeartbeat } from '../worker-heartbeat';
import { jsonResponse } from './fixtures';

type DbModule = typeof import('../db');
type WorkerModule = typeof import('../worker');

const CAPABILITIES = { api_version: '1', build_version: 'test', features: {} };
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
const AUTHENTICATED = {
  mode: 'single',
  has_accounts: true,
  user_count: 1,
  login_required: false,
  auto_login: false,
  setup_allowed: false,
  authenticated: true,
  step_up_required: false,
  session_id: 'session-1',
  account: ACCOUNT,
};
const UI_STATE_LIMITS = {
  bytes_per_profile: 1_048_576,
  bytes_per_ui: 1_048_576,
  row_bytes: 65_536,
  rows_per_ui: 1024,
};

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  closed = false;
  posted: unknown[] = [];
  start(): void {}
  close(): void {
    this.closed = true;
  }
  postMessage(message: unknown): void {
    this.posted.push(structuredClone(message));
  }
  send(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

function pendingAbort(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    if (!signal) return;
    const abort = (): void => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

/** The server's answer to `/auth/status`. */
let authStatus: Record<string, unknown> = AUTHENTICATED;

function authenticatedFetch(signals?: AbortSignal[]): ReturnType<typeof vi.fn> {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
    if (url === '/auth/status') return Promise.resolve(jsonResponse(authStatus));
    if (url === '/account') return Promise.resolve(jsonResponse({ account: ACCOUNT }));
    if (url === '/ui-state/read') {
      return Promise.resolve(jsonResponse({ ui: 'nuxtui', rows: [], limits: UI_STATE_LIMITS }));
    }
    if (url === '/ui-state/events') {
      if (signals && init?.signal) signals.push(init.signal);
      return pendingAbort(init?.signal);
    }
    if (url === '/healthz') return Promise.resolve(jsonResponse({ status: 'ok' }));
    throw new Error(`unexpected fetch ${url}`);
  });
}

function heartbeat(overrides: Partial<WorkerHeartbeat> = {}): WorkerHeartbeat {
  const now = Date.now();
  return {
    lastActiveAt: now,
    lastSyncAt: now,
    ...overrides,
  };
}

let dbMod: DbModule;
let worker: WorkerModule | null = null;

beforeEach(async () => {
  vi.resetModules();
  dbMod = await import('../db');
  await dbMod.clearAllTables();
  // Match a normal reload: account and session own the mirror.
  await dbMod.setMeta(dbMod.META_ACCOUNT, ACCOUNT);
  await dbMod.setMeta(dbMod.META_MIRROR_SESSION, 'session-1');
  authStatus = AUTHENTICATED;
  worker = await import('../worker');
});

afterEach(async () => {
  // Ends it as the app does; a worker left running sends rows of the next test.
  await worker?.retire();
  worker = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function bootWorker(instance: WorkerModule): Promise<FakePort> {
  const port = new FakePort();
  instance.attachPort(port as unknown as MessagePort);
  port.posted.length = 0;
  port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
  await vi.waitFor(() => {
    const results = port.posted.filter(
      (message) => (message as { kind?: string }).kind === 'rpc-result',
    );
    expect(results).toHaveLength(1);
  });
  return port;
}

async function readHeartbeat(): Promise<(WorkerHeartbeat & { instanceId: string }) | undefined> {
  const row = await dbMod.db.meta.get(dbMod.META_WORKER_HEARTBEAT);
  return row?.value as (WorkerHeartbeat & { instanceId: string }) | undefined;
}

describe('window reading of the heartbeat', () => {
  /** Tick once a second and return when the reading changed. */
  function run(
    seconds: number,
    row: (second: number) => Partial<WorkerHeartbeat> | null,
    skip: (second: number) => boolean = () => false,
  ): { changes: Array<[number, boolean]>; lost: number[] } {
    const read = createConnectionWatch();
    const changes: Array<[number, boolean]> = [];
    const lost: number[] = [];
    let last = false;
    for (let s = 100; s < 100 + seconds; s++) {
      if (skip(s - 100)) continue;
      const next = row(s - 100);
      const reading = read(
        next
          ? heartbeat({ lastActiveAt: s * 1000, lastSyncAt: s * 1000, ...next })
          : null,
        s * 1000,
      );
      if (reading.stale !== last) changes.push([s - 100, (last = reading.stale)]);
      if (reading.workerLost) lost.push(s - 100);
    }
    return { changes, lost };
  }
  const at = (second: number): number => (100 + second) * 1000;

  it('ignores a slow server that answers at every check (interval + timeout apart)', () => {
    expect(run(300, (s) => ({ lastSyncAt: at(s - (s % 16)) })).changes).toEqual([]);
  });

  it('shows one outage once, and only drops it after contact has held', () => {
    const { changes } = run(120, (s) => ({ lastSyncAt: s < 20 ? at(s) : s < 60 ? at(20) : at(s) }));
    expect(changes).toEqual([
      [38, true],
      [63, false],
    ]);
  });

  it('does not blink on a link that flaps every few seconds', () => {
    // 21s down / 1s up: every change stays on screen for whole seconds.
    const { changes } = run(200, (s) => ({ lastSyncAt: at(s - (s % 22)) }));
    expect(changes.length).toBeGreaterThan(4);
    for (let i = 1; i < changes.length; i++) {
      expect(changes[i]![0] - changes[i - 1]![0]).toBeGreaterThanOrEqual(3);
    }
  });

  it('restarts the clock after sleep or a throttled background tab', () => {
    const asleep = (s: number): boolean => s >= 10 && s < 100;
    const row = (s: number) => ({
      lastSyncAt: at(s < 104 ? 9 : s),
      lastActiveAt: at(s < 104 ? 9 : s),
    });
    expect(run(140, row, asleep)).toEqual({ changes: [], lost: [] });
  });

  it('reports a dead worker once per interval, also when there never was one', () => {
    expect(run(50, () => ({ lastActiveAt: at(0) })).lost).toEqual([20, 40]);
    expect(run(30, () => null).lost).toEqual([20]);
  });
});

describe('the one sync worker', () => {
  const inflight = {
    messageKey: 'chat:c1:send:0',
    group: 'chat:c1:turn',
    intentKind: 'request',
    method: 'GET',
    path: '/health',
    state: 'inflight',
    attempts: 0,
    retryAt: Date.now() + 60_000_000,
    leaseToken: 'lease:orphan',
    leaseAt: 1,
    createdAt: 1,
    updatedAt: 1,
  } as const;

  it('takes back work a previous worker left in flight and keeps its heartbeat row', async () => {
    vi.stubGlobal('fetch', authenticatedFetch());
    await dbMod.db.outbox.add({ ...inflight });
    await bootWorker(worker!);

    const orphan = await dbMod.db.outbox.where('messageKey').equals('chat:c1:send:0').first();
    expect(orphan?.state).toBe('pending');
    expect(orphan?.leaseToken).toBeUndefined();
    await worker!.syncBeat();
    const row = await readHeartbeat();
    expect(row?.lastSyncAt).toBeGreaterThan(0);
    // Workers from before the fixed name parse these fields and step aside.
    expect(row).toMatchObject({
      instanceId: worker!.workerEpoch,
      protocol: expect.any(Number),
      schemaVersion: expect.any(Number),
      buildId: expect.stringMatching(/./),
    });
  });

  it('only says hello when a page asking for another worker name gets this script', async () => {
    const fetchMock = authenticatedFetch();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('name', 'nuxtui-sync:v1:s3:older');
    vi.stubGlobal('onconnect', null);
    worker!.bootstrapWorker();
    const port = new FakePort();
    const connect = (globalThis as unknown as { onconnect: (event: unknown) => void }).onconnect;
    connect({ ports: [port] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(port.posted).toEqual([{ kind: 'hello', epoch: worker!.workerEpoch }]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readHeartbeat()).toBeUndefined();
  });

  it('refills the mirror for a new session of the same account, keeping drafts and unsent work', async () => {
    vi.stubGlobal('fetch', authenticatedFetch());
    await dbMod.setMeta(dbMod.META_MIRROR_SESSION, 'session-0');
    await dbMod.db.outbox.add({ ...inflight });
    await dbMod.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'typed', updatedAt: 1 });
    await dbMod.db.records.put({ kind: 'party', id: 'c1', data: {}, updatedAt: 1 });
    await bootWorker(worker!);
    expect(await dbMod.db.records.count()).toBe(0);
    expect((await dbMod.db.drafts.get('chat:c1'))?.text).toBe('typed');
    expect(await dbMod.db.outbox.count()).toBe(1);
    expect(await dbMod.getMeta(dbMod.META_MIRROR_SESSION)).toBe('session-1');
  });

  describe('messages waiting when the server restored a backup', () => {
    const send = {
      group: 'chat:c1:turn',
      intentKind: 'action-stream' as const,
      actionType: 'send',
      chatId: 'c1',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
    };

    async function bootAfter(known: string | undefined, now: string | undefined): Promise<string[]> {
      const fetchMock = authenticatedFetch();
      const requests: string[] = [];
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(String(input));
        if (String(input).startsWith('/chats/')) return pendingAbort(init?.signal);
        return (fetchMock as unknown as typeof fetch)(input, init);
      });
      authStatus = { ...AUTHENTICATED, session_id: 'session-2', restore_id: now };
      if (known !== undefined) await dbMod.setMeta(dbMod.META_RESTORE_ID, known);
      await dbMod.db.outbox.bulkAdd([
        { ...send, messageKey: 's1', path: '/chats/c1/actions', state: 'pending', payload: { text: 'first' } },
        { ...send, messageKey: 's2', state: 'pending', payload: { text: 'second' } },
        { ...send, messageKey: 'r1', group: 'chat:c2:turn', chatId: 'c2', actionType: 'regenerate', state: 'pending', path: '/chats/c2/actions', payload: {} },
      ]);
      await dbMod.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'typed', updatedAt: 1 });
      await bootWorker(worker!);
      return requests.filter((url) => url.startsWith('/chats/'));
    }

    it.each([
      ['the first restore', ''],
      ['another restore', 'restore-1'],
    ])('keeps them as draft text and sends nothing after %s', async (_, known) => {
      const sent = await bootAfter(known, 'restore-2');
      expect(await dbMod.db.outbox.count()).toBe(0);
      expect(await dbMod.db.drafts.toArray()).toEqual([
        expect.objectContaining({ chatId: 'c1', text: 'typed\n\nfirst\n\nsecond', unsent: true }),
      ]);
      expect(sent).toEqual([]);
      expect(await dbMod.getMeta(dbMod.META_RESTORE_ID)).toBe('restore-2');
    });

    it.each([
      ['nothing was ever restored', '', undefined],
      ['the restore is an old one', 'restore-1', 'restore-1'],
      ['this browser never saw a restore id', undefined, 'restore-1'],
    ])('leaves the queue to be sent when %s', async (_, known, now) => {
      await bootAfter(known, now);
      expect(await dbMod.db.outbox.count()).toBe(3);
      expect((await dbMod.db.drafts.get('chat:c1'))?.text).toBe('typed');
    });
  });

  it.each([
    ['a sign-in is needed', { authenticated: false, session_id: undefined, account: undefined }],
    ['a passwordless install signed in by itself', { session_id: 'session-2' }],
  ])('closes and tells every window when the session ended and %s', async (_, change) => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', authenticatedFetch(signals));
    const close = vi.fn();
    vi.stubGlobal('close', close);
    const port = await bootWorker(worker!);
    await vi.waitFor(() => expect(signals).toHaveLength(1));

    // The same session again (a plain restart) changes nothing.
    await worker!.refreshAuth();
    expect(close).not.toHaveBeenCalled();

    authStatus = { ...AUTHENTICATED, ...change };
    await worker!.refreshAuth();
    const late = new FakePort();
    worker!.attachPort(late as unknown as MessagePort);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(port.posted.at(-1)).toEqual({ kind: 'retired' });
    expect(late.posted).toEqual([{ kind: 'retired' }]);
    expect(signals[0]?.aborted).toBe(true);
    expect(dbMod.db.isOpen()).toBe(false);
  });
});

describe('pausing while nobody looks', () => {
  /** Boot, then let the test move the clock. */
  async function start(): Promise<{ streams: AbortSignal[]; pass(ms: number): Promise<void> }> {
    const streams: AbortSignal[] = [];
    vi.stubGlobal('fetch', authenticatedFetch(streams));
    await bootWorker(worker!);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    // Boot ends with a look at the queue; a clock moved during it counts as busy.
    await vi.waitFor(() => expect(worker!.isBusy()).toBe(false), { interval: 1 });
    let offset = 0;
    const real = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => real() + offset);
    return {
      streams,
      pass: async (ms) => {
        offset += ms;
        await worker!.syncBeat();
      },
    };
  }
  const view = (): Promise<void> => dbMod.setMeta(dbMod.META_LAST_VIEWED, Date.now());

  it('pauses only after long inactivity, and a returning window wakes it at once', async () => {
    const { streams, pass } = await start();
    await pass(INACTIVE_AFTER_MS - 60_000);
    expect(streams[0]!.aborted).toBe(false);
    await pass(61_000);
    expect(streams[0]!.aborted).toBe(true);

    const beat = (await readHeartbeat())!.lastActiveAt;
    await pass(3_600_000);
    expect((await readHeartbeat())!.lastActiveAt).toBe(beat);
    expect(streams).toHaveLength(1);

    await view();
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    await vi.waitFor(async () => expect((await readHeartbeat())!.lastActiveAt).toBeGreaterThan(beat));
  });

  it('keeps going while any one window is viewed', async () => {
    const { streams, pass } = await start();
    for (let i = 0; i < 4; i++) {
      await pass(INACTIVE_AFTER_MS - 60_000);
      await view();
      // The worker reads the row through its live query.
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(streams).toHaveLength(1);
    expect(streams[0]!.aborted).toBe(false);
  });

  it('finishes a running reply first and counts from its end', async () => {
    const { streams, pass } = await start();
    const answered = globalThis.fetch;
    let endJob = (): void => undefined;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/jobs/')
        ? new Promise<Response>((_, reject) => {
            endJob = () => reject(new DOMException('Aborted', 'AbortError'));
            init?.signal?.addEventListener('abort', endJob, { once: true });
          })
        : answered(input, init),
    );
    worker!.startJobBackground('j1', 'c1');
    await pass(INACTIVE_AFTER_MS * 3);
    expect(streams[0]!.aborted).toBe(false);

    worker!.stopAllJobTasks();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await pass(INACTIVE_AFTER_MS - 60_000);
    expect(streams[0]!.aborted).toBe(false);
    await pass(61_000);
    expect(streams[0]!.aborted).toBe(true);
  });

  it('a window that asks for something wakes it', async () => {
    const { streams, pass } = await start();
    await pass(INACTIVE_AFTER_MS + 1_000);
    expect(streams[0]!.aborted).toBe(true);
    worker!.attachPort(new FakePort() as unknown as MessagePort);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
  });
});
