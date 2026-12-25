// The real backend, run on a worker thread so /health keeps answering while a
// model loads or a long text is compressed. It loads the same pinned ONNX
// models through the same code as the browser engine, on the CPU.

import { parentPort } from 'node:worker_threads';
import { compressText, tokenSimilarity } from '../../ui/nuxtui/src/compression/algorithm';
import {
  CANARY_GOLDENS,
  CANARY_MIN_SIMILARITY,
  CANARY_RATE,
  CANARY_TEXT,
  resolveModelSelection,
} from '../../ui/nuxtui/src/compression/manifest';
import type { CompressionTierId } from '../../ui/nuxtui/src/compression/manifest';
import { loadForSelection } from '../../ui/nuxtui/src/compression/runtime';
import type { CompressionRuntime, TransformersShape } from '../../ui/nuxtui/src/compression/runtime';
import { dropPartialDownloads } from './models';
import type { Backend } from './models';

/** The library warns this for every file sent without a length; it reads like an error. */
function hideContentLengthWarning(): void {
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (!String(args[0]).startsWith('Unable to determine content-length')) warn(...args);
  };
}

export function createEngine(cacheDir: string): Backend {
  hideContentLengthWarning();
  const runtimes = new Map<CompressionTierId, CompressionRuntime>();
  let library: Promise<TransformersShape> | null = null;

  function transformers(): Promise<TransformersShape> {
    library ??= import('@huggingface/transformers').then((mod) => {
      mod.env.cacheDir = cacheDir;
      mod.env.allowLocalModels = false;
      return mod as unknown as TransformersShape;
    });
    return library;
  }

  return {
    async check() {
      await transformers();
      await import('js-tiktoken');
    },

    async load(tier) {
      const mod = await transformers();
      await dropPartialDownloads(cacheDir, tier);
      const selection = resolveModelSelection(false, 'int8', tier);
      // 'wasm' is the browser's CPU provider; onnxruntime-node calls it 'cpu'.
      const runtime = await loadForSelection(
        mod,
        { ...selection, ep: 'cpu' as typeof selection.ep },
        'auto',
        tier,
      );
      const golden = CANARY_GOLDENS[tier];
      if (golden !== null) {
        const out = await compressText(CANARY_TEXT, runtime.tokenizer, runtime.scorer, { rate: CANARY_RATE });
        const similarity = tokenSimilarity(runtime.tokenizer.tokenize(out), runtime.tokenizer.tokenize(golden));
        if (similarity < CANARY_MIN_SIMILARITY) {
          runtime.dispose();
          throw new Error(`integrity check failed (similarity ${similarity.toFixed(3)}); delete ${cacheDir} to download again`);
        }
      }
      runtimes.set(tier, runtime);
    },

    async unload(tier) {
      runtimes.get(tier)?.dispose();
      runtimes.delete(tier);
    },

    async compress(tier, text, options) {
      const runtime = runtimes.get(tier);
      if (!runtime) throw new Error(`model tier ${tier} is not loaded`);
      return compressText(text, runtime.tokenizer, runtime.scorer, options);
    },
  };
}

interface Call {
  id: number;
  method: keyof Backend;
  args: unknown[];
}

/** Worker side: one call at a time, since a session is not safe to share. */
export function serveEngine(cacheDir: string): void {
  const engine = createEngine(cacheDir) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  let chain: Promise<unknown> = Promise.resolve();
  parentPort?.on('message', ({ id, method, args }: Call) => {
    chain = chain.then(() =>
      engine[method](...args).then(
        (value) => parentPort?.postMessage({ id, ok: true, value }),
        (err: unknown) =>
          parentPort?.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) }),
      ),
    );
  });
}
