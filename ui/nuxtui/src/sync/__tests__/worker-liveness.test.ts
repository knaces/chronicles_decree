import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOOT_FETCH_TIMEOUT_MS,
  DB_OPEN_TIMEOUT_MS,
  LivenessError,
  runWithDeadline,
} from '../worker-liveness';
import { SYNC_SCHEMA_VERSION } from '../worker-rpc';
import type { SyncStatus } from '../worker-rpc';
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
  created_at: 1,
  updated_at: 1,
  revision: 1,
};
const ANONYMOUS = {
  mode: 'single',
  has_accounts: true,
  user_count: 1,
  login_required: false,
  auto_login: false,
  setup_allowed: false,
  authenticated: false,
  step_up_required: false,
};
const AUTHENTICATED = { ...ANONYMOUS, authenticated: true, account: ACCOUNT };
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

function rpcResults(port: FakePort): Array<Record<string, unknown>> {
  return port.posted.filter(
    (message) => (message as { kind?: string }).kind === 'rpc-result',
  ) as Array<Record<string, unknown>>;
}

function statusPushes(port: FakePort): SyncStatus[] {
  return port.posted
    .filter((message) => (message as { kind?: string }).kind === 'status')
    .map((message) => (message as { status: SyncStatus }).status);
}

async function settleAsync(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function waitForFlag(check: () => boolean, maxTurns = 120): Promise<void> {
  for (let i = 0; i < maxTurns; i++) {
    if (check()) return;
    await settleAsync(1);
  }
  throw new Error('condition was not reached');
}

let dbMod: DbModule;
let worker: WorkerModule | null = null;

beforeEach(async () => {
  vi.resetModules();
  vi.useRealTimers();
  dbMod = await import('../db');
  await dbMod.clearAllTables();
  await dbMod.db.meta.put({
    key: dbMod.META_SCHEMA_VERSION,
    value: SYNC_SCHEMA_VERSION,
    updatedAt: 1,
  });
  worker = await import('../worker');
});

afterEach(() => {
  vi.useRealTimers();
  worker?.stopWorkerRuntime();
  worker?.stopFeed();
  worker?.stopAllJobTasks();
  worker = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountPort(): FakePort {
  const port = new FakePort();
  worker!.attachPort(port as unknown as MessagePort);
  port.posted.length = 0;
  return port;
}

describe('worker liveness deadlines', () => {
  it('runWithDeadline aborts a hung task and surfaces the configured liveness error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const taskSignals: AbortSignal[] = [];
    const hung = runWithDeadline(
      (signal) => {
        taskSignals.push(signal);
        return new Promise<never>(() => undefined);
      },
      { label: 'hung request', timeoutMs: 500, code: 'boot_timeout' },
    );
    const settled = hung.catch((err) => err);
    await vi.advanceTimersByTimeAsync(500);
    const error = await settled;
    expect(error).toBeInstanceOf(LivenessError);
    expect(error).toMatchObject({
      name: 'ApiError',
      code: 'boot_timeout',
      retryable: true,
      network: true,
    });
    expect((error as Error).message).toContain('hung request timed out');
    expect(taskSignals[0]?.aborted).toBe(true);

    const unavailable = runWithDeadline(
      () => new Promise<never>(() => undefined),
      { label: 'db open', timeoutMs: 200, code: 'worker_unavailable' },
    );
    const unavailableSettled = unavailable.catch((err) => err);
    await vi.advanceTimersByTimeAsync(200);
    await expect(unavailableSettled).resolves.toMatchObject({
      code: 'worker_unavailable',
      network: false,
    });
  });

  it('runWithDeadline maps a parent deadline abort to boot_timeout', async () => {
    const parent = new AbortController();
    const taskSignals: AbortSignal[] = [];
    const pending = runWithDeadline(
      (signal) => {
        taskSignals.push(signal);
        return new Promise<never>(() => undefined);
      },
      { label: 'child', timeoutMs: 60_000, parent: parent.signal },
    );
    const settled = pending.catch((err) => err);
    parent.abort();
    await expect(settled).resolves.toMatchObject({ code: 'boot_timeout' });
    expect(taskSignals[0]?.aborted).toBe(true);
  });
});

describe('worker boot deadline and recovery', () => {
  it('settles a hung boot fetch into boot_timeout status, broadcasts it, clears the latch, and retries successfully', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let hangAuth = true;
    let authCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') {
        authCalls++;
        if (hangAuth) return new Promise<Response>(() => undefined);
        return Promise.resolve(jsonResponse(ANONYMOUS));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const port = mountPort();
    port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await waitForFlag(() => authCalls > 0);

    await vi.advanceTimersByTimeAsync(BOOT_FETCH_TIMEOUT_MS + 10);
    await settleAsync(12);

    const results = rpcResults(port);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      ok: true,
      data: {
        state: 'error',
        error: { name: 'ApiError', code: 'boot_timeout', retryable: true },
      },
    });
    expect(statusPushes(port).some((status) => status.state === 'error')).toBe(true);
    const persisted = await dbMod.db.meta.get(dbMod.META_SYNC_STATUS);
    expect(persisted?.value).toMatchObject({
      state: 'error',
      error: { code: 'boot_timeout' },
    });

    // Latch cleared: an explicit retry runs boot again and recovers.
    hangAuth = false;
    const before = authCalls;
    port.send({ kind: 'rpc', id: 'boot-2', method: 'boot.status' });
    await waitForFlag(() => authCalls > before);
    await waitForFlag(() => rpcResults(port).length >= 2);
    await settleAsync(4);
    const retried = rpcResults(port);
    expect(retried).toHaveLength(2);
    expect(retried[1]).toMatchObject({
      ok: true,
      data: { state: 'anonymous', error: null },
    });
  });

  it('page requests never restart a failed start; it retries on its own, spaced out, and records why', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let broken = true;
    let authCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
        if (url === '/healthz') return Promise.reject(new TypeError('no check in this test'));
        if (url !== '/auth/status') throw new Error(`unexpected fetch ${url}`);
        authCalls++;
        if (broken) {
          return Promise.resolve(
            jsonResponse({ error: { code: 'internal', message: 'broken' } }, 500),
          );
        }
        return Promise.resolve(jsonResponse(ANONYMOUS));
      }),
    );
    const port = mountPort();
    port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await waitForFlag(() => rpcResults(port).length === 1);
    const attempts = authCalls;

    for (let i = 0; i < 20; i++) {
      port.send({ kind: 'rpc', id: `page-${i}`, method: 'chats.open', params: { chatId: 'c' } });
      port.send({ kind: 'reconnect' });
    }
    await waitForFlag(() => rpcResults(port).length === 21);
    expect(authCalls).toBe(attempts);
    expect(rpcResults(port).at(-1)).toMatchObject({ ok: false });
    expect((await dbMod.db.meta.get(dbMod.META_LAST_BOOT_ERROR))?.value).toMatchObject({
      failures: 1,
      code: expect.any(String),
    });
    expect(warn).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    await waitForFlag(() => authCalls === attempts * 2);
    await settleAsync(10);
    broken = false;
    await vi.advanceTimersByTimeAsync(1_500);
    await settleAsync(10);
    expect(authCalls).toBe(attempts * 2);
    await vi.advanceTimersByTimeAsync(500);
    await waitForFlag(() => statusPushes(port).at(-1)?.state === 'anonymous');
    warn.mockRestore();
  });

  it('joins a running boot on reconnect instead of cancelling it for the other windows', async () => {
    let authCalls = 0;
    let answer!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
        if (url === '/auth/status') {
          authCalls++;
          return new Promise<Response>((resolve) => (answer = resolve));
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
    const port = mountPort();
    port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await waitForFlag(() => authCalls >= 1);

    const second = mountPort();
    second.send({ kind: 'reconnect' });
    second.send({ kind: 'rpc', id: 'boot-2', method: 'boot.status' });
    await settleAsync(10);
    expect(authCalls).toBe(1);

    answer(jsonResponse(ANONYMOUS));
    await waitForFlag(() => rpcResults(port).length + rpcResults(second).length >= 2);
    expect(rpcResults(port)[0]).toMatchObject({ ok: true, data: { state: 'anonymous' } });
    expect(rpcResults(second)[0]).toMatchObject({ ok: true, data: { state: 'anonymous' } });
  });

  it('checks the server without touching status until the answer changes, and never reboots a settled worker', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let up = true;
    let health = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/healthz') health++;
        if (!up) return Promise.reject(new TypeError('Failed to fetch'));
        if (url === '/healthz') return Promise.resolve(jsonResponse({ status: 'ok' }));
        if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
        if (url === '/auth/status') return Promise.resolve(jsonResponse(ANONYMOUS));
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
    const port = mountPort();
    port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await waitForFlag(() => rpcResults(port).length >= 1);
    port.posted.length = 0;

    const beat = async (): Promise<number> => {
      now += 5_000;
      await worker!.syncBeat();
      const row = await dbMod.db.meta.get(dbMod.META_WORKER_HEARTBEAT);
      return (row?.value as { lastSyncAt: number }).lastSyncAt;
    };
    expect(await beat()).toBe(now);
    expect(await beat()).toBe(now);
    expect(health).toBe(2);
    expect(statusPushes(port)).toEqual([]);

    const lastGood = now;
    up = false;
    for (let i = 0; i < 4; i++) expect(await beat()).toBe(lastGood);
    expect(statusPushes(port).map((status) => status.online)).toEqual([false]);

    // A window opening mid-outage gets the known state, not a new boot.
    const second = mountPort();
    second.send({ kind: 'rpc', id: 'boot-2', method: 'boot.status' });
    await waitForFlag(() => rpcResults(second).length >= 1);

    up = true;
    expect(await beat()).toBe(now);
    const pushed = statusPushes(port);
    expect(pushed.map((status) => status.online)).toEqual([false, true]);
    expect(pushed.every((status) => status.state === 'anonymous')).toBe(true);
  });

  it('surfaces worker_unavailable when Dexie open is blocked and recovers after unblock', async () => {
    dbMod.db.close();
    const openSpy = vi
      .spyOn(dbMod.db, 'open')
      .mockImplementation(() => new Promise<never>(() => undefined) as never);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
        if (url === '/auth/status') return Promise.resolve(jsonResponse(ANONYMOUS));
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
    const port = mountPort();
    port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await waitForFlag(() => openSpy.mock.calls.length > 0);

    const blockedEvent = (
      dbMod.db as unknown as { on: (name: string) => { fire: (...args: unknown[]) => void } }
    ).on('blocked');
    blockedEvent.fire({ oldVersion: 0 });
    await settleAsync(12);
    expect(rpcResults(port)[0]).toMatchObject({
      ok: true,
      data: {
        state: 'error',
        error: { code: 'worker_unavailable', network: false },
      },
    });

    openSpy.mockRestore();
    port.send({ kind: 'rpc', id: 'boot-2', method: 'boot.status' });
    await waitForFlag(() => rpcResults(port).length >= 2);
    await settleAsync(12);
    const results = rpcResults(port);
    expect(results[results.length - 1]).toMatchObject({
      ok: true,
      data: { state: 'anonymous', error: null },
    });
  });

  it('surfaces worker_unavailable when Dexie open never settles before the open deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    dbMod.db.close();
    const openSpy = vi
      .spyOn(dbMod.db, 'open')
      .mockImplementation(() => new Promise<never>(() => undefined) as never);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
        if (url === '/auth/status') return Promise.resolve(jsonResponse(ANONYMOUS));
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
    const port = mountPort();
    port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await waitForFlag(() => openSpy.mock.calls.length > 0);
    await vi.advanceTimersByTimeAsync(DB_OPEN_TIMEOUT_MS + 10);
    await settleAsync(10);
    expect(rpcResults(port)[0]).toMatchObject({
      ok: true,
      data: {
        state: 'error',
        error: { code: 'worker_unavailable' },
      },
    });
    openSpy.mockRestore();
  });

  it('bounds the ui-state hydration read, leaves the marker absent on failure, and marks hydrated only after success', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await dbMod.db.meta.put({
      key: dbMod.META_UI_STATE_HYDRATED,
      value: 123,
      updatedAt: 1,
    });
    let hangRead = true;
    let uiReadCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') return Promise.resolve(jsonResponse(AUTHENTICATED));
      if (url === '/account') return Promise.resolve(jsonResponse({ account: ACCOUNT }));
      if (url === '/ui-state/read') {
        uiReadCalls++;
        if (hangRead) return new Promise<Response>(() => undefined);
        return Promise.resolve(jsonResponse({ ui: 'nuxtui', rows: [], limits: UI_STATE_LIMITS }));
      }
      if (url === '/ui-state/events') return pendingAbort(init?.signal);
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const port = mountPort();
    port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await waitForFlag(() => uiReadCalls > 0);

    await vi.advanceTimersByTimeAsync(BOOT_FETCH_TIMEOUT_MS + 10);
    await settleAsync(12);
    expect(rpcResults(port)[0]).toMatchObject({
      ok: true,
      data: { state: 'error', error: { code: 'boot_timeout' } },
    });
    expect(await dbMod.db.meta.get(dbMod.META_UI_STATE_HYDRATED)).toBeUndefined();

    hangRead = false;
    port.send({ kind: 'rpc', id: 'boot-2', method: 'boot.status' });
    await waitForFlag(() => uiReadCalls > 1);
    await settleAsync(15);
    const results = rpcResults(port);
    expect(results[results.length - 1]).toMatchObject({
      ok: true,
      data: { state: 'authenticated', error: null },
    });
    const hydrated = await dbMod.db.meta.get(dbMod.META_UI_STATE_HYDRATED);
    expect(hydrated?.value).toEqual(expect.any(Number));
  });
});
