// ONNX runtime seam: the ONLY module importing @huggingface/transformers.
//
// The package is loaded lazily via dynamic import inside init so unit tests
// of the algorithm/protocol never touch ORT binaries (tests inject a fake
// load function instead). ORT WASM binaries are self-hosted from the npm
// package (vite copies them to `ort/`; see vite.config.ts) -- no CDN fetch
// at runtime. The HF model download is the only external fetch, and model
// bytes persist through the transformers.js Cache API (never Dexie).

import { MAX_SEQ_LEN } from './algorithm';
import type {
  CompressionScorerPort,
  CompressionTokenizerPort,
} from './algorithm';
import {
  CompressionNotSupportedError,
  canonicalModel,
  canonicalQuantize,
  resolveModelSelection,
} from './manifest';
import type {
  ExecutionProvider,
  ModelRequest,
  ModelSelection,
  ModelTierEntry,
  QuantizeRequest,
  ResolvedQuantize,
} from './manifest';

export interface CompressionProgress {
  file: string;
  received: number;
  total: number;
}

export interface CompressionRuntime {
  tokenizer: CompressionTokenizerPort;
  scorer: CompressionScorerPort;
  tier: ModelTierEntry;
  ep: ExecutionProvider;
  /** Quantize knob as requested by the client ('auto' stays 'auto'). */
  quantize: QuantizeRequest;
  /** Model knob as requested by the client ('auto' = adapter probe chose). */
  modelRequest?: ModelRequest;
  resolvedQuantize: ResolvedQuantize;
  /** HF repo id of the loaded tier (mirrors the sidecar `model` field). */
  model: string;
  dispose(): void;
}

export interface LoadCompressionRuntimeArgs {
  quantize?: QuantizeRequest;
  /** Forced tier bypasses the adapter probe; 'auto' (default) probes. */
  model?: ModelRequest;
  onProgress?: (progress: CompressionProgress) => void;
}

export type LoadCompressionRuntime = (
  args: LoadCompressionRuntimeArgs,
) => Promise<CompressionRuntime>;

// --- Minimal structural view of @huggingface/transformers v3 ---------------
interface TensorLike {
  dims: readonly number[];
  data: ArrayLike<number> | ArrayLike<bigint>;
  dispose?: () => void;
  to?: (dtype: string) => TensorLike;
}

interface BatchEncodingLike {
  input_ids: TensorLike;
  attention_mask: TensorLike;
  token_type_ids?: TensorLike;
}

interface TokenizerLike {
  (text: string, options?: Record<string, unknown>): BatchEncodingLike;
  tokenize(text: string, options?: { add_special_tokens?: boolean }): string[];
  convert_ids_to_tokens(ids: (number | bigint)[]): string[];
  all_special_ids: number[];
}

interface ModelLike {
  (inputs: BatchEncodingLike): Promise<{ logits: TensorLike }>;
  dispose?: () => void;
}

interface FromPretrainedOptions {
  revision?: string;
  device?: string;
  dtype?: string;
  model_file_name?: string;
  progress_callback?: (event: {
    status?: string;
    file?: string;
    loaded?: number;
    total?: number;
  }) => void;
}

export interface TransformersShape {
  env: {
    allowRemoteModels?: boolean;
    allowLocalModels?: boolean;
    useBrowserCache?: boolean;
    backends: { onnx: { wasm: { wasmPaths?: string | Record<string, string> } } };
  };
  AutoTokenizer: {
    from_pretrained(path: string, options?: FromPretrainedOptions): Promise<TokenizerLike>;
  };
  AutoModelForTokenClassification: {
    from_pretrained(path: string, options?: FromPretrainedOptions): Promise<ModelLike>;
  };
}

let transformersPromise: Promise<TransformersShape> | null = null;

function loadTransformers(): Promise<TransformersShape> {
  transformersPromise ??= import('@huggingface/transformers').then(
    (mod) => mod as unknown as TransformersShape,
  );
  return transformersPromise;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const WEBGPU_ADAPTER_PROBE_TIMEOUT_MS = 4000;

interface GpuLike {
  requestAdapter(options?: unknown): Promise<unknown>;
}

/**
 * The single adapter probe per worker lifetime: request an actual WebGPU
 * adapter (bounded). Present -> true; absent gpu, a null adapter,
 * rejection, or timeout -> false. Presence of `navigator.gpu` alone is
 * NOT sufficient (headless Chromium exposes it with no adapter). The
 * result chooses the TIER only (large vs base model); the execution
 * provider follows the dtype (manifest.resolveModelSelection: q8 always
 * WASM, fp16 reserved WebGPU) -- adapter presence never selects the EP.
 * There is deliberately no same-context cross-device retry after a failed
 * session creation: ORT caches the failed backend init, so a second EP
 * in one worker lifetime re-throws the original backend error.
 */
export async function probeWebGpuAdapter(
  timeoutMs: number = WEBGPU_ADAPTER_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  if (typeof navigator === 'undefined') return false;
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  if (!gpu || typeof gpu.requestAdapter !== 'function') return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const adapter = await Promise.race([gpu.requestAdapter(), timeout]);
    return adapter != null;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function ortWasmBaseUrl(): string {
  const base = import.meta.env.BASE_URL ?? '/';
  const origin =
    typeof location !== 'undefined' && location.origin ? location.origin : '';
  return new URL(`${base}ort/`, origin || 'http://localhost').href;
}

function configureTransformers(mod: TransformersShape): void {
  mod.env.allowRemoteModels = true;
  mod.env.allowLocalModels = false;
  mod.env.useBrowserCache = true;
  mod.env.backends.onnx.wasm.wasmPaths = ortWasmBaseUrl();
}

function progressForwarder(
  onProgress?: (progress: CompressionProgress) => void,
): (event: { file?: string; loaded?: number; total?: number }) => void {
  return (event) => {
    if (!onProgress || !event.file) return;
    onProgress({
      file: event.file,
      received: typeof event.loaded === 'number' ? event.loaded : 0,
      total: typeof event.total === 'number' ? event.total : 0,
    });
  };
}

function specialTokenStrings(tokenizer: TokenizerLike, kind: string): Set<string> {
  try {
    const ids = tokenizer.all_special_ids ?? [];
    if (ids.length > 0) return new Set(tokenizer.convert_ids_to_tokens(ids));
  } catch {
    // Fall through to the per-kind defaults below.
  }
  return new Set(
    kind === 'bert'
      ? ['[PAD]', '[UNK]', '[CLS]', '[SEP]', '[MASK]']
      : ['<s>', '</s>', '<pad>', '<unk>', '<mask>'],
  );
}

export async function loadForSelection(
  mod: TransformersShape,
  selection: ModelSelection,
  quantize: QuantizeRequest,
  modelRequest: ModelRequest,
  onProgress?: (progress: CompressionProgress) => void,
): Promise<CompressionRuntime> {
  const { tier, file, ep } = selection;
  const progress = progressForwarder(onProgress);

  const tokenizer = await mod.AutoTokenizer.from_pretrained(tier.repo, {
    revision: tier.revision,
    progress_callback: progress,
  });

  const model = await mod.AutoModelForTokenClassification.from_pretrained(tier.repo, {
    revision: tier.revision,
    device: ep,
    dtype: file.transformers.dtype,
    ...(file.transformers.modelFileName
      ? { model_file_name: file.transformers.modelFileName }
      : {}),
    progress_callback: progress,
  });

  const tokenizerPort: CompressionTokenizerPort = {
    kind: tier.tokenizerKind,
    tokenize: (text) => tokenizer.tokenize(text, { add_special_tokens: false }),
    specialTokens: specialTokenStrings(tokenizer, tier.tokenizerKind),
  };

  const scorer: CompressionScorerPort = {
    async scoreChunk(text: string) {
      // Python's TokenClfDataset truncates the special-wrapped sequence to
      // MAX_SEQ_LEN; mirror that cap so 511-token hard chunks stay valid.
      const inputs = tokenizer(text, { truncation: true, max_length: MAX_SEQ_LEN });
      const tokens = tokenizer
        .tokenize(text, { add_special_tokens: true })
        .slice(0, MAX_SEQ_LEN);
      const tensors: TensorLike[] = [inputs.input_ids, inputs.attention_mask];
      if (inputs.token_type_ids) tensors.push(inputs.token_type_ids);
      try {
        const outputs = await model(inputs);
        let logits = outputs.logits;
        if (logits && typeof logits.to === 'function') {
          const converted = logits.to('float32');
          if (converted !== logits) tensors.push(converted);
          logits = converted;
        }
        tensors.push(logits);
        const dims = logits.dims;
        if (
          dims.length !== 3 ||
          dims[0] !== 1 ||
          dims[1] !== tokens.length ||
          dims[2] < 2
        ) {
          throw new Error(
            `model logits shape [${dims.join(', ')}] misaligned with ${tokens.length} tokens`,
          );
        }
        const data = logits.data as ArrayLike<number>;
        const flat: number[] = new Array(data.length);
        for (let i = 0; i < data.length; i++) flat[i] = Number(data[i]);
        return { tokens, logits: flat };
      } finally {
        for (const tensor of tensors) {
          try {
            tensor.dispose?.();
          } catch {
            // Tensor already disposed by the runtime; nothing to clean up.
          }
        }
      }
    },
  };

  return {
    tokenizer: tokenizerPort,
    scorer,
    tier,
    ep,
    quantize,
    modelRequest,
    resolvedQuantize: selection.quantize,
    model: tier.repo,
    dispose: () => {
      try {
        model.dispose?.();
      } catch {
        // Session already released; dispose is best-effort cleanup only.
      }
    },
  };
}

/**
 * Load the compression runtime with ONE adapter probe per worker
 * lifetime: probeWebGpuAdapter picks the tier (adapter present -> large,
 * absent -> base) unless a forced `model` tier bypasses the probe, and
 * resolveModelSelection pairs it with the
 * correctness-gated EP for the dtype (q8 always WASM; fp16 reserved
 * WebGPU). That single selection is loaded. A session-creation failure
 * after the probe propagates as unavailable -- never a silent
 * cross-device retry in the same worker lifetime (ORT caches the failed
 * backend init). `fp16` without a WebGPU adapter throws
 * CompressionNotSupportedError from the manifest before any load, and an
 * fp16 load failure surfaces the same way instead of silently changing
 * precision.
 */
export async function loadCompressionRuntime(
  args: LoadCompressionRuntimeArgs = {},
): Promise<CompressionRuntime> {
  const quantize = canonicalQuantize(args.quantize);
  const modelRequest = canonicalModel(args.model);
  // A forced tier bypasses the adapter probe for tier choice; the probe
  // still runs for `auto` and whenever fp16 eligibility needs it.
  const adapterPresent =
    modelRequest !== 'auto' && quantize !== 'fp16'
      ? false
      : await probeWebGpuAdapter();

  // NotSupported (fp16 without adapter/large file) propagates untouched.
  const selection = resolveModelSelection(adapterPresent, quantize, modelRequest);

  const mod = await loadTransformers();
  configureTransformers(mod);

  try {
    return await loadForSelection(mod, selection, quantize, modelRequest, args.onProgress);
  } catch (err) {
    if (quantize === 'fp16') {
      throw new CompressionNotSupportedError(
        `quantize fp16 load failed on WebGPU: ${errorMessage(err)}`,
      );
    }
    throw err instanceof Error ? err : new Error(String(err));
  }
}
