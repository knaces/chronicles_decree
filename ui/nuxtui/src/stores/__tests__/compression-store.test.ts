import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompressionEngine } from '../compression';
import type {
  CompressionClientLike,
  CompressionSyncLike,
} from '../compression';
import type { CompressionClaimResult } from '@/contracts/wire.generated';
import type { CompressionState } from '@/compression/client';

const SETTINGS = {
  rate: 0.5,
  model: 'large',
  quantize: 'int8',
  force_tokens: ['\n', '"'],
  drop_consecutive: true,
};

function claimResult(
  overrides: Partial<CompressionClaimResult> = {},
): CompressionClaimResult {
  return { enabled: true, settings: { ...SETTINGS }, claims: [], ...overrides };
}

function makeSync() {
  const sync: CompressionSyncLike = {
    claim: vi.fn(async () => claimResult()),
    write: vi.fn(async () => ({ written: true })),
    release: vi.fn(async () => undefined),
  };
  return sync;
}

class FakeClient implements CompressionClientLike {
  state: CompressionState = { phase: 'idle' };
  listeners = new Set<(state: CompressionState) => void>();
  initCalls: Array<{ quantize?: string; model?: string }> = [];
  compressCalls: Array<{ text: string; options?: unknown }> = [];
  disposed = false;
  initError: Error | null = null;
  compressImpl: ((text: string) => Promise<string>) | null = null;

  async init(quantize?: 'auto' | 'int8' | 'fp16', model?: 'auto' | 'base' | 'large') {
    this.initCalls.push({ quantize, model });
    if (this.initError) {
      this.push({ phase: 'unavailable', quantize, error: this.initError.message });
      throw this.initError;
    }
    this.push({ phase: 'loading', quantize });
    this.push({ phase: 'ready', model: 'test/model', quantize: quantize ?? 'auto', ep: 'wasm' });
    return this.state;
  }

  async compress(text: string, options?: unknown) {
    this.compressCalls.push({ text, options });
    const out = this.compressImpl ? await this.compressImpl(text) : `compressed:${text}`;
    return { text: out, model: 'test/model', quantize: 'auto' as const };
  }

  onState(listener: (state: CompressionState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): CompressionState {
    return { ...this.state };
  }

  dispose(): void {
    this.disposed = true;
  }

  push(state: CompressionState): void {
    this.state = { ...state };
    for (const listener of [...this.listeners]) listener({ ...state });
  }
}

function makeEngine(
  options: {
    now?: () => number;
    pollMs?: number;
    onClient?: (client: FakeClient) => void;
  } = {},
) {
  const sync = makeSync();
  const clients: FakeClient[] = [];
  const engine = createCompressionEngine({
    syncLike: sync,
    createClient: () => {
      const client = new FakeClient();
      clients.push(client);
      options.onClient?.(client);
      return client;
    },
    sessionId: 'test-session',
    now: options.now,
    pollMs: options.pollMs,
  });
  return { engine, sync, clients };
}

const claim = (overrides: Record<string, unknown> = {}) => ({
  chat_id: 'chat:1',
  turn_id: 'turn:1',
  text: 'alpha beta gamma delta',
  lease_token: 'tok-1',
  expires_at: Date.now() + 300_000,
  keep_words: [] as string[],
  ...overrides,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('browser compression engine', () => {
  it('does not spawn the worker client until the first claim batch', async () => {
    const { engine, sync, clients } = makeEngine();
    vi.mocked(sync.claim).mockResolvedValue(claimResult());
    await engine.pollOnce();
    expect(sync.claim).toHaveBeenCalledWith({ session_id: 'test-session' });
    expect(clients).toHaveLength(0);
    expect(engine.workerState.value).toEqual({ phase: 'idle' });
    expect(engine.enabled.value).toBe(true);
    engine.dispose();
  });

  it('disabled claim stops the poll loop', async () => {
    vi.useFakeTimers();
    const { engine, sync } = makeEngine({ pollMs: 1_000 });
    vi.mocked(sync.claim).mockResolvedValue(
      claimResult({ enabled: false, claims: [] }),
    );
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.claim).toHaveBeenCalledTimes(1);
    expect(engine.enabled.value).toBe(false);
    expect(engine.running.value).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sync.claim).toHaveBeenCalledTimes(1);
    engine.dispose();
  });

  it('claim -> compress -> write flow uses settings and client-reported model', async () => {
    const { engine, sync, clients } = makeEngine();
    vi.mocked(sync.claim).mockResolvedValue(
      claimResult({
        claims: [
          claim() as never,
          claim({ turn_id: 'turn:2', lease_token: 'tok-2', text: 'second text here', keep_words: ['Ada'] }) as never,
        ],
      }),
    );
    await engine.pollOnce();

    expect(clients).toHaveLength(1);
    const client = clients[0];
    expect(client.initCalls).toEqual([{ quantize: 'int8', model: 'large' }]);
    expect(client.compressCalls.map((call) => call.text)).toEqual([
      'alpha beta gamma delta',
      'second text here',
    ]);
    expect(client.compressCalls[0].options).toEqual({
      rate: 0.5,
      force_tokens: ['\n', '"'],
      drop_consecutive: true,
    });
    expect(client.compressCalls[1].options).toHaveProperty('force_tokens', ['\n', '"', 'Ada']);
    expect(sync.write).toHaveBeenCalledTimes(2);
    expect(sync.write).toHaveBeenLastCalledWith({
      chat_id: 'chat:1',
      turn_id: 'turn:2',
      source: 'second text here',
      text: 'compressed:second text here',
      lease_token: 'tok-2',
      model: 'test/model',
    });
    expect(sync.release).not.toHaveBeenCalled();
    expect(engine.counters.value).toMatchObject({
      claimed: 2,
      compressed: 2,
      written: 2,
      released: 0,
      abandoned: 0,
      errors: 0,
    });
    // Worker state surfaced from onState pushes.
    expect(engine.workerState.value).toMatchObject({ phase: 'ready', model: 'test/model' });
    engine.dispose();
    expect(client.disposed).toBe(true);
  });

  it('re-inits the client when claim settings change quantize/model', async () => {
    const { engine, sync, clients } = makeEngine();
    vi.mocked(sync.claim)
      .mockResolvedValueOnce(claimResult({ claims: [claim() as never] }))
      .mockResolvedValueOnce(
        claimResult({
          settings: { ...SETTINGS, quantize: 'auto', model: 'auto' },
          claims: [claim({ turn_id: 'turn:2' }) as never],
        }),
      );
    await engine.pollOnce();
    await engine.pollOnce();
    expect(clients).toHaveLength(1);
    expect(clients[0].initCalls).toEqual([
      { quantize: 'int8', model: 'large' },
      { quantize: 'auto', model: 'auto' },
    ]);
    engine.dispose();
  });

  it('compression error releases the claim and processing continues serially', async () => {
    const { engine, sync } = makeEngine({
      onClient: (client) => {
        client.compressImpl = async (text: string) => {
          if (text.startsWith('alpha')) throw new Error('inference exploded');
          return `compressed:${text}`;
        };
      },
    });
    vi.mocked(sync.claim).mockResolvedValue(
      claimResult({
        claims: [
          claim() as never,
          claim({ turn_id: 'turn:2', lease_token: 'tok-2', text: 'good text here' }) as never,
        ],
      }),
    );
    await engine.pollOnce();
    expect(sync.release).toHaveBeenCalledWith({
      chat_id: 'chat:1',
      turn_id: 'turn:1',
      lease_token: 'tok-1',
    });
    expect(sync.write).toHaveBeenCalledTimes(1);
    expect(engine.counters.value).toMatchObject({
      claimed: 2,
      compressed: 1,
      written: 1,
      released: 1,
    });
    expect(engine.lastError.value).toContain('inference exploded');
    engine.dispose();
  });

  it('abandons claims inside the lease margin without compressing', async () => {
    let nowMs = 1_000_000;
    const { engine, sync, clients } = makeEngine({ now: () => nowMs });
    vi.mocked(sync.claim).mockResolvedValue(
      claimResult({
        claims: [claim({ expires_at: nowMs + 30_000 }) as never],
      }),
    );
    await engine.pollOnce();
    expect(clients[0].compressCalls).toHaveLength(0);
    expect(sync.write).not.toHaveBeenCalled();
    expect(sync.release).toHaveBeenCalledTimes(1);
    expect(engine.counters.value).toMatchObject({ abandoned: 1, released: 1, written: 0 });
    engine.dispose();
  });

  it('abandons before writing when compression consumed the lease margin', async () => {
    let nowMs = 1_000_000;
    const { engine, sync } = makeEngine({
      now: () => nowMs,
      onClient: (client) => {
        client.compressImpl = async (text: string) => {
          nowMs += 90_000; // leaves 30s < 60s margin at write time
          return `compressed:${text}`;
        };
      },
    });
    vi.mocked(sync.claim).mockResolvedValue(
      claimResult({
        claims: [claim({ expires_at: nowMs + 120_000 }) as never],
      }),
    );
    await engine.pollOnce();
    expect(sync.write).not.toHaveBeenCalled();
    expect(sync.release).toHaveBeenCalledTimes(1);
    expect(engine.counters.value).toMatchObject({ compressed: 1, abandoned: 1, written: 0 });
    engine.dispose();
  });

  it('worker init failure releases every claim in the batch', async () => {
    const { engine, sync } = makeEngine({
      onClient: (client) => {
        client.initError = new Error('not_supported');
      },
    });
    vi.mocked(sync.claim).mockResolvedValue(
      claimResult({
        claims: [
          claim() as never,
          claim({ turn_id: 'turn:2', lease_token: 'tok-2' }) as never,
        ],
      }),
    );
    await engine.pollOnce();
    expect(sync.release).toHaveBeenCalledTimes(2);
    expect(sync.write).not.toHaveBeenCalled();
    expect(engine.counters.value).toMatchObject({ claimed: 2, released: 2, written: 0 });
    expect(engine.workerState.value).toMatchObject({ phase: 'unavailable', error: 'not_supported' });
    engine.dispose();
  });

  it('write failure releases the claim best-effort', async () => {
    const { engine, sync } = makeEngine();
    vi.mocked(sync.claim).mockResolvedValue(claimResult({ claims: [claim() as never] }));
    vi.mocked(sync.write).mockRejectedValue(new Error('cas conflict'));
    await engine.pollOnce();
    expect(sync.release).toHaveBeenCalledWith({
      chat_id: 'chat:1',
      turn_id: 'turn:1',
      lease_token: 'tok-1',
    });
    expect(engine.counters.value).toMatchObject({ compressed: 1, written: 0, released: 1 });
    expect(engine.lastError.value).toContain('cas conflict');
    engine.dispose();
  });

  it('stop releases in-flight claims and disposes the worker without writing', async () => {
    let finish!: (value: string) => void;
    const { engine, sync, clients } = makeEngine({
      onClient: (client) => {
        client.compressImpl = () => new Promise((resolve) => { finish = resolve; });
      },
    });
    vi.mocked(sync.claim).mockResolvedValue(claimResult({ claims: [claim() as never] }));
    const polling = engine.pollOnce();
    while (!finish) await Promise.resolve();
    engine.stop();
    finish('compressed');
    await polling;
    expect(sync.write).not.toHaveBeenCalled();
    expect(sync.release).toHaveBeenCalledWith({ chat_id: 'chat:1', turn_id: 'turn:1', lease_token: 'tok-1' });
    expect(clients[0].disposed).toBe(true);
    expect(engine.workerState.value).toEqual({ phase: 'idle' });
    engine.dispose();
  });

  it('releases claims returned after stop while claim polling is in flight', async () => {
    let finishClaim!: (value: ReturnType<typeof claimResult>) => void;
    const { engine, sync } = makeEngine();
    vi.mocked(sync.claim).mockImplementation(() => new Promise((resolve) => { finishClaim = resolve; }));
    const polling = engine.pollOnce();
    engine.stop();
    finishClaim(claimResult({ claims: [claim() as never] }));
    await polling;
    expect(sync.release).toHaveBeenCalledWith({ chat_id: 'chat:1', turn_id: 'turn:1', lease_token: 'tok-1' });
    expect(sync.write).not.toHaveBeenCalled();
    engine.dispose();
  });

  it('surfaces later worker state pushes (phase/model/error)', async () => {
    const { engine, sync, clients } = makeEngine();
    vi.mocked(sync.claim).mockResolvedValue(claimResult({ claims: [claim() as never] }));
    await engine.pollOnce();
    const client = clients[0];
    client.push({ phase: 'unavailable', model: 'test/model', error: 'integrity' });
    expect(engine.workerState.value).toMatchObject({
      phase: 'unavailable',
      model: 'test/model',
      error: 'integrity',
    });
    engine.dispose();
  });

  it('init failure pauses claims with doubling cooldowns capped at an hour', async () => {
    let nowMs = 1_000_000;
    const { engine, sync } = makeEngine({
      now: () => nowMs,
      onClient: (client) => {
        client.initError = new Error('not_supported');
      },
    });
    vi.mocked(sync.claim).mockResolvedValue(claimResult({ claims: [claim() as never] }));
    await engine.pollOnce();
    expect(sync.claim).toHaveBeenCalledTimes(1);
    let calls = 1;
    for (const minutes of [10, 20, 40, 60, 60]) {
      nowMs += minutes * 60_000 - 1;
      await engine.pollOnce();
      expect(sync.claim).toHaveBeenCalledTimes(calls);
      nowMs += 1;
      await engine.pollOnce();
      calls += 1;
      expect(sync.claim).toHaveBeenCalledTimes(calls);
    }
    engine.dispose();
  });

  it('three consecutive claim failures pause claims and release the rest of the batch', async () => {
    let nowMs = 1_000_000;
    let failing = true;
    const { engine, sync, clients } = makeEngine({
      now: () => nowMs,
      onClient: (client) => {
        client.compressImpl = async (text: string) => {
          if (failing) throw new Error('inference exploded');
          return `compressed:${text}`;
        };
      },
    });
    const batch = (count: number) =>
      claimResult({
        claims: Array.from(
          { length: count },
          (_, i) => claim({ turn_id: `turn:${i}`, expires_at: nowMs + 300_000 }) as never,
        ),
      });
    vi.mocked(sync.claim).mockImplementation(async () => batch(4));
    await engine.pollOnce();
    expect(clients[0].compressCalls).toHaveLength(3);
    expect(sync.release).toHaveBeenCalledTimes(4);
    await engine.pollOnce();
    expect(sync.claim).toHaveBeenCalledTimes(1);

    // A successful write after the pause resets the streak and the doubling.
    nowMs += 10 * 60_000;
    failing = false;
    await engine.pollOnce();
    expect(sync.write).toHaveBeenCalledTimes(4);
    failing = true;
    await engine.pollOnce();
    nowMs += 10 * 60_000;
    await engine.pollOnce();
    expect(sync.claim).toHaveBeenCalledTimes(4);
    engine.dispose();
  });

  it('start clears an active cooldown', async () => {
    const { engine, sync } = makeEngine({
      now: () => 1_000_000,
      onClient: (client) => {
        client.initError = new Error('not_supported');
      },
    });
    vi.mocked(sync.claim).mockResolvedValue(claimResult({ claims: [claim() as never] }));
    await engine.pollOnce();
    await engine.pollOnce();
    expect(sync.claim).toHaveBeenCalledTimes(1);
    engine.start();
    await vi.waitFor(() => expect(sync.claim).toHaveBeenCalledTimes(2));
    engine.dispose();
  });

  it('transient claim failure records the error and the next poll recovers', async () => {
    const { engine, sync } = makeEngine();
    vi.mocked(sync.claim)
      .mockRejectedValueOnce(new Error('worker unavailable'))
      .mockResolvedValueOnce(claimResult());
    await engine.pollOnce();
    expect(engine.lastError.value).toContain('worker unavailable');
    expect(engine.running.value).toBe(false);
    await engine.pollOnce();
    expect(engine.enabled.value).toBe(true);
    expect(sync.claim).toHaveBeenCalledTimes(2);
    engine.dispose();
  });
});

describe('manual compression in the browser engine', () => {
  it('waits for the first claim and uses its policy, writing nothing', async () => {
    const { engine, sync, clients } = makeEngine();
    const out = await engine.compressText('alpha beta');
    expect(out).toEqual({ text: 'compressed:alpha beta', model: 'test/model' });
    expect(sync.claim).toHaveBeenCalledTimes(1);
    expect(clients[0].initCalls).toEqual([{ quantize: 'int8', model: 'large' }]);
    expect(clients[0].compressCalls[0].options).toEqual({
      rate: 0.5,
      force_tokens: ['\n', '"'],
      drop_consecutive: true,
    });
    expect(sync.write).not.toHaveBeenCalled();

    await engine.compressText('gamma');
    expect(sync.claim).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(1);
    expect(clients[0].initCalls).toHaveLength(1);
    engine.dispose();
  });

  it('uses the runtime defaults when the claim cannot be made', async () => {
    const { engine, sync, clients } = makeEngine();
    vi.mocked(sync.claim).mockRejectedValue(new Error('offline'));
    await expect(engine.compressText('alpha')).resolves.toMatchObject({ model: 'test/model' });
    expect(clients[0].initCalls).toEqual([{ quantize: 'auto', model: 'auto' }]);
    expect(clients[0].compressCalls[0].options).toEqual({});
    engine.dispose();
  });

  it('reports a model that cannot load and tries again next time', async () => {
    let fail = true;
    const { engine, clients } = makeEngine({
      onClient: (client) => {
        client.initError = fail ? new Error('model host is offline') : null;
      },
    });
    await expect(engine.compressText('alpha')).rejects.toThrow('model host is offline');
    fail = false;
    clients[0].initError = null;
    await expect(engine.compressText('alpha')).resolves.toMatchObject({ model: 'test/model' });
    expect(clients[0].initCalls).toHaveLength(2);
    engine.dispose();
  });
});
