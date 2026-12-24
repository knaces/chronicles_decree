import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNC_SCHEMA_VERSION, WORKER_PROTOCOL_VERSION } from '../worker-rpc';
import { WORKER_BUILD_ID } from '../build-id';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse } from './fixtures';

type WorkerModule = typeof import('../worker');

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  closed = false;
  posted: unknown[] = [];
  failNextPost = false;
  failPost: ((message: unknown) => boolean) | null = null;

  start(): void {}

  close(): void {
    this.closed = true;
  }

  postMessage(message: unknown): void {
    if (this.failNextPost) {
      this.failNextPost = false;
      throw new Error('post failed');
    }
    if (this.failPost?.(message)) throw new Error('post failed');
    this.posted.push(structuredClone(message));
  }

  send(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

function attach(worker: WorkerModule, port: FakePort): MessagePort {
  worker.attachPort(port as unknown as MessagePort);
  return port as unknown as MessagePort;
}

function postedOfKind(port: FakePort, kind: string): Array<Record<string, unknown>> {
  return port.posted.filter(
    (message) => (message as { kind?: string }).kind === kind,
  ) as Array<Record<string, unknown>>;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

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

let worker: WorkerModule | null = null;

beforeEach(async () => {
  vi.resetModules();
  worker = await import('../worker');
  const dbMod = await import('../db');
  await dbMod.clearAllTables();
});

afterEach(() => {
  worker?.stopFeed();
  worker?.stopAllJobTasks();
  worker?.stopWorkerRuntime();
  worker = null;
  vi.unstubAllGlobals();
});

describe('worker port protocol', () => {
  it('epoch is minted per worker module instance', async () => {
    const firstEpoch = worker!.workerEpoch;
    expect(firstEpoch.length).toBeGreaterThan(0);
    vi.resetModules();
    worker = await import('../worker');
    expect(worker.workerEpoch).not.toBe(firstEpoch);
  });

  it('attachPort replays hello and status with the same epoch on same-instance reattach and cleans closed ports', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') return Promise.resolve(jsonResponse(authStatus()));
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = new FakePort();
    attach(worker!, first);
    expect(worker!.attachedPortCount()).toBe(1);
    expect(first.posted[0]).toEqual({
      kind: 'hello',
      epoch: worker!.workerEpoch,
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
    });
    const firstStatus = postedOfKind(first, 'status')[0] as { status: SyncStatus };
    expect(firstStatus.status.epoch).toBe(worker!.workerEpoch);
    expect(firstStatus.status.protocol).toBe(WORKER_PROTOCOL_VERSION);
    expect(firstStatus.status.schemaVersion).toBe(SYNC_SCHEMA_VERSION);
    expect(firstStatus.status.state).toBe('booting');

    // Same-instance reattach on a second port replays hello + status with the same epoch.
    const second = new FakePort();
    attach(worker!, second);
    expect(worker!.attachedPortCount()).toBe(2);
    expect(postedOfKind(second, 'hello')[0]).toEqual({
      kind: 'hello',
      epoch: worker!.workerEpoch,
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
    });
    const secondStatus = postedOfKind(second, 'status')[0] as { status: SyncStatus };
    expect(secondStatus.status.epoch).toBe(firstStatus.status.epoch);

    // A port-close message detaches the port and closes the worker-side handle.
    first.send({ kind: 'port-close' });
    await flushMicrotasks();
    expect(worker!.attachedPortCount()).toBe(1);
    expect(first.onmessage).toBeNull();
    expect(first.closed).toBe(true);

    // The closed port receives nothing more; the live port keeps receiving.
    await worker!.refreshAuth();
    expect(first.posted.filter((message) => (message as { kind?: string }).kind === 'status')).toHaveLength(1);
    expect(postedOfKind(second, 'status').length).toBeGreaterThan(1);

    // Repeated port-close and closing the last port are no-ops once detached.
    first.send({ kind: 'port-close' });
    second.send({ kind: 'port-close' });
    await flushMicrotasks();
    expect(worker!.attachedPortCount()).toBe(0);
    expect(second.closed).toBe(true);
  });

  it('guarded broadcast drops a port whose postMessage throws and keeps live ports updated', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') return Promise.resolve(jsonResponse(authStatus()));
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const failing = new FakePort();
    const live = new FakePort();
    attach(worker!, failing);
    attach(worker!, live);
    failing.failNextPost = true;

    await worker!.refreshAuth();

    expect(worker!.attachedPortCount()).toBe(1);
    expect(failing.closed).toBe(true);
    expect(failing.onmessage).toBeNull();
    expect(postedOfKind(live, 'status').length).toBeGreaterThan(1);
    expect(postedOfKind(failing, 'status')).toHaveLength(1);
  });

  it('guarded rpc-result drops the requesting port when the response post throws', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
      if (url === '/auth/status') return Promise.resolve(jsonResponse(AUTHENTICATED));
      if (url === '/account') return Promise.resolve(jsonResponse({ account: ACCOUNT }));
      if (url === '/ui-state/read') return Promise.resolve(uiStateReadResponse());
      if (url === '/ui-state/events') return pendingAbort(init?.signal);
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const failing = new FakePort();
    const live = new FakePort();
    attach(worker!, failing);
    attach(worker!, live);
    failing.failPost = (message) => (message as { kind?: string }).kind === 'rpc-result';

    failing.send({ kind: 'rpc', id: 'boot-fail', method: 'boot.status' });
    await vi.waitFor(() => {
      expect(failing.closed).toBe(true);
    });
    expect(worker!.attachedPortCount()).toBe(1);
    expect(failing.onmessage).toBeNull();
    expect(postedOfKind(live, 'status').length).toBeGreaterThan(1);
  });

  it('chat scope_removed consumer cleans the shared mirror and broadcasts chat-deleted once per chat', async () => {
    const dbMod = await import('../db');
    await dbMod.db.chats.put({
      id: 'c-del',
      name: 'Deleted Chat',
      created_at: 1,
      updated_at: 1,
      revision: 1,
      settings: { values: {}, revision: 1, updated_at: 1 },
      has_more_rows: false,
      has_more_images: false,
      synced_at: 1,
    });
    await dbMod.db.rows.put({
      id: 'r1',
      chatId: 'c-del',
      position: 1,
      parent: '',
      role: 'assistant',
      author: 'Aria',
      member_id: '',
      text: 'gone',
      origin: '',
      meta: {},
      variants: [],
      variant_index: 0,
      turn_ordinal: 1,
      created_at: 1,
      updated_at: 1,
      revision: 1,
    });
    const port = new FakePort();
    attach(worker!, port);
    port.posted.length = 0;

    await worker!.handleChatScopeRemoved('chat:c-del');
    await worker!.handleChatScopeRemoved('chat:c-del');
    await worker!.handleChatScopeRemoved('ui');

    expect(await dbMod.db.chats.get('c-del')).toBeUndefined();
    expect(await dbMod.db.rows.count()).toBe(0);
    const pushes = postedOfKind(port, 'chat-deleted');
    expect(pushes).toEqual([{ kind: 'chat-deleted', chatId: 'c-del' }]);
  });

  it('same-worker reattach replays status, re-runs no boot, and forces one auth/resync refresh', async () => {
    let capabilityCalls = 0;
    let authStatusCalls = 0;
    let accountCalls = 0;
    let uiReadCalls = 0;
    let feedCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/capabilities') {
        capabilityCalls++;
        return Promise.resolve(jsonResponse(CAPABILITIES));
      }
      if (url === '/auth/status') {
        authStatusCalls++;
        return Promise.resolve(jsonResponse(AUTHENTICATED));
      }
      if (url === '/account') {
        accountCalls++;
        return Promise.resolve(jsonResponse({ account: ACCOUNT }));
      }
      if (url === '/ui-state/read') {
        uiReadCalls++;
        return Promise.resolve(uiStateReadResponse());
      }
      if (url === '/ui-state/events') {
        feedCalls++;
        return pendingAbort(init?.signal);
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = new FakePort();
    attach(worker!, first);
    first.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
    await vi.waitFor(() => {
      expect(postedOfKind(first, 'rpc-result')).toHaveLength(1);
    });
    const firstResult = postedOfKind(first, 'rpc-result')[0] as {
      ok: boolean;
      data: SyncStatus;
    };
    expect(firstResult.ok).toBe(true);
    expect(firstResult.data.state).toBe('authenticated');
    expect(firstResult.data.epoch).toBe(worker!.workerEpoch);
    expect(capabilityCalls).toBe(1);
    expect(authStatusCalls).toBe(1);
    expect(accountCalls).toBe(1);
    expect(uiReadCalls).toBe(1);
    expect(feedCalls).toBe(1);

    // The sole port closes, then a new port reattaches to the same worker instance.
    first.send({ kind: 'port-close' });
    const second = new FakePort();
    attach(worker!, second);
    expect(postedOfKind(second, 'hello')[0]).toMatchObject({ epoch: worker!.workerEpoch });
    expect(postedOfKind(second, 'status')).toHaveLength(1);
    await flushMicrotasks();
    expect(authStatusCalls).toBe(1);

    // The reconnecting tab explicitly requests one forced auth/resync pass.
    second.send({ kind: 'reconnect' });
    await vi.waitFor(() => {
      expect(authStatusCalls).toBe(2);
      expect(uiReadCalls).toBe(2);
      expect(feedCalls).toBe(2);
    });
    // Boot is latched: capabilities are not re-fetched and status is replayed, not re-booted.
    expect(capabilityCalls).toBe(1);
    expect(accountCalls).toBe(2);

    // An explicit boot.status request on the reattached port returns the replayed status
    // without triggering another refresh pass.
    second.send({ kind: 'rpc', id: 'boot-2', method: 'boot.status' });
    await vi.waitFor(() => {
      expect(postedOfKind(second, 'rpc-result')).toHaveLength(1);
    });
    const secondResult = postedOfKind(second, 'rpc-result')[0] as {
      ok: boolean;
      data: SyncStatus;
    };
    expect(secondResult.ok).toBe(true);
    expect(secondResult.data.state).toBe('authenticated');
    expect(authStatusCalls).toBe(2);
    expect(capabilityCalls).toBe(1);

    // An additional tab attaching while a port is live does not force another refresh.
    const third = new FakePort();
    attach(worker!, third);
    await flushMicrotasks();
    expect(worker!.attachedPortCount()).toBe(2);
    expect(postedOfKind(third, 'hello')).toHaveLength(1);
    expect(authStatusCalls).toBe(2);
    expect(capabilityCalls).toBe(1);
  });
});
