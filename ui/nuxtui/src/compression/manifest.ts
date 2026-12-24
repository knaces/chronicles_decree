// Browser compression model manifest: two revision-pinned ONNX tiers.
//
// Revisions and file lists verified against the HF API
// (https://huggingface.co/api/models/<repo>/tree/main) at implementation
// time; both repos ship tokenizer.json at the repo root, so the tokenizer
// loads from the same pinned revision (no microsoft-upstream fallback
// needed). Model bytes persist through the transformers.js Cache API
// only; nothing here touches Dexie.

import type { TokenizerKind } from './algorithm';

export type CompressionTierId = 'large' | 'base';
/** Worker init model knob: 'auto' keeps the adapter probe; a forced tier bypasses it. */
export type ModelRequest = 'auto' | CompressionTierId;
export type QuantizeRequest = 'auto' | 'int8' | 'fp16';
export type ResolvedQuantize = 'int8' | 'fp16';
export type ExecutionProvider = 'webgpu' | 'wasm';

export interface TierFileEntry {
  /** HF repo-relative path of the ONNX graph file. */
  file: string;
  /** Byte size of the graph file (external-data payload excluded). */
  sizeBytes: number;
  /** Same-repo external data file when the graph uses that format. */
  externalDataFile?: string;
  /** Byte size of the external-data payload. */
  externalDataSizeBytes?: number;
  /**
   * transformers.js v3 load options that resolve to `file`. v3 builds the
   * graph path as `onnx/model<suffix>.onnx` from the dtype suffix map
   * (q8 -> '_quantized', fp16 -> '_fp16', fp32 -> ''), so the large tier's
   * `model_q8.onnx` is addressed with model_file_name 'model_q8' and the
   * empty-suffix dtype 'fp32' (the graph itself is int8; the dtype label
   * only steers file selection for this token-classification session).
   */
  transformers: { modelFileName?: string; dtype: string };
}

export interface ModelTierEntry {
  id: CompressionTierId;
  /** HF repo id owning the ONNX weights and tokenizer.json. */
  repo: string;
  /** Immutable pinned HF commit sha for weights and tokenizer. */
  revision: string;
  /** License declared by the HF repo card. */
  license: string;
  tokenizerKind: TokenizerKind;
  files: Partial<Record<ResolvedQuantize, TierFileEntry>>;
}

// large: Younicorn/llmlingua-2-xlm-roberta-large-meetingbank-ONNX @
// 126f33c22e57423abcf4eaa24325dc644870954d. onnx/ holds model_q8.onnx
// (+ .onnx_data), model_fp16.onnx (+ .onnx_data), model_fp8.onnx,
// model_int16.onnx (+ .onnx_data), model_yd-q4sf16.onnx. tokenizer.json
// (17 MB) sits at the repo root. The repo config.json declares
// use_external_data_format for model/model_fp16/model_q8, which
// transformers.js honors when fetching the *_data payloads.
export const LARGE_TIER: ModelTierEntry = {
  id: 'large',
  repo: 'Younicorn/llmlingua-2-xlm-roberta-large-meetingbank-ONNX',
  revision: '126f33c22e57423abcf4eaa24325dc644870954d',
  license: 'mit',
  tokenizerKind: 'xlm-roberta',
  files: {
    int8: {
      file: 'onnx/model_q8.onnx',
      sizeBytes: 861_031,
      externalDataFile: 'onnx/model_q8.onnx_data',
      externalDataSizeBytes: 559_909_888,
      transformers: { modelFileName: 'model_q8', dtype: 'fp32' },
    },
    fp16: {
      file: 'onnx/model_fp16.onnx',
      sizeBytes: 663_345,
      externalDataFile: 'onnx/model_fp16.onnx_data',
      externalDataSizeBytes: 1_117_890_560,
      transformers: { dtype: 'fp16' },
    },
  },
};

// base: clarenceorg/llmlingua-2-onnx @
// 487fa3b1f6412ec331c5bed27c4b5ea50d604b55. onnx/ holds the single-file
// model_quantized.onnx (178 MB, no external data); tokenizer.json sits at
// the repo root (and duplicated under onnx/). dtype 'q8' resolves to
// model_quantized.onnx via the v3 suffix map.
export const BASE_TIER: ModelTierEntry = {
  id: 'base',
  repo: 'clarenceorg/llmlingua-2-onnx',
  revision: '487fa3b1f6412ec331c5bed27c4b5ea50d604b55',
  license: 'apache-2.0',
  tokenizerKind: 'bert',
  files: {
    int8: {
      file: 'onnx/model_quantized.onnx',
      sizeBytes: 178_576_623,
      transformers: { dtype: 'q8' },
    },
  },
};

export const MODEL_MANIFEST: Readonly<Record<CompressionTierId, ModelTierEntry>> = {
  large: LARGE_TIER,
  base: BASE_TIER,
};

export class CompressionNotSupportedError extends Error {
  readonly kind = 'not_supported' as const;
  constructor(message: string) {
    super(message);
    this.name = 'CompressionNotSupportedError';
  }
}

export interface ModelSelection {
  tier: ModelTierEntry;
  quantize: ResolvedQuantize;
  file: TierFileEntry;
  ep: ExecutionProvider;
}

/**
 * Selection: the adapter probe chooses the TIER only (adapter present ->
 * large, absent -> base) unless a forced `model` tier bypasses the probe;
 * the execution provider follows the dtype, never
 * the probe. `fp16` is valid only for large on a WebGPU adapter and runs
 * on the reserved `webgpu` EP; every other fp16 combination throws
 * CompressionNotSupportedError (worker maps it to error kind
 * 'not_supported'). `auto` and `int8` resolve to the int8 file of the
 * selected tier and ALWAYS run on `wasm`: the publisher documents q8 as
 * CPU/WASM-only, and on the bundled ORT build the q8 graph under WebGPU
 * produced divergent logits (large canary similarity 0.415 vs golden),
 * so the EP is correctness-gated per dtype with the canary as the
 * runtime-level integrity backstop.
 */
export function resolveModelSelection(
  adapterPresent: boolean,
  quantize: QuantizeRequest,
  model: ModelRequest = 'auto',
): ModelSelection {
  const request = canonicalModel(model);
  // A forced tier bypasses the adapter probe for tier choice only; `auto`
  // keeps the probe (adapter present -> large, absent -> base). The EP still
  // follows the dtype, and fp16 still requires a probed WebGPU adapter.
  const tier =
    request === 'base' || request === 'large'
      ? MODEL_MANIFEST[request]
      : adapterPresent
        ? LARGE_TIER
        : BASE_TIER;
  if (quantize === 'fp16') {
    const file = tier.files.fp16;
    if (!adapterPresent || !file) {
      throw new CompressionNotSupportedError(
        `quantize fp16 requires the large tier on a WebGPU adapter (tier: ${tier.id}, adapter present: ${adapterPresent})`,
      );
    }
    return { tier, quantize: 'fp16', file, ep: 'webgpu' };
  }
  const file = tier.files.int8;
  if (!file) {
    throw new CompressionNotSupportedError(
      `tier ${tier.id} ships no int8 file (adapter present: ${adapterPresent})`,
    );
  }
  return { tier, quantize: 'int8', file, ep: 'wasm' };
}

/** Runtime quantize knobs accepted at the worker boundary (sidecar parity). */
export function canonicalQuantize(raw: unknown): QuantizeRequest {
  return raw === 'int8' || raw === 'fp16' ? raw : 'auto';
}

/** Worker init model knobs accepted at the worker boundary (app config parity). */
export function canonicalModel(raw: unknown): ModelRequest {
  return raw === 'base' || raw === 'large' ? raw : 'auto';
}

// --- Canary integrity check -------------------------------------------------
// After session creation the worker compresses CANARY_TEXT and compares
// against the pinned golden for the loaded tier (token-level similarity
// >= CANARY_MIN_SIMILARITY, the same tolerance as the parity gate), else
// state unavailable{error:"integrity"}. Goldens are the exact sidecar
// outputs recorded in tests/fixtures/compression-parity.json (id
// "canary" per tier, rate 0.5, default force_tokens/drop_consecutive,
// quantize auto) -- the worker invokes the canary with the same text,
// rate CANARY_RATE, resolved-option defaults, and the loaded tier's
// model file, so the comparison is against the same computation the
// fixtures recorded. A mismatch is a hard failure, never a pass.
export const CANARY_TEXT =
  'The old lighthouse keeper climbed the spiral stairs before dawn, ' +
  'carrying a lantern, a thermos, and a letter he had read three times. ' +
  '"You kept the light burning," she said, "and I kept my promise."';

export const CANARY_RATE = 0.5;
export const CANARY_MIN_SIMILARITY = 0.9;

export const CANARY_GOLDENS: Readonly<Record<CompressionTierId, string | null>> = {
  // microsoft/llmlingua-2-xlm-roberta-large-meetingbank (sidecar canary).
  large: "lighthouse keeper climbed stairs lantern thermos letter he read three times kept light burning\" she I kept",
  // microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank (sidecar canary).
  base: "old lighthouse keeper climbed stairs lantern thermos letter he three. \" kept light burning \" she \" I promise \"",
};
