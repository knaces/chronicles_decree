// Compression controller: leader election (Web Locks), backlog scan,
// worker lifecycle, and per-turn PUTs. Pure helpers are exported for
// tests; the controller takes injected dependencies.
import type { ChatTurn } from "../api/types";

// Server-side compression settings (stored under compressor.server and
// consumed by the Go background worker). The browser worker ignores them.
export interface CompressorServerConfig {
  enabled: boolean;
  provider: "auto" | "heuristic" | "llmlingua2";
  endpoint: string;
  model: string;
  quantize: ServerCompressorQuantize;
  timeoutSecs: number;
  maxPerScan: number;
  forceTokens: string[];
  dropConsecutive: boolean;
}

/** PyTorch-side quantization (the sidecar's model, not the ONNX worker). */
export type ServerCompressorQuantize = "auto" | "int8" | "fp16";

export const SERVER_COMPRESSOR_QUANTIZE_OPTIONS: ReadonlyArray<{
  value: ServerCompressorQuantize;
  label: string;
}> = [
  { value: "auto", label: "auto (torch default)" },
  { value: "int8", label: "int8 (CPU dynamic quantization)" },
  { value: "fp16", label: "fp16 (half precision; CUDA recommended)" },
];

export interface CompressorConfig {
  enabled: boolean;
  /** Fraction of tokens kept (0..1). */
  rate: number;
  /** Newest N turns stay raw (behind the verbatim/volatile tail). */
  keepTurns: number;
  /** Skip turns shorter than this many characters. */
  minChars: number;
  /** Model tokens per inference window (128, 256, or 512). */
  chunkSize: CompressorChunkSize;
  /** Percentage of each window reused as context (0..30). */
  chunkOverlap: number;
  /** Token-classification model id (adapter-configurable). */
  model: string;
  /** ONNX weight precision; auto picks the model's recommended export. */
  quantize: CompressorQuantize;
  /** Server-side worker settings. */
  server: CompressorServerConfig;
}

export type CompressorChunkSize = 128 | 256 | 512;

export const COMPRESSOR_CHUNK_SIZES: readonly CompressorChunkSize[] = [128, 256, 512];
export const DEFAULT_COMPRESSOR_CHUNK_SIZE: CompressorChunkSize = 256;
export const DEFAULT_COMPRESSOR_CHUNK_OVERLAP = 20;

/** Transformers.js ONNX dtypes offered by the browser worker. */
export type CompressorQuantize = "auto" | "q8" | "q4" | "q4f16" | "fp16" | "fp32";

export interface CompressorQuantizeOption {
  value: CompressorQuantize;
  label: string;
}

/** Global list; each model advertises the exports its repo actually ships. */
export const COMPRESSOR_QUANTIZE_OPTIONS: readonly CompressorQuantizeOption[] = [
  { value: "auto", label: "auto (model default)" },
  { value: "q8", label: "q8 / int8 — smallest download" },
  { value: "q4", label: "q4 — 4-bit weights, smallest" },
  { value: "q4f16", label: "q4f16 — 4-bit weights + fp16 activations" },
  { value: "fp16", label: "fp16 — half precision" },
  { value: "fp32", label: "fp32 — full precision" },
];

/** Browser models (transformers.js ONNX checkpoints). */
export const COMPRESSOR_MODELS = [
  {
    value: "Xenova/distilroberta-base",
    label: "DistilRoBERTa base (entropy) — default / middle",
    quantize: ["auto", "q8", "fp16", "fp32"] as CompressorQuantize[],
  },
  {
    value: "Xenova/distilbert-base-uncased",
    label: "DistilBERT base (entropy) — faster middle",
    quantize: ["auto", "q8", "q4", "q4f16", "fp16", "fp32"] as CompressorQuantize[],
  },
  {
    value: "atjsh/llmlingua-2-js-tinybert-meetingbank",
    label: "TinyBERT (LLMLingua-2) — smallest",
    quantize: ["auto", "fp32"] as CompressorQuantize[],
  },
  {
    value: "atjsh/llmlingua-2-js-xlm-roberta-large-meetingbank",
    label: "XLM-R Large (LLMLingua-2) — largest",
    quantize: ["auto", "q8", "q4", "q4f16", "fp16", "fp32"] as CompressorQuantize[],
  },
];

/**
 * Model load ladder (D-057): the configured checkpoint first, then
 * progressively smaller/quantized exports. The ladder is session-only - the
 * saved config always keeps the user's explicit choice, so the next save or
 * reload tries that model again.
 */
export const COMPRESSOR_FALLBACK_LADDER: readonly CompressorModelStep[] = [
  { model: "Xenova/distilroberta-base", dtype: "q8" },
  { model: "Xenova/distilbert-base-uncased", dtype: "q8" },
  { model: "atjsh/llmlingua-2-js-tinybert-meetingbank", dtype: "fp32" },
];

/** One model-load attempt: transformers.js repo id plus ONNX dtype. */
export interface CompressorModelStep {
  model: string;
  dtype: string;
}

/** The active fallback: what was requested vs what actually loaded. */
export interface CompressorFallback {
  requested: string;
  model: string;
  /** Why the configured checkpoint failed (first attempt only). */
  reason: string;
}

/** Load order: the configured model/dtype, then each distinct ladder step. */
export function compressorLoadingLadder(
  model: string,
  quantize: CompressorQuantize,
): CompressorModelStep[] {
  const steps: CompressorModelStep[] = [
    { model, dtype: resolveCompressorDtype(model, quantize) },
  ];
  const seen = new Set(steps.map((step) => `${step.model}|${step.dtype}`));
  for (const step of COMPRESSOR_FALLBACK_LADDER) {
    const key = `${step.model}|${step.dtype}`;
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push({ ...step });
  }
  return steps;
}

/** Friendly label for a checkpoint id (falls back to the id itself). */
export function compressorModelLabel(model: string): string {
  return COMPRESSOR_MODELS.find((entry) => entry.value === model)?.label ?? model;
}

/** Short repo name for compact readouts (DistilBERT, tinybert-…). */
export function shortCompressorModel(model: string): string {
  return model.split("/").pop() || model;
}

/** Server sidecar models (Python transformers checkpoints). */
export const COMPRESSOR_SERVER_MODELS = [
  {
    value: "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
    label: "mBERT Base — default",
  },
  {
    value: "microsoft/llmlingua-2-xlm-roberta-large-meetingbank",
    label: "XLM-R Large — best effect",
  },
];

export const DEFAULT_COMPRESSOR_MODEL = "Xenova/distilroberta-base";
export const DEFAULT_COMPRESSOR_QUANTIZE: CompressorQuantize = "auto";
export const DEFAULT_SERVER_COMPRESSOR_MODEL =
  "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank";
export const DEFAULT_FORCE_TOKENS = ["\n", '"', "*", "!", "?", "I", "you", "he", "she", "they"];

export const defaultCompressorConfig: CompressorConfig = {
  // Browser compression is on by default now that the server has a worker.
  enabled: true,
  rate: 0.65,
  keepTurns: 8,
  minChars: 80,
  chunkSize: DEFAULT_COMPRESSOR_CHUNK_SIZE,
  chunkOverlap: DEFAULT_COMPRESSOR_CHUNK_OVERLAP,
  model: DEFAULT_COMPRESSOR_MODEL,
  quantize: DEFAULT_COMPRESSOR_QUANTIZE,
  server: {
    enabled: true,
    provider: "auto",
    endpoint: "",
    model: DEFAULT_SERVER_COMPRESSOR_MODEL,
    quantize: "auto",
    timeoutSecs: 60,
    maxPerScan: 4,
    forceTokens: [...DEFAULT_FORCE_TOKENS],
    dropConsecutive: true,
  },
};

const QUANTIZE_VALUES: ReadonlySet<string> = new Set(
  COMPRESSOR_QUANTIZE_OPTIONS.map((option) => option.value),
);

export function isCompressorQuantize(value: unknown): value is CompressorQuantize {
  return typeof value === "string" && QUANTIZE_VALUES.has(value);
}

export function isCompressorChunkSize(value: unknown): value is CompressorChunkSize {
  return value === 128 || value === 256 || value === 512;
}

export function isServerCompressorQuantize(value: unknown): value is ServerCompressorQuantize {
  return value === "auto" || value === "int8" || value === "fp16";
}

/** Force-token editor encoding: one token per line, \\n/\\r/\\t/\\\\ escaped. */
export function formatForceTokens(tokens: readonly string[]): string {
  return tokens
    .map((token) =>
      token
        .replace(/\\/g, "\\\\")
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\t/g, "\\t"),
    )
    .join("\n");
}

/** Parses the one-per-line force-token editor back into literal tokens. */
export function parseForceTokens(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line !== "")
    .map((line) =>
      line.replace(/\\(n|r|t|\\)/g, (_match, code: string) => {
        if (code === "n") return "\n";
        if (code === "r") return "\r";
        if (code === "t") return "\t";
        return "\\";
      }),
    );
}

/** Quantizations a checkpoint actually ships; unknown/custom models show all. */
export function quantizeOptionsFor(model: string): readonly CompressorQuantizeOption[] {
  const known = COMPRESSOR_MODELS.find((entry) => entry.value === model);
  if (!known) return COMPRESSOR_QUANTIZE_OPTIONS;
  const allowed = new Set(known.quantize);
  return COMPRESSOR_QUANTIZE_OPTIONS.filter((option) => allowed.has(option.value));
}

/**
 * Resolves the ONNX dtype passed to transformers.js. `auto` keeps the
 * historical choice: int8 for the Xenova exports and XLM-R, fp32 for
 * TinyBERT (its repo only ships the full graph).
 */
export function resolveCompressorDtype(
  model: string,
  quantize: CompressorQuantize,
): string {
  if (quantize !== "auto") return quantize;
  const id = model.toLowerCase();
  if (id.startsWith("xenova/") || id.includes("xlm-roberta-large")) return "q8";
  return "fp32";
}

export type CompressorStatus =
  | "off"
  | "loading"
  | "ready"
  | "working"
  | "unavailable"
  | "error";

/** Normalizes a user-config blob into a compressor config, over a base. */
export function normalizeCompressorConfig(
  raw: unknown,
  base: CompressorConfig = defaultCompressorConfig,
): CompressorConfig {
  const cfg: CompressorConfig = {
    ...base,
    server: { ...base.server, forceTokens: [...base.server.forceTokens] },
  };
  if (!raw || typeof raw !== "object") return cfg;
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled === "boolean") cfg.enabled = r.enabled;
  if (typeof r.rate === "number" && r.rate > 0 && r.rate <= 1) cfg.rate = r.rate;
  if (typeof r.keepTurns === "number" && r.keepTurns >= 0) cfg.keepTurns = Math.floor(r.keepTurns);
  if (typeof r.minChars === "number" && r.minChars >= 0) cfg.minChars = Math.floor(r.minChars);
  if (isCompressorChunkSize(r.chunkSize)) cfg.chunkSize = r.chunkSize;
  if (typeof r.chunkOverlap === "number" && r.chunkOverlap >= 0 && r.chunkOverlap <= 30) {
    cfg.chunkOverlap = Math.round(r.chunkOverlap);
  }
  if (typeof r.model === "string" && r.model.trim() !== "") {
    cfg.model = r.model.trim();
  }
  if (isCompressorQuantize(r.quantize)) cfg.quantize = r.quantize;
  if (baseServer(r.server)) {
    const s = r.server as Record<string, unknown>;
    if (typeof s.enabled === "boolean") cfg.server.enabled = s.enabled;
    if (s.provider === "auto" || s.provider === "heuristic" || s.provider === "llmlingua2") {
      cfg.server.provider = s.provider;
    }
    if (typeof s.endpoint === "string") cfg.server.endpoint = s.endpoint.trim();
    if (typeof s.model === "string" && s.model.trim() !== "") {
      cfg.server.model = s.model.trim();
    }
    if (isServerCompressorQuantize(s.quantize)) cfg.server.quantize = s.quantize;
    if (typeof s.timeoutSecs === "number" && s.timeoutSecs >= 5) {
      cfg.server.timeoutSecs = Math.floor(s.timeoutSecs);
    }
    if (typeof s.maxPerScan === "number" && s.maxPerScan > 0) {
      cfg.server.maxPerScan = Math.floor(s.maxPerScan);
    }
    if (Array.isArray(s.forceTokens) && s.forceTokens.every((t) => typeof t === "string")) {
      cfg.server.forceTokens = [...(s.forceTokens as string[])];
    }
    if (typeof s.dropConsecutive === "boolean") cfg.server.dropConsecutive = s.dropConsecutive;
  }
  return cfg;
}

/**
 * Maps the shipped defaults.json `app.compression` block (snake_case) into a
 * browser config. Profiles then override it through normalizeCompressorConfig.
 */
export function compressorConfigFromDefaults(raw: unknown): CompressorConfig {
  const cfg: CompressorConfig = {
    ...defaultCompressorConfig,
    server: { ...defaultCompressorConfig.server, forceTokens: [...DEFAULT_FORCE_TOKENS] },
  };
  if (!raw || typeof raw !== "object") return cfg;
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled === "boolean") cfg.enabled = r.enabled;
  if (typeof r.rate === "number" && r.rate > 0 && r.rate <= 1) cfg.rate = r.rate;
  if (typeof r.keep_turns === "number" && r.keep_turns >= 0) cfg.keepTurns = Math.floor(r.keep_turns);
  if (typeof r.min_chars === "number" && r.min_chars >= 0) cfg.minChars = Math.floor(r.min_chars);
  if (isCompressorChunkSize(r.chunk_size)) cfg.chunkSize = r.chunk_size;
  if (typeof r.chunk_overlap === "number" && r.chunk_overlap >= 0 && r.chunk_overlap <= 30) {
    cfg.chunkOverlap = Math.round(r.chunk_overlap);
  }
  if (typeof r.model === "string" && r.model.trim() !== "") cfg.model = r.model.trim();
  if (isCompressorQuantize(r.quantize)) cfg.quantize = r.quantize;
  if (baseServer(r.server)) {
    const s = r.server as Record<string, unknown>;
    if (typeof s.enabled === "boolean") cfg.server.enabled = s.enabled;
    if (s.provider === "auto" || s.provider === "heuristic" || s.provider === "llmlingua2") {
      cfg.server.provider = s.provider;
    }
    if (typeof s.endpoint === "string") cfg.server.endpoint = s.endpoint.trim();
    if (typeof s.model === "string" && s.model.trim() !== "") cfg.server.model = s.model.trim();
    if (isServerCompressorQuantize(s.quantize)) cfg.server.quantize = s.quantize;
    if (typeof s.timeout_secs === "number" && s.timeout_secs >= 5) {
      cfg.server.timeoutSecs = Math.floor(s.timeout_secs);
    }
    if (typeof s.max_per_scan === "number" && s.max_per_scan > 0) {
      cfg.server.maxPerScan = Math.floor(s.max_per_scan);
    }
    if (Array.isArray(s.force_tokens) && s.force_tokens.every((t) => typeof t === "string")) {
      cfg.server.forceTokens = [...(s.force_tokens as string[])];
    }
    if (typeof s.drop_consecutive === "boolean") cfg.server.dropConsecutive = s.drop_consecutive;
  }
  return cfg;
}

function baseServer(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === "object";
}

/**
 * Effective compressor config for a chat: the profile config overlaid with
 * the chat's sparse override (snake_case wire keys). Absent keys inherit.
 */
export function effectiveCompressorConfig(
  base: CompressorConfig,
  override: unknown,
): CompressorConfig {
  const cfg = { ...base, server: { ...base.server } };
  if (!override || typeof override !== "object") return cfg;
  const o = override as Record<string, unknown>;
  if (typeof o.enabled === "boolean") cfg.enabled = o.enabled;
  if (typeof o.rate === "number" && o.rate > 0 && o.rate <= 1) cfg.rate = o.rate;
  if (typeof o.keep_turns === "number" && o.keep_turns >= 0) cfg.keepTurns = Math.floor(o.keep_turns);
  if (typeof o.min_chars === "number" && o.min_chars >= 0) cfg.minChars = Math.floor(o.min_chars);
  if (isCompressorChunkSize(o.chunk_size)) cfg.chunkSize = o.chunk_size;
  if (typeof o.chunk_overlap === "number" && o.chunk_overlap >= 0 && o.chunk_overlap <= 30) {
    cfg.chunkOverlap = Math.round(o.chunk_overlap);
  }
  if (typeof o.model === "string" && o.model.trim() !== "") cfg.model = o.model.trim();
  if (isCompressorQuantize(o.quantize)) cfg.quantize = o.quantize;
  return cfg;
}

/**
 * Turns eligible for compression: older than the newest keepTurns,
 * not already compressed, long enough, oldest first (so history
 * compresses before it is needed).
 */
export function selectCompressible(turns: ChatTurn[], cfg: CompressorConfig): ChatTurn[] {
  const cutoff = turns.length - cfg.keepTurns;
  return turns
    .filter((t, i) => i < cutoff && !t.compressed && t.text.length >= cfg.minChars)
    .sort((a, b) => a.id - b.id);
}

/** Minimal Worker surface used by the controller (fake-able in tests). */
export interface WorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent) => void) | null;
  /** Module-load/runtime failures that never reach onmessage. */
  onerror?: ((ev: ErrorEvent) => void) | null;
}

export interface CompressorDeps {
  /** Creates the background worker (null = runtime unavailable). */
  createWorker: () => WorkerLike | null;
  /** Runs `run` while holding the cross-window lock for this chat. */
  requestLock: (name: string, run: () => Promise<void>) => Promise<void>;
  fetchTurns: (chatId: number) => Promise<ChatTurn[]>;
  putCompressed: (chatId: number, turnId: number, text: string) => Promise<void>;
  onStatus: (status: CompressorStatus, backlog: number) => void;
  /** Detailed failure reason for the settings/status UI (optional). */
  onError?: (message: string) => void;
  /** Active model fallback, or null when the configured model loaded. */
  onFallback?: (fallback: CompressorFallback | null) => void;
  /** Model-download progress (0..1) and current file (optional). */
  onProgress?: (progress: number, file?: string) => void;
}

export const POLL_MS = 10_000;
/** Bound a stalled model download; long enough for a slow first fetch. */
export const WORKER_INIT_TIMEOUT_MS = 5 * 60_000;

/** The controller: one leader tab per chat, one turn at a time. */
export class CompressorController {
  private cfg = defaultCompressorConfig;
  private chatId: number | null = null;
  private stop = false;
  private worker: WorkerLike | null = null;
  private workerInit: Promise<void> | null = null;
  private workerKey = "";
  private pending = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private wake: (() => void) | null = null;
  /** True only while the loop is actually alive (not merely selected). */
  private running = false;
  /** Session-only model fallback (D-057); null when the configured model loaded. */
  private fallback: CompressorFallback | null = null;

  constructor(private readonly deps: CompressorDeps) {}

  /** The model this session actually uses when it differs from the config. */
  get fallbackInfo(): CompressorFallback | null {
    return this.fallback;
  }

  setConfig(cfg: CompressorConfig): void {
    this.cfg = cfg;
  }

  /** Stops any running loop (chat switch, disable, unmount, hidden tab). */
  stopLoop(): void {
    this.halt();
    this.chatId = null;
    this.deps.onStatus("off", 0);
  }

  /**
   * Starts (or resumes) the loop for a chat. Leading is decided by
   * requestLock: only one window holds `compress-chat-<id>`.
   */
  start(chatId: number): void {
    if (!this.cfg.enabled) {
      this.stopLoop();
      return;
    }
    if (this.chatId === chatId && this.running) {
      this.poke(); // already leading here: run a pass now
      return;
    }
    this.halt();
    this.stop = false;
    this.chatId = chatId;
    void this.deps
      .requestLock(`compress-chat-${chatId}`, () => this.loop(chatId))
      .catch((err: unknown) => {
        this.deps.onError?.(err instanceof Error ? err.message : String(err));
        if (this.chatId === chatId) this.deps.onStatus("error", 0);
      });
  }

  /** Wakes the loop so a new turn is picked up without waiting for the poll. */
  poke(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  /** One backlog pass; returns how many turns were compressed. */
  async tick(chatId: number): Promise<number> {
    await this.ensureWorker();
    const turns = await this.deps.fetchTurns(chatId);
    const batch = selectCompressible(turns, this.cfg);
    if (batch.length === 0) {
      this.deps.onStatus("ready", 0);
      return 0;
    }
    let done = 0;
    for (const turn of batch) {
      if (this.stop) break;
      this.deps.onStatus("working", batch.length - done);
      const text = await this.compress(turn.text);
      if (text && text !== turn.text) {
        await this.deps.putCompressed(chatId, turn.id, text);
      }
      done++;
    }
    this.deps.onStatus("ready", Math.max(0, batch.length - done));
    return done;
  }

  /** Releases the worker (test/teardown helper). */
  dispose(): void {
    this.halt();
    this.chatId = null;
    this.disposeWorker();
  }

  private halt(): void {
    this.stop = true;
    this.running = false;
    this.poke();
  }

  private async loop(chatId: number): Promise<void> {
    this.running = true;
    this.deps.onStatus("loading", 0);
    this.deps.onProgress?.(0, "");
    try {
      await this.ensureWorker();
    } catch (err) {
      this.running = false;
      this.deps.onError?.(err instanceof Error ? err.message : String(err));
      if (this.chatId === chatId) this.deps.onStatus("unavailable", 0);
      return;
    }
    if (this.stop || this.chatId !== chatId) {
      this.running = false;
      return;
    }
    this.deps.onStatus("ready", 0);

    try {
      while (!this.stop && this.chatId === chatId) {
        try {
          await this.tick(chatId);
        } catch (err) {
          if (this.stop || this.chatId !== chatId) return;
          this.deps.onError?.(err instanceof Error ? err.message : String(err));
          this.deps.onStatus("error", 0);
          return;
        }
        if (this.stop || this.chatId !== chatId) return;
        await this.wait(POLL_MS);
      }
    } finally {
      this.running = false;
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private ensureWorker(): Promise<void> {
    const key = `${this.cfg.model}|${this.cfg.quantize}`;
    if (this.workerInit && this.workerKey === key) return this.workerInit;
    this.disposeWorker();
    this.workerKey = key;
    const init = this.loadLadder(key);
    this.workerInit = init;
    // Reset after a failed load so re-enabling can retry (the model
    // download may fail offline).
    init.catch(() => {
      if (this.workerInit === init) {
        this.workerInit = null;
        this.disposeWorker();
      }
    });
    return init;
  }

  /**
   * Walks the load ladder (D-057) until one checkpoint answers `ready`.
   * A fallback only changes what this session uses: the config keeps the
   * configured model, so saving or pressing "retry model load" starts again
   * from it.
   */
  private async loadLadder(key: string): Promise<void> {
    const steps = compressorLoadingLadder(this.cfg.model, this.cfg.quantize);
    let firstError = "";
    for (const step of steps) {
      const worker = this.deps.createWorker();
      if (!worker) throw new Error("worker unavailable");
      this.worker = worker;
      try {
        await this.initWorker(worker, step);
        this.setFallback(
          step.model === this.cfg.model
            ? null
            : { requested: this.cfg.model, model: step.model, reason: firstError },
        );
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!firstError) firstError = message;
        this.teardownWorker(worker);
        // A config change replaced the ladder; the new one owns the worker.
        if (this.workerKey !== key) throw err;
      }
    }
    throw new Error(firstError || "model load failed");
  }

  /** Loads one checkpoint on one worker; resolves on `ready`. */
  private initWorker(worker: WorkerLike, step: CompressorModelStep): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("model load timed out"));
      }, WORKER_INIT_TIMEOUT_MS);
      worker.onerror = (ev: ErrorEvent) => {
        const message = ev.message || "worker failed to load";
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(message));
          return;
        }
        for (const pending of this.pending.values()) pending.reject(new Error(message));
        this.pending.clear();
        this.deps.onError?.(message);
      };
      worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data as {
          type: string;
          id?: number;
          text?: string;
          message?: string;
          file?: string;
          progress?: number;
        };
        if (msg.type === "ready") {
          clearTimeout(timeout);
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }
        if (msg.type === "progress") {
          const file = typeof msg.file === "string" ? msg.file : undefined;
          if (typeof msg.progress === "number") {
            // transformers.js reports 0..100; normalize to 0..1.
            const progress = msg.progress > 1 ? msg.progress / 100 : msg.progress;
            this.deps.onProgress?.(progress, file);
          }
          return;
        }
        if (msg.type === "unavailable") {
          clearTimeout(timeout);
          if (!settled) {
            settled = true;
            reject(new Error(msg.message ?? "unavailable"));
          }
          return;
        }
        if (msg.type === "result" && typeof msg.id === "number") {
          this.pending.get(msg.id)?.resolve(msg.text ?? "");
          this.pending.delete(msg.id);
          return;
        }
        if (msg.type === "error" && typeof msg.id === "number") {
          this.pending.get(msg.id)?.reject(new Error(msg.message ?? "compress failed"));
          this.pending.delete(msg.id);
        }
      };
      worker.postMessage({ type: "init", model: step.model, dtype: step.dtype });
    });
  }

  /** Records the active fallback and reports changes to the UI. */
  private setFallback(next: CompressorFallback | null): void {
    const before = this.fallback;
    if (before === next) return;
    if (
      before &&
      next &&
      before.model === next.model &&
      before.requested === next.requested &&
      before.reason === next.reason
    ) {
      return;
    }
    this.fallback = next;
    this.deps.onFallback?.(next);
  }

  /** Terminates one worker without touching the configured worker key. */
  private teardownWorker(worker: WorkerLike | null = this.worker): void {
    for (const p of this.pending.values()) p.reject(new Error("worker disposed"));
    this.pending.clear();
    worker?.terminate();
    if (this.worker === worker) this.worker = null;
  }

  private disposeWorker(): void {
    this.workerInit = null;
    this.workerKey = "";
    this.teardownWorker();
  }

  private compress(text: string): Promise<string> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error("worker unavailable"));
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({
        type: "compress",
        id,
        text,
        rate: this.cfg.rate,
        chunkSize: this.cfg.chunkSize,
        overlap: this.cfg.chunkOverlap,
      });
    });
  }
}
