import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerClient } from '../worker-client';
import type { WorkerConnection } from '../worker-client';
import { WORKER_NAME } from '../worker-rpc';
import type { SyncStatus } from '../worker-rpc';

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  closed = false;
  posted: unknown[] = [];
  nextPostError: unknown = null;
  start(): void {}
  close(): void {
    this.closed = true;
  }
  postMessage(message: unknown): void {
    if (this.nextPostError !== null) {
      const err = this.nextPostError;
      this.nextPostError = null;
      throw err;
    }
    // Real MessagePorts structured-clone every message; emulate that here so
    // Proxy params throw DataCloneError exactly like a browser port.
    this.posted.push(structuredClone(message));
  }
}

function deepReactive<T>(value: T): T {
  if (Array.isArray(value)) {
    return new Proxy(value, {
      get(target, prop, receiver) {
        const current: unknown = Reflect.get(target, prop, receiver);
        return current !== null && typeof current === 'object' ? deepReactive(current) : current;
      },
    }) as unknown as T;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return new Proxy(value as Record<string, unknown>, {
      get(target, prop, receiver) {
        const current: unknown = Reflect.get(target, prop, receiver);
        return current !== null && typeof current === 'object' ? deepReactive(current) : current;
      },
    }) as unknown as T;
  }
  return value;
}

class FakeSharedWorker {
  static instances: FakeSharedWorker[] = [];
  static failConstructs = 0;
  port = new FakePort();
  onerror: ((event: ErrorEvent) => void) | null = null;
  constructor(
    public url: URL,
    public options: WorkerOptions,
  ) {
    if (FakeSharedWorker.failConstructs > 0) {
      FakeSharedWorker.failConstructs--;
      throw new Error('worker constructor failed');
    }
    FakeSharedWorker.instances.push(this);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeSharedWorker.instances = [];
  FakeSharedWorker.failConstructs = 0;
});

function workerStatus(epoch: string, updatedAt: number, state = 'authenticated') {
  return {
    state,
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    opening: false,
    error: null,
    online: true,
    updatedAt,
    epoch,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function postedKind(port: FakePort, kind: string): unknown[] {
  return port.posted.filter((message) => (message as { kind?: string }).kind === kind);
}

function postedRpcMethods(port: FakePort): string[] {
  return port.posted
    .filter((message) => (message as { kind?: string }).kind === 'rpc')
    .map((message) => (message as { method: string }).method);
}

function postedRpcId(port: FakePort, method: string): string {
  const request = port.posted.find(
    (message) =>
      (message as { kind?: string }).kind === 'rpc' &&
      (message as { method?: string }).method === method,
  ) as { id: string } | undefined;
  if (!request) throw new Error(`no posted rpc ${method}`);
  return request.id;
}

function deliverHello(port: FakePort, epoch: string): void {
  port.onmessage?.({ data: { kind: 'hello', epoch } } as MessageEvent);
}

function retire(port: FakePort): void {
  port.onmessage?.({ data: { kind: 'retired' } } as MessageEvent);
}

/** Stand-in document whose visibility the test sets. */
function stubPage(visibilityState: 'visible' | 'hidden') {
  const listeners = new Set<() => void>();
  const page = {
    visibilityState,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    show(next: 'visible' | 'hidden') {
      page.visibilityState = next;
      for (const listener of [...listeners]) listener();
    },
  };
  vi.stubGlobal('document', page);
  return page;
}

function deliverRpcResult(port: FakePort, id: string, data: unknown): void {
  port.onmessage?.({
    data: { kind: 'rpc-result', id, ok: true, data },
  } as MessageEvent);
}

function deliverStatus(port: FakePort, status: ReturnType<typeof workerStatus>): void {
  port.onmessage?.({ data: { kind: 'status', status } } as MessageEvent);
}

describe('WorkerClient identity handshake', () => {
  it('always asks for the worker by its one name', () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient();
    client.connect();
    expect(FakeSharedWorker.instances[0]?.options).toMatchObject({
      name: 'nuxtui-sync',
      type: 'module',
    });
    client.disconnect();
  });
});

describe('WorkerClient end of session', () => {
  it('reports a retired worker once and then stays silent until the reload', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    const ended = vi.fn();
    client.onSessionEnded(ended);
    client.connect();
    const port = FakeSharedWorker.instances[0]!.port;
    deliverHello(port, 'epoch-1');
    const settled = vi.fn();
    void client.rpc('chats.list').then(settled, settled);
    retire(port);
    void client.rpc('health.ping').then(settled, settled);
    client.nudgeOutbox();
    client.reattach();
    await flushMicrotasks();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    expect(FakeSharedWorker.instances).toHaveLength(1);
  });

  it('notices another session, or none, without the message', () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const status = (session: string | null, updatedAt: number, state = 'authenticated') => ({
      ...workerStatus('epoch-1', updatedAt, state),
      authStatus: session === null ? null : { session_id: session },
    });
    for (const next of [status('s2', 5), status(null, 5, 'anonymous')]) {
      const client = new WorkerClient();
      const ended = vi.fn();
      client.onSessionEnded(ended);
      client.connect();
      const port = FakeSharedWorker.instances.at(-1)!.port;
      deliverHello(port, 'epoch-1');
      // Signing in on the login page is not an end, nor are a drifted browser,
      // a worker that starts again or one that fails.
      for (const [i, same] of [
        status(null, 1, 'anonymous'),
        status('s1', 2),
        status(null, 3, 'step_up'),
        status(null, 4, 'booting'),
        status(null, 4, 'error'),
        status('s1', 4),
      ].entries()) {
        deliverStatus(port, same as never);
        expect(ended, String(i)).not.toHaveBeenCalled();
      }
      deliverStatus(port, next as never);
      expect(ended).toHaveBeenCalledTimes(1);
    }
  });

  it('waits with the reload while hidden', () => {
    const page = stubPage('visible');
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient();
    const ended = vi.fn();
    client.onSessionEnded(ended);
    client.connect();
    const port = FakeSharedWorker.instances[0]!.port;
    deliverHello(port, 'epoch-1');
    page.show('hidden');
    retire(port);
    expect(ended).not.toHaveBeenCalled();
    page.show('visible');
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('a page that met a closing worker asks its successor the same question', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient();
    const ended = vi.fn();
    client.onSessionEnded(ended);
    client.connect();
    const asked = client.rpc('boot.status');
    retire(FakeSharedWorker.instances[0]!.port);
    const second = FakeSharedWorker.instances[1]!.port;
    deliverRpcResult(second, postedRpcId(second, 'boot.status'), 'answer');
    await expect(asked).resolves.toBe('answer');
    expect(ended).not.toHaveBeenCalled();
    client.disconnect();
  });
});

describe('WorkerClient on a hidden page', () => {
  it('neither starts nor restarts a worker until the page is visible', async () => {
    const page = stubPage('hidden');
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient();
    client.connect();
    const asked = client.rpc('boot.status');
    client.nudgeOutbox();
    expect(FakeSharedWorker.instances).toHaveLength(0);

    page.show('visible');
    expect(FakeSharedWorker.instances).toHaveLength(1);
    const first = FakeSharedWorker.instances[0]!;
    deliverHello(first.port, 'epoch-1');
    expect(postedKind(first.port, 'outbox-nudge')).toHaveLength(1);
    deliverRpcResult(first.port, postedRpcId(first.port, 'boot.status'), 'answer');
    await expect(asked).resolves.toBe('answer');

    page.show('hidden');
    first.onerror?.({ message: 'gone' } as ErrorEvent);
    await flushMicrotasks();
    expect(FakeSharedWorker.instances).toHaveLength(1);
    page.show('visible');
    expect(FakeSharedWorker.instances).toHaveLength(2);
    client.disconnect();
  });
});

describe('WorkerClient RPC timeout recovery', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects a boot.status timeout, tears down, recreates once, and resumes on a valid hello', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 1000, maxTimeoutReconnects: 1 });
    const statuses: SyncStatus[] = [];
    client.onStatus((status) => statuses.push(status));
    client.connect();
    const firstPort = FakeSharedWorker.instances[0]!.port;
    deliverHello(firstPort, 'epoch-1');
    // Hello-triggered boot.status plus the explicit connect caller request.
    const boot = client.rpc<SyncStatus>('boot.status').catch((err) => err);
    expect(postedRpcMethods(firstPort)).toEqual(['boot.status', 'boot.status']);

    await vi.advanceTimersByTimeAsync(1000);
    const failure = await boot;
    expect(failure).toMatchObject({ code: 'timeout', retryable: true, network: true });
    expect(firstPort.closed).toBe(true);

    await flushMicrotasks();
    expect(FakeSharedWorker.instances).toHaveLength(2);
    expect(FakeSharedWorker.instances[1]?.options.name).toBe(WORKER_NAME);
    const secondPort = FakeSharedWorker.instances[1]!.port;
    deliverHello(secondPort, 'epoch-2');
    expect(postedRpcMethods(secondPort)).toEqual(['boot.status']);
    deliverRpcResult(secondPort, postedRpcId(secondPort, 'boot.status'), workerStatus('epoch-2', 2));
    await flushMicrotasks();
    expect(client.latestStatus).toMatchObject({ epoch: 'epoch-2', state: 'authenticated' });
    expect(statuses.some((status) => status.state === 'error')).toBe(false);
    client.disconnect();
  });

  it('bounds timeout rehandshakes without duplicate recreates and surfaces persistent worker_unavailable after exhaustion', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 1000, maxTimeoutReconnects: 1 });
    const statuses: SyncStatus[] = [];
    client.onStatus((status) => statuses.push(status));
    client.connect();
    const firstPort = FakeSharedWorker.instances[0]!.port;
    const first = client.rpc('health.ping').catch((err) => err);
    const second = client.rpc('chats.list').catch((err) => err);
    expect(postedRpcMethods(firstPort)).toEqual(['health.ping', 'chats.list']);

    await vi.advanceTimersByTimeAsync(1000);
    await expect(first).resolves.toMatchObject({ code: 'timeout', retryable: true });
    await expect(second).resolves.toMatchObject({ code: 'timeout' });
    await flushMicrotasks();
    // Simultaneous pending RPCs share one teardown/recreate, never duplicates.
    expect(FakeSharedWorker.instances).toHaveLength(2);
    const secondPort = FakeSharedWorker.instances[1]!.port;
    deliverHello(secondPort, 'epoch-2');
    const third = client.rpc('health.ping').catch((err) => err);

    await vi.advanceTimersByTimeAsync(1000);
    await expect(third).resolves.toMatchObject({ code: 'timeout' });
    await flushMicrotasks();
    // Attempt budget exhausted: no third recreate, persistent surfaced error.
    expect(FakeSharedWorker.instances).toHaveLength(2);
    expect(client.connected).toBe(false);
    expect(client.latestStatus).toMatchObject({
      state: 'error',
      error: { code: 'worker_unavailable', retryable: true },
    });
    expect(
      statuses.some(
        (status) => status.state === 'error' && status.error?.code === 'worker_unavailable',
      ),
    ).toBe(true);

    // An explicit connect resets the budget and recovers on a valid handshake.
    client.connect();
    expect(FakeSharedWorker.instances).toHaveLength(3);
    const thirdPort = FakeSharedWorker.instances[2]!.port;
    deliverHello(thirdPort, 'epoch-3');
    deliverRpcResult(thirdPort, postedRpcId(thirdPort, 'boot.status'), workerStatus('epoch-3', 3));
    await flushMicrotasks();
    expect(client.latestStatus).toMatchObject({ epoch: 'epoch-3', state: 'authenticated', error: null });
    client.disconnect();
  });
});

describe('WorkerClient transport errors', () => {
  it('re-handshakes immediately by creating a new worker port after a transport error', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient();
    client.connect();
    expect(FakeSharedWorker.instances).toHaveLength(1);
    const firstWorker = FakeSharedWorker.instances[0];
    const firstPort = firstWorker?.port;

    firstWorker?.onerror?.({ message: 'worker crashed' } as ErrorEvent);
    expect(firstPort?.closed).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeSharedWorker.instances).toHaveLength(2);
    expect(client.connected).toBe(true);
    client.disconnect();
  });

  it('spaces out restarts of a worker that keeps failing to start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('SharedWorker', FakeSharedWorker);
      const client = new WorkerClient();
      client.connect();
      const failLatest = async (): Promise<void> => {
        FakeSharedWorker.instances.at(-1)?.onerror?.({ message: 'load failed' } as ErrorEvent);
        await flushMicrotasks();
      };
      await failLatest();
      expect(FakeSharedWorker.instances).toHaveLength(2);
      for (const [index, wait] of [1_000, 2_000, 4_000, 8_000, 15_000, 15_000].entries()) {
        await failLatest();
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(FakeSharedWorker.instances).toHaveLength(2 + index);
        await vi.advanceTimersByTimeAsync(1);
        expect(FakeSharedWorker.instances).toHaveLength(3 + index);
      }
      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not auto-reconnect after an explicit disconnect and rejects pending calls', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    client.connect();
    const pending = client.rpc('health.ping').catch((err) => err);
    const worker = FakeSharedWorker.instances[0];
    worker?.onerror?.({ message: 'boom' } as ErrorEvent);
    // Explicit disconnect cancels the scheduled re-handshake before it runs.
    client.disconnect();
    const error = await pending;
    expect(error).toMatchObject({ code: 'worker_error', retryable: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeSharedWorker.instances).toHaveLength(1);
  });
});

describe('WorkerClient epoch handshake and rehandshake', () => {
  it('requests boot.status on hello, rehandshakes a new epoch, rejects pending RPCs without replay, and ignores stale ports', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    const connections: WorkerConnection[] = [];
    const statusEpochs: string[] = [];
    client.onConnection((connection) => connections.push(connection));
    client.onStatus((status) => statusEpochs.push(status.epoch));

    client.connect();
    const firstWorker = FakeSharedWorker.instances[0];
    const firstPort = firstWorker?.port;
    expect(firstPort).toBeDefined();
    expect(firstPort?.posted).toHaveLength(0);

    deliverHello(firstPort!, 'epoch-1');
    expect(connections[0]).toMatchObject({
      epoch: 'epoch-1',
      generation: 1,
      epochChanged: false,
      reconnected: false,
    });
    expect(client.epoch).toBe('epoch-1');
    expect(postedRpcMethods(firstPort!)).toEqual(['boot.status']);

    deliverRpcResult(firstPort!, postedRpcId(firstPort!, 'boot.status'), workerStatus('epoch-1', 1));
    await flushMicrotasks();
    expect(statusEpochs).toEqual(['epoch-1']);
    expect(client.latestStatus).toMatchObject({ epoch: 'epoch-1', state: 'authenticated' });

    // A duplicate pushed status does not notify subscribers twice.
    deliverStatus(firstPort!, workerStatus('epoch-1', 1));
    expect(statusEpochs).toEqual(['epoch-1']);

    // An arbitrary pending RPC is rejected on port loss and never silently replayed.
    const pending = client.rpc<{ pong: boolean }>('health.ping').catch((err) => err);
    expect(postedRpcMethods(firstPort!)).toEqual(['boot.status', 'health.ping']);
    const staleHandler = firstPort!.onmessage;
    firstWorker?.onerror?.({ message: 'worker crashed' } as ErrorEvent);
    // Teardown happens synchronously; the rehandshake is deferred to one microtask.
    expect(firstPort?.closed).toBe(true);
    expect(firstPort?.onmessage).toBeNull();
    expect(postedKind(firstPort!, 'port-close')).toHaveLength(1);
    expect(client.connected).toBe(false);
    expect(client.latestStatus).toBeNull();

    // Messages routed through a captured stale handler after teardown are ignored.
    staleHandler?.({
      data: { kind: 'status', status: workerStatus('stale-epoch', 2) },
    } as MessageEvent);
    expect(statusEpochs).toEqual(['epoch-1']);

    const error = await pending;
    expect(error).toMatchObject({ code: 'worker_error', retryable: true, network: true });

    await flushMicrotasks();
    expect(FakeSharedWorker.instances).toHaveLength(2);
    const secondPort = FakeSharedWorker.instances[1]?.port;
    expect(secondPort).toBeDefined();
    expect(client.connected).toBe(true);

    // A new worker instance handshakes a new epoch; only boot.status is requested.
    deliverHello(secondPort!, 'epoch-2');
    expect(connections[1]).toMatchObject({
      epoch: 'epoch-2',
      epochChanged: true,
      reconnected: true,
      generation: 2,
    });
    expect(postedRpcMethods(secondPort!)).toEqual(['boot.status']);
    expect(postedRpcMethods(secondPort!)).not.toContain('health.ping');
    expect(postedKind(secondPort!, 'reconnect')).toHaveLength(0);
    deliverRpcResult(secondPort!, postedRpcId(secondPort!, 'boot.status'), workerStatus('epoch-2', 2));
    await flushMicrotasks();
    expect(statusEpochs).toEqual(['epoch-1', 'epoch-2']);
    expect(client.latestStatus).toMatchObject({ epoch: 'epoch-2' });
    client.disconnect();
  });

  it('resets status and re-requests boot.status on same-epoch reattach without replaying RPCs', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    const connections: WorkerConnection[] = [];
    client.onConnection((connection) => connections.push(connection));
    client.connect();
    const firstPort = FakeSharedWorker.instances[0]?.port;
    expect(firstPort).toBeDefined();
    deliverHello(firstPort!, 'epoch-1');
    deliverRpcResult(firstPort!, postedRpcId(firstPort!, 'boot.status'), workerStatus('epoch-1', 1));
    await flushMicrotasks();
    expect(client.latestStatus?.updatedAt).toBe(1);

    const pending = client.rpc('library.universes.list').catch((err) => err);
    expect(postedRpcMethods(firstPort!)).toEqual(['boot.status', 'library.universes.list']);
    // Port-level transport error tears down synchronously and schedules the microtask rebind.
    firstPort!.onmessageerror?.({} as MessageEvent);
    expect(client.connected).toBe(false);
    expect(firstPort?.closed).toBe(true);
    expect(await pending).toMatchObject({ code: 'worker_error' });

    await flushMicrotasks();
    expect(FakeSharedWorker.instances).toHaveLength(2);
    const secondPort = FakeSharedWorker.instances[1]?.port;
    expect(secondPort).toBeDefined();
    deliverHello(secondPort!, 'epoch-1');
    expect(connections[1]).toMatchObject({
      epoch: 'epoch-1',
      epochChanged: false,
      reconnected: true,
      generation: 2,
    });
    // New port bind resets the cached status until the worker replays it; the
    // same-epoch reconnect asks the worker for one forced auth/resync pass.
    expect(client.latestStatus).toBeNull();
    expect(postedKind(secondPort!, 'reconnect')).toEqual([{ kind: 'reconnect' }]);
    expect(postedRpcMethods(secondPort!)).toEqual(['boot.status']);
    expect(postedRpcMethods(secondPort!)).not.toContain('library.universes.list');
    deliverRpcResult(secondPort!, postedRpcId(secondPort!, 'boot.status'), workerStatus('epoch-1', 6));
    await flushMicrotasks();
    expect(client.latestStatus?.updatedAt).toBe(6);
    client.disconnect();
  });

  it('fans out chat-deleted pushes to subscribed listeners and ignores malformed ids', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    const deleted: string[] = [];
    const unsubscribe = client.onChatDeleted((chatId) => deleted.push(chatId));
    client.connect();
    deliverHello(FakeSharedWorker.instances[0]!.port, 'epoch-1');
    const port = FakeSharedWorker.instances[0]!.port;
    port.onmessage?.({ data: { kind: 'chat-deleted', chatId: 'c-del' } } as MessageEvent);
    port.onmessage?.({ data: { kind: 'chat-deleted', chatId: '' } } as MessageEvent);
    port.onmessage?.({ data: { kind: 'chat-deleted', chatId: 7 } } as MessageEvent);
    expect(deleted).toEqual(['c-del']);
    unsubscribe();
    port.onmessage?.({ data: { kind: 'chat-deleted', chatId: 'c-later' } } as MessageEvent);
    expect(deleted).toEqual(['c-del']);
    client.disconnect();
  });

  it('does not reconnect after an explicit disconnect', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    client.connect();
    const port = FakeSharedWorker.instances[0]?.port;
    deliverHello(port!, 'epoch-1');
    const pending = client.rpc('health.ping').catch((err) => err);
    client.disconnect();
    const error = await pending;
    expect(error).toMatchObject({ code: 'worker_closed', retryable: false });
    await flushMicrotasks();
    expect(FakeSharedWorker.instances).toHaveLength(1);
    expect(client.connected).toBe(false);
    expect(client.latestStatus).toBeNull();
  });
});

describe('WorkerClient outbox nudge delivery', () => {
  it('ensures a connection when no port is bound', () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient();
    client.nudgeOutbox();
    expect(FakeSharedWorker.instances).toHaveLength(1);
    const port = FakeSharedWorker.instances[0]?.port;
    expect(port?.posted).toEqual([{ kind: 'outbox-nudge' }]);
    client.disconnect();
  });

  it('queues one coalesced pending nudge across failed connects and flushes it on handshake', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    FakeSharedWorker.failConstructs = 2;
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    client.nudgeOutbox();
    client.nudgeOutbox();
    expect(FakeSharedWorker.instances).toHaveLength(0);

    const pending = client.rpc<{ pong: boolean }>('health.ping');
    const port = FakeSharedWorker.instances[0]?.port;
    expect(port).toBeDefined();
    expect(port?.posted).toHaveLength(1);
    deliverHello(port!, 'epoch-1');
    expect(postedKind(port!, 'outbox-nudge')).toHaveLength(1);
    expect(postedRpcMethods(port!)).toEqual(['health.ping', 'boot.status']);

    deliverRpcResult(port!, postedRpcId(port!, 'health.ping'), { pong: true });
    deliverRpcResult(port!, postedRpcId(port!, 'boot.status'), workerStatus('epoch-1', 1));
    await expect(pending).resolves.toEqual({ pong: true });
    await flushMicrotasks();
    expect(client.latestStatus?.epoch).toBe('epoch-1');
    client.disconnect();
  });

  it('re-queues a nudge when posting fails and sends it once after the rehandshake', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    client.connect();
    const firstPort = FakeSharedWorker.instances[0]?.port;
    deliverHello(firstPort!, 'epoch-1');
    deliverRpcResult(firstPort!, postedRpcId(firstPort!, 'boot.status'), workerStatus('epoch-1', 1));
    await flushMicrotasks();

    firstPort!.nextPostError = new Error('port closed');
    client.nudgeOutbox();
    expect(client.connected).toBe(false);
    await flushMicrotasks();
    expect(FakeSharedWorker.instances).toHaveLength(2);
    const secondPort = FakeSharedWorker.instances[1]?.port;
    deliverHello(secondPort!, 'epoch-1');
    expect(postedKind(secondPort!, 'outbox-nudge')).toHaveLength(1);
    deliverRpcResult(secondPort!, postedRpcId(secondPort!, 'boot.status'), workerStatus('epoch-1', 2));
    await flushMicrotasks();
    client.disconnect();
  });
});

describe('WorkerClient structured-clone safety', () => {
  it('sanitizes nested reactive Proxy params into plain data before postMessage', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient();
    client.connect();
    const when = new Date('2026-01-02T03:04:05.000Z');
    const source = deepReactive({
      id: 'u1',
      body: {
        name: 'Realm',
        data: { sheet: { description: 'x' }, entries: [{ id: 'e1', value: 1 }] },
        tags: ['a', 'b'],
        note: undefined as string | undefined,
        updatedAt: when,
      },
    });
    expect(() => structuredClone(source)).toThrow();

    const promise = client.rpc<{ ok: boolean }>('library.universes.update', source);
    const port = FakeSharedWorker.instances[0]?.port;
    const posted = port?.posted[0] as {
      kind: string;
      id: string;
      method: string;
      params: Record<string, unknown>;
    };
    expect(posted.kind).toBe('rpc');
    expect(posted.method).toBe('library.universes.update');
    expect(posted.params).toEqual({
      id: 'u1',
      body: {
        name: 'Realm',
        data: { sheet: { description: 'x' }, entries: [{ id: 'e1', value: 1 }] },
        tags: ['a', 'b'],
        note: undefined,
        updatedAt: when,
      },
    });
    expect(posted.params).not.toBe(source);
    expect(Object.getPrototypeOf(posted.params)).toBe(Object.prototype);
    const body = posted.params.body as Record<string, unknown>;
    expect(Object.getPrototypeOf(body)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(body.data)).toBe(Object.prototype);
    expect(body.updatedAt).toBeInstanceOf(Date);
    expect((body.updatedAt as Date).getTime()).toBe(when.getTime());
    expect('note' in body).toBe(true);
    expect(body.note).toBeUndefined();

    port?.onmessage?.({
      data: { kind: 'rpc-result', id: posted.id, ok: true, data: { ok: true } },
    } as MessageEvent);
    await expect(promise).resolves.toEqual({ ok: true });
    client.disconnect();
  });

  it('rejects function, symbol and cyclic params without tearing down the connection', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    client.connect();
    const port = FakeSharedWorker.instances[0]?.port;

    const withFunction = client.rpc('library.universes.create', {
      body: { name: 'Realm', onClick: () => undefined },
    });
    await expect(withFunction).rejects.toMatchObject({
      code: 'invalid_params',
      retryable: false,
      network: false,
    });
    const withSymbol = client.rpc('library.universes.create', {
      body: { name: Symbol('realm') },
    });
    await expect(withSymbol).rejects.toMatchObject({ code: 'invalid_params', network: false });
    const cyclic: Record<string, unknown> = { name: 'loop' };
    cyclic.self = cyclic;
    const withCycle = client.rpc('library.universes.create', { body: cyclic });
    await expect(withCycle).rejects.toMatchObject({ code: 'invalid_params', network: false });

    expect(port?.posted).toHaveLength(0);
    expect(port?.closed).toBe(false);
    expect(client.connected).toBe(true);
    expect(FakeSharedWorker.instances).toHaveLength(1);

    const pong = client.rpc<{ pong: boolean }>('health.ping', {
      at: new Date(0),
      missing: undefined,
    });
    const posted = port?.posted[0] as { id: string; params: { at: Date; missing: undefined } };
    expect(posted.params.at).toBeInstanceOf(Date);
    expect('missing' in posted.params).toBe(true);
    port?.onmessage?.({
      data: { kind: 'rpc-result', id: posted.id, ok: true, data: { pong: true } },
    } as MessageEvent);
    await expect(pong).resolves.toEqual({ pong: true });
    client.disconnect();
  });

  it('does not tear down the port when postMessage rejects with DataCloneError', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    client.connect();
    const port = FakeSharedWorker.instances[0]?.port;
    const cloneError = Object.assign(new Error('could not be cloned'), {
      name: 'DataCloneError',
    });
    if (port) port.nextPostError = cloneError;

    await expect(
      client.rpc('library.universes.create', { body: { name: 'x' } }),
    ).rejects.toMatchObject({
      code: 'invalid_params',
      retryable: false,
      network: false,
    });
    expect(port?.closed).toBe(false);
    expect(client.connected).toBe(true);
    expect(FakeSharedWorker.instances).toHaveLength(1);

    const pong = client.rpc<{ pong: boolean }>('health.ping');
    const posted = port?.posted[0] as { id: string };
    port?.onmessage?.({
      data: { kind: 'rpc-result', id: posted.id, ok: true, data: { pong: true } },
    } as MessageEvent);
    await expect(pong).resolves.toEqual({ pong: true });
    client.disconnect();
  });
});
