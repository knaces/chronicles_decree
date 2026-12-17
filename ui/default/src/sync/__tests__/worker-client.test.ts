import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerClient } from '../worker-client';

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
    this.posted.push(message);
  }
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
