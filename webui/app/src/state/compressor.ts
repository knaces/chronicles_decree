// Compression controller: leader election (Web Locks), backlog scan,
// worker lifecycle, and per-turn PUTs. Pure helpers are exported for
// tests; the controller takes injected dependencies.
import type { ChatTurn } from "../api/types";

export interface CompressorConfig {
  enabled: boolean;
  /** Fraction of tokens kept (0..1). */
  rate: number;
  /** Newest N turns stay raw (behind the verbatim/volatile tail). */
  keepTurns: number;
  /** Skip turns shorter than this many characters. */
  minChars: number;
  /** Token-classification model id (adapter-configurable). */
  model: string;
}

export const defaultCompressorConfig: CompressorConfig = {
  enabled: false,
  rate: 0.65,
  keepTurns: 8,
  minChars: 80,
  model: "Xenova/llmlingua-2-xlm-roberta-large-meetingbank",
};

export type CompressorStatus =
  | "off"
  | "loading"
  | "ready"
  | "working"
  | "unavailable"
  | "error";

/** Normalizes a user-config blob into a compressor config. */
export function normalizeCompressorConfig(raw: unknown): CompressorConfig {
  const cfg = { ...defaultCompressorConfig };
  if (!raw || typeof raw !== "object") return cfg;
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled === "boolean") cfg.enabled = r.enabled;
  if (typeof r.rate === "number" && r.rate > 0 && r.rate <= 1) cfg.rate = r.rate;
  if (typeof r.keepTurns === "number" && r.keepTurns >= 0) cfg.keepTurns = Math.floor(r.keepTurns);
  if (typeof r.minChars === "number" && r.minChars >= 0) cfg.minChars = Math.floor(r.minChars);
  if (typeof r.model === "string" && r.model.trim() !== "") cfg.model = r.model.trim();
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
}

export interface CompressorDeps {
  /** Creates the background worker (null = runtime unavailable). */
  createWorker: () => WorkerLike | null;
  /** Runs `run` while holding the cross-window lock for this chat. */
  requestLock: (name: string, run: () => Promise<void>) => Promise<void>;
  fetchTurns: (chatId: number) => Promise<ChatTurn[]>;
  putCompressed: (chatId: number, turnId: number, text: string) => Promise<void>;
  onStatus: (status: CompressorStatus, backlog: number) => void;
}

export const POLL_MS = 10_000;

/** The controller: one leader tab per chat, one turn at a time. */
export class CompressorController {
  private cfg = defaultCompressorConfig;
  private chatId: number | null = null;
  private stop = false;
  private worker: WorkerLike | null = null;
  private workerInit: Promise<void> | null = null;
  private workerModel = "";
  private pending = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private wake: (() => void) | null = null;

  constructor(private readonly deps: CompressorDeps) {}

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
    if (this.chatId === chatId && !this.stop) {
      this.poke(); // already leading here: run a pass now
      return;
    }
    this.halt();
    this.stop = false;
    this.chatId = chatId;
    void this.deps
      .requestLock(`compress-chat-${chatId}`, () => this.loop(chatId))
      .catch(() => {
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
    this.poke();
  }

  private async loop(chatId: number): Promise<void> {
    this.deps.onStatus("loading", 0);
    try {
      await this.ensureWorker();
    } catch {
      if (this.chatId === chatId) this.deps.onStatus("unavailable", 0);
      return;
    }
    if (this.stop || this.chatId !== chatId) return;
    this.deps.onStatus("ready", 0);

    while (!this.stop && this.chatId === chatId) {
      try {
        await this.tick(chatId);
      } catch {
        if (this.stop || this.chatId !== chatId) return;
        this.deps.onStatus("error", 0);
        return;
      }
      if (this.stop || this.chatId !== chatId) return;
      await this.wait(POLL_MS);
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
    if (this.workerInit && this.workerModel === this.cfg.model) return this.workerInit;
    this.disposeWorker();
    const worker = this.deps.createWorker();
    if (!worker) return Promise.reject(new Error("worker unavailable"));
    this.worker = worker;
    this.workerModel = this.cfg.model;

    const init = new Promise<void>((resolve, reject) => {
      let settled = false;
      worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data as {
          type: string;
          id?: number;
          text?: string;
          message?: string;
        };
        if (msg.type === "ready") {
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }
        if (msg.type === "unavailable") {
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
      worker.postMessage({ type: "init", model: this.cfg.model });
    });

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

  private disposeWorker(): void {
    this.workerInit = null;
    this.workerModel = "";
    for (const p of this.pending.values()) p.reject(new Error("worker disposed"));
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private compress(text: string): Promise<string> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error("worker unavailable"));
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ type: "compress", id, text, rate: this.cfg.rate });
    });
  }
}
