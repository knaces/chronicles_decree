// Background compression worker (browser-side, spec §4A).
//
// The adapter loads @huggingface/transformers lazily; when the runtime or
// model is unavailable the main thread marks compression unavailable and
// every consumer falls back to raw text. Two model families share one code
// path: LLMLingua-2 checkpoints emit keep/drop logits, while the Distil
// base checkpoints emit MaskedLM vocabulary logits scored by token entropy
// (see state/compressor-score.ts). The worker is enabled by default.

import { keepFlags } from "../state/compressor-score";

type InitMessage = { type: "init"; model: string; dtype?: string };
type CompressMessage = {
  type: "compress";
  id: number;
  text: string;
  rate: number;
  chunkSize?: number;
  overlap?: number;
};
type InMessage = InitMessage | CompressMessage;

type OutMessage =
  | { type: "ready" }
  | { type: "progress"; file?: string; progress?: number; loaded?: number; total?: number }
  | { type: "unavailable"; message: string }
  | { type: "result"; id: number; text: string }
  | { type: "error"; id: number; message: string };

// Minimal worker-scope surface (avoids the DOM/webworker lib conflict
// that a `reference lib="webworker"` would introduce in this project).
interface WorkerScope {
  postMessage(msg: OutMessage): void;
  onmessage: ((ev: MessageEvent<InMessage>) => void) | null;
}

const ctx = self as unknown as WorkerScope;

let tokenizer: any = null;
let model: any = null;

function post(msg: OutMessage): void {
  ctx.postMessage(msg);
}

async function init(modelId: string, dtype?: string): Promise<void> {
  try {
    const tf: any = await import("@huggingface/transformers");
    const progress_callback = (data: {
      status?: string;
      file?: string;
      progress?: number;
      loaded?: number;
      total?: number;
    }) => {
      if (data?.status === "progress" && typeof data.progress === "number") {
        post({
          type: "progress",
          file: data.file,
          progress: data.progress,
          loaded: data.loaded,
          total: data.total,
        });
      }
    };
    const modelOptions: Record<string, unknown> = { progress_callback };
    // The controller resolves the configured quantization; the fallback keeps
    // older callers working (int8 for the Xenova/XLM-R exports, fp32 for
    // TinyBERT).
    const quantized = modelId.startsWith("Xenova/") || modelId.includes("xlm-roberta-large");
    modelOptions.dtype = dtype || (quantized ? "q8" : "fp32");
    tokenizer = await tf.AutoTokenizer.from_pretrained(modelId, { progress_callback });
    model = await tf.AutoModelForTokenClassification.from_pretrained(modelId, modelOptions);
    post({ type: "ready" });
  } catch (err) {
    post({ type: "unavailable", message: err instanceof Error ? err.message : String(err) });
  }
}

/** Splits token inputs into a model window (dims [1, n] -> [1, end-start]). */
function sliceInputs(inputs: Record<string, any>, start: number, end: number): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(inputs)) {
    out[key] =
      value && typeof value.slice === "function" && Array.isArray(value.dims) && value.dims.length === 2
        ? value.slice(null, [start, end])
        : value;
  }
  return out;
}

/** Byte-level BPE splits non-ASCII characters across tokens. */
const partialByte = new Map<number, boolean>();

function isPartialByte(id: number): boolean {
  const cached = partialByte.get(id);
  if (cached !== undefined) return cached;
  const partial = tokenizer.decode([id], { skip_special_tokens: true }).includes("\uFFFD");
  partialByte.set(id, partial);
  return partial;
}

/**
 * Keeps every byte token of a non-ASCII character when any part is kept, so
 * decoding cannot produce a replacement character.
 */
function protectByteGroups(flags: boolean[], ids: readonly number[]): void {
  for (let i = 0; i < ids.length; ) {
    if (!isPartialByte(ids[i]!)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < ids.length && isPartialByte(ids[j]!)) j++;
    if (flags.slice(i, j).some(Boolean)) {
      for (let k = i; k < j; k++) flags[k] = true;
    }
    i = j;
  }
}

/**
 * Compresses in token windows. `overlap` is context only: a token kept in an
 * earlier window is never emitted twice. Window ends are trimmed back to a
 * clean character boundary (byte-level BPE can split a UTF-8 character), and
 * the next window starts no later than that boundary so no token is skipped.
 */
async function compress(
  text: string,
  rate: number,
  chunkSize = 256,
  overlap = 20,
): Promise<string> {
  const inputs = await tokenizer(text);
  // Transformers.js may return BigInt64 ids; normalize before indexing logits.
  const ids: number[] = (inputs.input_ids.tolist()[0] as Array<number | bigint>).map(Number);
  const special = new Set<number>((tokenizer.all_special_ids ?? []).map(Number));
  const total = ids.length;
  const chunk = Math.max(1, Math.min(512, Math.floor(chunkSize) || 256));
  const pct = Math.max(0, Math.min(30, overlap));
  const overlapTokens = Math.min(chunk - 1, Math.round((chunk * pct) / 100));
  const step = Math.max(1, chunk - overlapTokens);
  const kept: number[] = [];
  let start = 0;
  let emitFrom = 0;
  while (start < total && emitFrom < total) {
    const rawEnd = Math.min(start + chunk, total);
    const from = Math.max(start, emitFrom);
    let end = rawEnd;
    // Trim a partial multi-byte character at the end of the emission range.
    while (
      end > from + 1 &&
      tokenizer.decode(ids.slice(from, end), { skip_special_tokens: true }).includes("\uFFFD")
    ) {
      end--;
    }
    if (
      end === from + 1 &&
      tokenizer.decode(ids.slice(from, end), { skip_special_tokens: true }).includes("\uFFFD")
    ) {
      // A lone partial byte token: drop it rather than emit a replacement char.
      emitFrom = end;
      start = end;
      continue;
    }
    const output = await model(sliceInputs(inputs, start, rawEnd));
    const windowIds = ids.slice(start, rawEnd);
    const flags = keepFlags(output.logits, windowIds, rate, special);
    protectByteGroups(flags, windowIds);
    for (let i = 0; i < flags.length; i++) {
      const index = start + i;
      if (index >= from && index < end && flags[i]) kept.push(ids[index]!);
    }
    emitFrom = end;
    if (end >= total) break;
    // Keep normal overlap, but never start past the emitted boundary.
    start = Math.min(start + step, end);
  }
  return tokenizer.decode(kept, { skip_special_tokens: true }).replace(/\uFFFD/g, "");
}

ctx.onmessage = (ev: MessageEvent<InMessage>) => {
  void (async () => {
    const msg = ev.data;
    if (msg.type === "init") {
      await init(msg.model, msg.dtype);
      return;
    }
    if (msg.type === "compress") {
      if (!tokenizer || !model) {
        post({ type: "error", id: msg.id, message: "model not ready" });
        return;
      }
      try {
        post({ type: "result", id: msg.id, text: await compress(msg.text, msg.rate, msg.chunkSize, msg.overlap) });
      } catch (err) {
        post({ type: "error", id: msg.id, message: err instanceof Error ? err.message : String(err) });
      }
    }
  })();
};