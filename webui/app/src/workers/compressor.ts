// Background compression worker (clientside LLMLingua-2, spec §4A).
// The adapter loads @huggingface/transformers lazily; when the runtime
// or model is unavailable the main thread marks compression unavailable
// and every consumer falls back to raw text.
//
// CALIBRATION TODO: LLMLingua-2 is a token classifier; the exact label
// polarity/threshold of a converted ONNX checkpoint must be verified
// against a real model download. Keep the feature disabled by default
// until calibrated.

type InitMessage = { type: "init"; model: string };
type CompressMessage = { type: "compress"; id: number; text: string; rate: number };
type InMessage = InitMessage | CompressMessage;

type OutMessage =
  | { type: "ready" }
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

async function init(modelId: string): Promise<void> {
  try {
    const tf: any = await import("@huggingface/transformers");
    tokenizer = await tf.AutoTokenizer.from_pretrained(modelId);
    model = await tf.AutoModelForTokenClassification.from_pretrained(modelId);
    post({ type: "ready" });
  } catch (err) {
    post({ type: "unavailable", message: err instanceof Error ? err.message : String(err) });
  }
}

/** Splits text on paragraph boundaries into model-sized chunks. */
function splitChunks(text: string, maxChars = 1500): string[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";
  for (const para of paragraphs) {
    if (current && current.length + para.length + 2 > maxChars) {
      chunks.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${para}` : para;
    while (current.length > maxChars) {
      chunks.push(current.slice(0, maxChars));
      current = current.slice(maxChars);
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [text];
}

function softmaxKeep(logitDrop: number, logitKeep: number): number {
  const max = Math.max(logitDrop, logitKeep);
  const eDrop = Math.exp(logitDrop - max);
  const eKeep = Math.exp(logitKeep - max);
  return eKeep / (eDrop + eKeep);
}

/** Compresses one chunk, keeping the top `rate` fraction of tokens. */
async function compressChunk(text: string, rate: number): Promise<string> {
  const inputs = await tokenizer(text);
  const output = await model(inputs);
  const logits: number[][][] = output.logits.tolist();
  const ids: number[] = inputs.input_ids.tolist()[0];
  const probs: number[] = [];
  for (let i = 0; i < ids.length; i++) {
    probs.push(softmaxKeep(logits[0][i][0], logits[0][i][1]));
  }
  const sorted = [...probs].sort((a, b) => b - a);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.floor(rate * sorted.length) - 1));
  const threshold = sorted[index] ?? 0;
  const kept = ids.filter((_, i) => probs[i] >= threshold);
  return tokenizer.decode(kept, { skip_special_tokens: true });
}

async function compress(text: string, rate: number): Promise<string> {
  const parts: string[] = [];
  for (const chunk of splitChunks(text)) {
    parts.push(await compressChunk(chunk, rate));
  }
  return parts.join("\n");
}

ctx.onmessage = (ev: MessageEvent<InMessage>) => {
  void (async () => {
    const msg = ev.data;
    if (msg.type === "init") {
      await init(msg.model);
      return;
    }
    if (msg.type === "compress") {
      if (!tokenizer || !model) {
        post({ type: "error", id: msg.id, message: "model not ready" });
        return;
      }
      try {
        post({ type: "result", id: msg.id, text: await compress(msg.text, msg.rate) });
      } catch (err) {
        post({ type: "error", id: msg.id, message: err instanceof Error ? err.message : String(err) });
      }
    }
  })();
};