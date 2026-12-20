import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerClient } from '../worker-client';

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
  port = new FakePort();
  onerror: ((event: ErrorEvent) => void) | null = null;
  constructor(
    public url: URL,
    public options: WorkerOptions,
  ) {
    FakeSharedWorker.instances.push(this);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeSharedWorker.instances = [];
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

  it('does not auto-reconnect after an explicit disconnect and rejects pending calls', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = new WorkerClient({ requestTimeoutMs: 5000 });
    client.connect();
    const pending = client.rpc('ping').catch((err) => err);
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

    const withFunction = client.rpc('records.create', {
      kind: 'universe',
      body: { name: 'Realm', onClick: () => undefined },
    });
    await expect(withFunction).rejects.toMatchObject({
      code: 'invalid_params',
      retryable: false,
      network: false,
    });
    const withSymbol = client.rpc('records.create', {
      body: { name: Symbol('realm') },
    });
    await expect(withSymbol).rejects.toMatchObject({ code: 'invalid_params', network: false });
    const cyclic: Record<string, unknown> = { name: 'loop' };
    cyclic.self = cyclic;
    const withCycle = client.rpc('records.create', { body: cyclic });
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

    await expect(client.rpc('records.create', { body: { name: 'x' } })).rejects.toMatchObject({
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
