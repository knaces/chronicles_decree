import { describe, expect, it } from 'vitest';
import {
  CompressionClient,
  CompressionRequestError,
  CompressionUnavailableError,
} from '../client';
import type { CompressionWorkerLike } from '../client';

/** Scripted worker: answers init/compress/health per the wire protocol. */
class FakeWorker implements CompressionWorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  received: unknown[] = [];
  terminated = false;
  failCompress = false;
  unreachable = false;
  failPost = false;

  postMessage(message: unknown): void {
    if (this.failPost) throw new Error('worker terminated');
    this.received.push(message);
    const msg = message as { type?: string; id?: string | number };
    queueMicrotask(() => {
      if (this.terminated) return;
      if (msg.type === 'init') {
        this.push({ type: 'state', state: { phase: 'loading', quantize: 'auto' } });
        if (!this.unreachable) {
          this.push({
            type: 'state',
            state: { phase: 'ready', model: 'test/model', quantize: 'auto', ep: 'wasm' },
          });
        }
      } else if (msg.type === 'health') {
        this.push({ type: 'state', state: { phase: 'ready', model: 'test/model', quantize: 'auto', ep: 'wasm' } });
      } else if (msg.type === 'compress') {
        if (this.failCompress) {
          this.push({ type: 'result', id: msg.id, ok: false, kind: 'not_ready', error: 'not ready yet' });
        } else {
          this.push({ type: 'result', id: msg.id, ok: true, text: 'alpha', model: 'test/model', quantize: 'auto' });
        }
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  private push(data: unknown): void {
    this.onmessage?.({ data });
  }
}

describe('CompressionClient', () => {
  it('init resolves on ready and tracks state pushes', async () => {
    const worker = new FakeWorker();
    const client = new CompressionClient(() => worker);
    const seen: string[] = [];
    client.onState((s) => seen.push(s.phase));

    const state = await client.init();
    expect(state.phase).toBe('ready');
    expect(client.getState()).toMatchObject({ phase: 'ready', model: 'test/model' });
    expect(seen).toEqual(['loading', 'ready']);
    expect(worker.received).toEqual([{ type: 'init', quantize: 'auto' }]);

    // Idempotent second init does not repost.
    await client.init();
    expect(worker.received).toHaveLength(1);
    client.dispose();
  });

  it('init with a forced model posts it, idempotently; a different model reloads', async () => {
    const worker = new FakeWorker();
    const client = new CompressionClient(() => worker);

    const state = await client.init('auto', 'large');
    expect(state.phase).toBe('ready');
    expect(worker.received).toEqual([{ type: 'init', quantize: 'auto', model: 'large' }]);

    await client.init('auto', 'large');
    expect(worker.received).toHaveLength(1);

    await client.init('auto', 'base');
    expect(worker.received).toHaveLength(2);
    expect(worker.received.at(-1)).toEqual({ type: 'init', quantize: 'auto', model: 'base' });

    await client.init();
    expect(worker.received).toHaveLength(3);
    expect(worker.received.at(-1)).toEqual({ type: 'init', quantize: 'auto' });
    client.dispose();
  });

  it('compress resolves with text/model/quantize and rejects by kind', async () => {
    const worker = new FakeWorker();
    const client = new CompressionClient(() => worker);
    await client.init();

    const ok = await client.compress('alpha beta', { rate: 0.5 });
    expect(ok).toEqual({ text: 'alpha', model: 'test/model', quantize: 'auto' });
    expect(worker.received.at(-1)).toMatchObject({ type: 'compress', text: 'alpha beta', rate: 0.5 });

    worker.failCompress = true;
    await expect(client.compress('alpha beta')).rejects.toMatchObject({
      name: 'CompressionRequestError',
      kind: 'not_ready',
      message: 'not ready yet',
    });
    expect(CompressionRequestError).toBeDefined();
    client.dispose();
  });

  it('unavailable state rejects a pending init', async () => {
    const worker = new FakeWorker();
    worker.unreachable = true;
    const client = new CompressionClient(() => worker);
    const pending = client.init();
    // Drive the unavailable transition manually.
    queueMicrotask(() =>
      worker.onmessage?.({
        data: { type: 'state', state: { phase: 'unavailable', quantize: 'auto', error: 'not_supported' } },
      }),
    );
    await expect(pending).rejects.toBeInstanceOf(CompressionUnavailableError);
    client.dispose();
  });

  it('health resolves with the next state push', async () => {
    const worker = new FakeWorker();
    const client = new CompressionClient(() => worker);
    const state = await client.health();
    expect(state.phase).toBe('ready');
    client.dispose();
  });

  it('dispose rejects pending calls and terminates the worker', async () => {
    const worker = new FakeWorker();
    worker.unreachable = true;
    const client = new CompressionClient(() => worker);
    const pending = client.init();
    client.dispose();
    await expect(pending).rejects.toThrow(/disposed/);
    expect(worker.terminated).toBe(true);
  });

  it('cleans pending registrations when postMessage throws', async () => {
    const worker = new FakeWorker();
    worker.failPost = true;
    const client = new CompressionClient(() => worker);
    await expect(client.init()).rejects.toThrow('worker terminated');
    await expect(client.health()).rejects.toThrow('worker terminated');
    await expect(client.compress('text')).rejects.toThrow('worker terminated');
    worker.failPost = false;
    worker.onmessage?.({ data: { type: 'state', state: { phase: 'ready', model: 'm', quantize: 'auto', ep: 'wasm' } } });
    expect(client.getState().phase).toBe('ready');
    client.dispose();
  });
});
