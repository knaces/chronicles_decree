import { describe, expect, it, vi } from 'vitest';
import { createCompressionWorker } from '../worker';
import type { CompressionPort, CompressionPushMessage, CompressionState } from '../worker';
import { BASE_TIER, CANARY_TEXT, CompressionNotSupportedError } from '../manifest';
import type { CompressionRuntime } from '../runtime';

class FakePort implements CompressionPort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  posted: CompressionPushMessage[] = [];

  postMessage(message: unknown): void {
    this.posted.push(message as CompressionPushMessage);
  }

  start(): void {}

  send(data: unknown): void {
    this.onmessage?.({ data });
  }

  states(): CompressionState[] {
    return this.posted
      .filter((m) => m.type === 'state')
      .map((m) => (m as { state: CompressionState }).state);
  }

  results(): CompressionPushMessage[] {
    return this.posted.filter((m) => m.type === 'result');
  }
}

const WORD_PROBS: Record<string, number> = { alpha: 0.9, beta: 0.2, boom: 0.9 };

function fakeRuntime(quantize: 'auto' | 'int8' | 'fp16'): CompressionRuntime {
  const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);
  return {
    tier: BASE_TIER,
    ep: 'wasm',
    quantize,
    resolvedQuantize: 'int8',
    model: BASE_TIER.repo,
    dispose: vi.fn(),
    tokenizer: {
      kind: 'bert',
      specialTokens: new Set(['[CLS]', '[SEP]']),
      tokenize: wordsOf,
    },
    scorer: {
      async scoreChunk(text: string) {
        if (text.includes('boom')) throw new Error('inference exploded');
        const words = wordsOf(text);
        const tokens = ['[CLS]', ...words, '[SEP]'];
        const probs = [0.5, ...words.map((w) => WORD_PROBS[w] ?? 0.5), 0.5];
        const logits: number[] = [];
        for (const p of probs) {
          const clipped = Math.min(0.999999, Math.max(0.000001, p));
          logits.push(0, Math.log(clipped / (1 - clipped)));
        }
        return { tokens, logits };
      },
    },
  };
}

function setup(
  loadImpl?: (args: {
    quantize?: 'auto' | 'int8' | 'fp16';
    model?: 'auto' | 'base' | 'large';
  }) => Promise<CompressionRuntime>,
) {
  const logs: string[] = [];
  const loadRuntime = vi.fn(
    loadImpl ??
      (async (args: { quantize?: 'auto' | 'int8' | 'fp16' }) => fakeRuntime(args.quantize ?? 'auto')),
  );
  const core = createCompressionWorker({
    loadRuntime,
    // Protocol tests run on the explicit no-golden skip path; canary
    // enforcement against pinned goldens is covered by dedicated tests.
    canaryGoldens: { base: null, large: null },
    onLog: (message) => logs.push(message),
  });
  const port = new FakePort();
  core.attachPort(port);
  return { core, port, loadRuntime, logs };
}

describe('compression worker protocol', () => {
  it('attach replays idle state; health returns current state', async () => {
    const { core, port } = setup();
    expect(port.states()).toEqual([{ phase: 'idle' }]);
    port.send({ type: 'health' });
    expect(port.states().at(-1)).toEqual({ phase: 'idle' });
    expect(core.getState()).toEqual({ phase: 'idle' });
  });

  it('compress before init answers not_ready', async () => {
    const { core, port } = setup();
    port.send({ type: 'compress', id: 'x1', text: 'alpha beta' });
    await core.whenIdle();
    expect(port.results()).toEqual([
      { type: 'result', id: 'x1', ok: false, kind: 'not_ready', error: 'compression runtime is not ready' },
    ]);
  });

  it('init transitions loading -> ready and is idempotent per quantize', async () => {
    const { core, port, loadRuntime, logs } = setup();
    port.send({ type: 'init' });
    await core.whenIdle();
    expect(port.states().map((s) => s.phase)).toEqual(['idle', 'loading', 'ready']);
    expect(port.states().at(-1)).toMatchObject({
      phase: 'ready',
      model: BASE_TIER.repo,
      quantize: 'auto',
      ep: 'wasm',
    });
    expect(loadRuntime).toHaveBeenCalledTimes(1);
    // No golden pinned yet: the skip is logged explicitly, never silent.
    expect(logs.some((l) => l.includes('canary skipped'))).toBe(true);

    port.posted.length = 0;
    port.send({ type: 'init', quantize: 'auto' });
    await core.whenIdle();
    expect(loadRuntime).toHaveBeenCalledTimes(1);
    expect(port.states().at(-1)?.phase).toBe('ready');
  });

  it('init with a forced model threads it to the runtime and is idempotent per model', async () => {
    const { core, port, loadRuntime } = setup();
    port.send({ type: 'init', quantize: 'auto', model: 'large' });
    await core.whenIdle();
    expect(loadRuntime).toHaveBeenCalledTimes(1);
    expect(loadRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ quantize: 'auto', model: 'large' }),
    );
    expect(core.getState()).toMatchObject({ phase: 'ready', modelRequest: 'large' });

    port.send({ type: 'init', quantize: 'auto', model: 'large' });
    await core.whenIdle();
    expect(loadRuntime).toHaveBeenCalledTimes(1);

    // A different forced model reloads; auto (probe) after forced reloads too.
    port.send({ type: 'init', quantize: 'auto', model: 'base' });
    await core.whenIdle();
    expect(loadRuntime).toHaveBeenCalledTimes(2);
    expect(core.getState()).toMatchObject({ phase: 'ready', modelRequest: 'base' });

    port.send({ type: 'init', quantize: 'auto' });
    await core.whenIdle();
    expect(loadRuntime).toHaveBeenCalledTimes(3);
    expect(core.getState().modelRequest).toBeUndefined();
  });

  it('init with a different quantize reloads the runtime', async () => {
    const { core, port, loadRuntime } = setup();
    port.send({ type: 'init', quantize: 'auto' });
    await core.whenIdle();
    port.send({ type: 'init', quantize: 'int8' });
    await core.whenIdle();
    expect(loadRuntime).toHaveBeenCalledTimes(2);
    expect(core.getState()).toMatchObject({ phase: 'ready', quantize: 'int8' });
  });

  it('compress after ready returns text/model/quantize', async () => {
    const { core, port } = setup();
    port.send({ type: 'init' });
    await core.whenIdle();
    port.send({ type: 'compress', id: 7, text: 'alpha beta', rate: 0.5 });
    await core.whenIdle();
    expect(port.results().at(-1)).toEqual({
      type: 'result',
      id: 7,
      ok: true,
      text: 'alpha',
      model: BASE_TIER.repo,
      quantize: 'auto',
    });
  });

  it('compress with a foreign quantize answers not_supported', async () => {
    const { core, port } = setup();
    port.send({ type: 'init', quantize: 'auto' });
    await core.whenIdle();
    port.send({ type: 'compress', id: 'q1', text: 'alpha beta', quantize: 'fp16' });
    await core.whenIdle();
    expect(port.results().at(-1)).toMatchObject({ id: 'q1', ok: false, kind: 'not_supported' });
  });

  it('inference failures answer kind inference with the error message', async () => {
    const { core, port } = setup();
    port.send({ type: 'init' });
    await core.whenIdle();
    port.send({ type: 'compress', id: 'e1', text: 'boom alpha' });
    await core.whenIdle();
    expect(port.results().at(-1)).toEqual({
      type: 'result',
      id: 'e1',
      ok: false,
      kind: 'inference',
      error: 'inference exploded',
    });
  });

  it('not-supported init lands in unavailable with error not_supported', async () => {
    const { core, port } = setup(async () => {
      throw new CompressionNotSupportedError('fp16 needs webgpu');
    });
    port.send({ type: 'init', quantize: 'fp16' });
    await core.whenIdle();
    expect(core.getState()).toEqual({ phase: 'unavailable', quantize: 'fp16', error: 'not_supported' });
  });

  it('generic load failure lands in unavailable with the error message', async () => {
    const { core, port } = setup(async () => {
      throw new Error('network down');
    });
    port.send({ type: 'init' });
    await core.whenIdle();
    expect(core.getState()).toMatchObject({ phase: 'unavailable', error: 'network down' });
    // A later compress stays not_ready (never a half-loaded runtime).
    port.send({ type: 'compress', id: 'r1', text: 'alpha beta' });
    await core.whenIdle();
    expect(port.results().at(-1)).toMatchObject({ ok: false, kind: 'not_ready' });
  });

  it('canary golden match reaches ready with no skip warning', async () => {
    // Capture the fake runtime's deterministic canary output, then pin it
    // as the golden for a second core: init must enforce and pass.
    const capturer = setup();
    capturer.port.send({ type: 'init' });
    await capturer.core.whenIdle();
    capturer.port.send({ type: 'compress', id: 'cap', text: CANARY_TEXT, rate: 0.5 });
    await capturer.core.whenIdle();
    const captured = capturer.port.results().at(-1) as { ok: true; text: string };
    expect(captured.ok).toBe(true);
    expect(captured.text.length).toBeGreaterThan(0);

    const logs: string[] = [];
    const core = createCompressionWorker({
      loadRuntime: async () => fakeRuntime('auto'),
      canaryGoldens: { base: captured.text, large: null },
      onLog: (m) => logs.push(m),
    });
    const port = new FakePort();
    core.attachPort(port);
    port.send({ type: 'init' });
    await core.whenIdle();
    expect(core.getState()).toMatchObject({ phase: 'ready' });
    expect(logs.some((l) => l.includes('canary skipped'))).toBe(false);
  });

  it('canary golden mismatch lands in unavailable with error integrity', async () => {
    const logs: string[] = [];
    const core = createCompressionWorker({
      loadRuntime: async () => fakeRuntime('auto'),
      canaryGoldens: { base: 'completely unrelated golden words', large: null },
      onLog: (m) => logs.push(m),
    });
    const port = new FakePort();
    core.attachPort(port);
    port.send({ type: 'init' });
    await core.whenIdle();
    expect(core.getState()).toMatchObject({ phase: 'unavailable', error: 'integrity' });
    expect(logs.some((l) => l.includes('canary mismatch'))).toBe(true);
  });

  it('malformed and unknown messages are ignored without throwing', async () => {
    const { core, port } = setup();
    port.send(null);
    port.send('init');
    port.send({ type: 'bogus' });
    await core.whenIdle();
    expect(port.results()).toEqual([]);
    expect(core.getState().phase).toBe('idle');
  });
});
