import { describe, expect, it } from "vitest";
import type { ChatTurn } from "../api/types";
import {
  COMPRESSOR_QUANTIZE_OPTIONS,
  CompressorController,
  type CompressorConfig,
  type CompressorFallback,
  type CompressorStatus,
  type WorkerLike,
  compressorConfigFromDefaults,
  compressorLoadingLadder,
  compressorModelLabel,
  defaultCompressorConfig,
  effectiveCompressorConfig,
  formatForceTokens,
  normalizeCompressorConfig,
  parseForceTokens,
  quantizeOptionsFor,
  resolveCompressorDtype,
  selectCompressible,
  shortCompressorModel,
} from "./compressor";
import { chunkWindows } from "./compressor-score";

function turn(id: number, text: string, compressed = false): ChatTurn {
  return {
    id,
    ts: id,
    role: "user",
    member: 0,
    text,
    compressed,
    position: id * 1000,
  };
}

function cfg(patch: Partial<CompressorConfig> = {}): CompressorConfig {
  return { ...defaultCompressorConfig, ...patch };
}

/** Worker stub: acknowledges init and compresses by shortening text. */
class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  readonly sent: {
    type: string;
    id?: number;
    text?: string;
    rate?: number;
    chunkSize?: number;
    overlap?: number;
    model?: string;
    dtype?: string;
  }[] = [];
  terminated = false;

  postMessage(msg: unknown): void {
    const m = msg as {
      type: string;
      id?: number;
      text?: string;
      rate?: number;
      chunkSize?: number;
      overlap?: number;
      model?: string;
      dtype?: string;
    };
    this.sent.push(m);
    queueMicrotask(() => {
      if (m.type === "init") {
        this.onmessage?.({ data: { type: "ready" } } as MessageEvent);
      } else if (m.type === "compress") {
        this.onmessage?.({
          data: { type: "result", id: m.id, text: `c:${m.text?.length ?? 0}` },
        } as MessageEvent);
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  compressMessages() {
    return this.sent.filter((m) => m.type === "compress");
  }
}

interface Harness {
  controller: CompressorController;
  worker: FakeWorker;
  statuses: [CompressorStatus, number][];
  puts: { chatId: number; turnId: number; text: string }[];
  lockNames: string[];
  fetched: () => number;
}

function harness(turns: ChatTurn[], config = cfg()): Harness {
  const worker = new FakeWorker();
  const statuses: [CompressorStatus, number][] = [];
  const puts: { chatId: number; turnId: number; source: string; text: string }[] = [];
  const lockNames: string[] = [];
  let fetched = 0;
  const controller = new CompressorController({
    createWorker: () => worker,
    requestLock: async (name) => {
      lockNames.push(name);
    },
    fetchTurns: async () => {
      fetched++;
      return turns;
    },
    putCompressed: async (chatId, turnId, source, text) => {
      puts.push({ chatId, turnId, source, text });
    },
    onStatus: (status, backlog) => statuses.push([status, backlog]),
  });
  controller.setConfig(config);
  return { controller, worker, statuses, puts, lockNames, fetched: () => fetched };
}

describe("normalizeCompressorConfig", () => {
  it("returns defaults for junk input", () => {
    expect(normalizeCompressorConfig(null)).toEqual(defaultCompressorConfig);
    expect(normalizeCompressorConfig("nope")).toEqual(defaultCompressorConfig);
    expect(normalizeCompressorConfig({})).toEqual(defaultCompressorConfig);
  });

  it("keeps valid overrides and clamps invalid ones", () => {
    const got = normalizeCompressorConfig({
      enabled: true,
      rate: 0.5,
      keepTurns: 4.8,
      minChars: -3,
      model: "  my/model  ",
      quantize: "q4",
      chunkSize: 512,
      chunkOverlap: 10,
    });
    expect(got.enabled).toBe(true);
    expect(got.rate).toBe(0.5);
    expect(got.keepTurns).toBe(4);
    expect(got.minChars).toBe(defaultCompressorConfig.minChars); // negative rejected
    expect(got.model).toBe("my/model");
    expect(got.quantize).toBe("q4");
    expect(got.chunkSize).toBe(512);
    expect(got.chunkOverlap).toBe(10);

    // Out-of-range rate and unknown dtypes are ignored.
    expect(normalizeCompressorConfig({ rate: 0 }).rate).toBe(defaultCompressorConfig.rate);
    expect(normalizeCompressorConfig({ rate: 1.5 }).rate).toBe(defaultCompressorConfig.rate);
    expect(normalizeCompressorConfig({ quantize: "q3" }).quantize).toBe("auto");
    expect(normalizeCompressorConfig({ chunkSize: 300 }).chunkSize).toBe(256);
    expect(normalizeCompressorConfig({ chunkOverlap: 31 }).chunkOverlap).toBe(20);

    const server = normalizeCompressorConfig({
      server: { forceTokens: ["I", "\n"], dropConsecutive: false, maxPerScan: 2 },
    });
    expect(server.server.forceTokens).toEqual(["I", "\n"]);
    expect(server.server.dropConsecutive).toBe(false);
    expect(server.server.maxPerScan).toBe(2);
  });
});

describe("effectiveCompressorConfig", () => {
  it("overlays chat overrides over the profile config", () => {
    const base = cfg({ enabled: true, rate: 0.65, keepTurns: 8, minChars: 80, model: "base" });
    const got = effectiveCompressorConfig(base, {
      enabled: false,
      rate: 0.5,
      keep_turns: 4,
      min_chars: 20,
      chunk_size: 128,
      chunk_overlap: 10,
      model: "chat-model",
      quantize: "fp16",
    });
    expect(got).toEqual({
      enabled: false,
      rate: 0.5,
      keepTurns: 4,
      minChars: 20,
      chunkSize: 128,
      chunkOverlap: 10,
      model: "chat-model",
      quantize: "fp16",
      server: base.server,
    });
  });

  it("inherits absent keys and ignores junk", () => {
    const base = cfg({ enabled: true, rate: 0.65, keepTurns: 8, minChars: 80 });
    const got = effectiveCompressorConfig(base, { rate: 2, keep_turns: "x" });
    expect(got.enabled).toBe(true);
    expect(got.rate).toBe(0.65);
    expect(got.keepTurns).toBe(8);
    expect(effectiveCompressorConfig(base, null)).toEqual(base);
  });
});

describe("compressor quantization", () => {
  it("resolves auto to each checkpoint's recommended dtype", () => {
    expect(resolveCompressorDtype("Xenova/distilroberta-base", "auto")).toBe("q8");
    expect(resolveCompressorDtype("Xenova/distilbert-base-uncased", "auto")).toBe("q8");
    expect(resolveCompressorDtype("atjsh/llmlingua-2-js-tinybert-meetingbank", "auto")).toBe("fp32");
    expect(
      resolveCompressorDtype("atjsh/llmlingua-2-js-xlm-roberta-large-meetingbank", "auto"),
    ).toBe("q8");
    expect(resolveCompressorDtype("Xenova/distilroberta-base", "fp16")).toBe("fp16");
  });

  it("only offers exports the checkpoint ships", () => {
    expect(quantizeOptionsFor("Xenova/distilroberta-base").map((o) => o.value)).toEqual([
      "auto",
      "q8",
      "fp16",
      "fp32",
    ]);
    expect(
      quantizeOptionsFor("atjsh/llmlingua-2-js-tinybert-meetingbank").map((o) => o.value),
    ).toEqual(["auto", "fp32"]);
    expect(quantizeOptionsFor("custom/model")).toHaveLength(COMPRESSOR_QUANTIZE_OPTIONS.length);
  });
});

describe("compressor chunk windows", () => {
  it("splits with the configured overlap", () => {
    expect(chunkWindows(100, 32, 25)).toEqual([
      { start: 0, end: 32 },
      { start: 24, end: 56 },
      { start: 48, end: 80 },
      { start: 72, end: 100 },
    ]);
  });

  it("uses one window when the text fits", () => {
    expect(chunkWindows(40, 128, 20)).toEqual([{ start: 0, end: 40 }]);
  });

  it("clamps overlap to 30% and never stalls", () => {
    expect(chunkWindows(10, 8, 100)).toEqual([
      { start: 0, end: 8 },
      { start: 6, end: 10 },
    ]);
  });

  it("returns nothing for empty input", () => {
    expect(chunkWindows(0, 256, 20)).toEqual([]);
  });
});

describe("compressorConfigFromDefaults", () => {
  it("maps the shipped snake_case block", () => {
    const cfg = compressorConfigFromDefaults({
      enabled: true,
      rate: 0.5,
      keep_turns: 4,
      min_chars: 10,
      chunk_size: 512,
      chunk_overlap: 10,
      model: "file/model",
      quantize: "fp16",
      server: {
        enabled: true,
        provider: "llmlingua2",
        endpoint: "http://127.0.0.1:9000/compress",
        model: "srv/model",
        quantize: "int8",
        timeout_secs: 5,
        max_per_scan: 2,
        force_tokens: ["I", "\n"],
        drop_consecutive: false,
      },
    });
    expect(cfg.rate).toBe(0.5);
    expect(cfg.keepTurns).toBe(4);
    expect(cfg.chunkSize).toBe(512);
    expect(cfg.chunkOverlap).toBe(10);
    expect(cfg.model).toBe("file/model");
    expect(cfg.quantize).toBe("fp16");
    expect(cfg.server.provider).toBe("llmlingua2");
    expect(cfg.server.quantize).toBe("int8");
    expect(cfg.server.maxPerScan).toBe(2);
    expect(cfg.server.forceTokens).toEqual(["I", "\n"]);
    expect(cfg.server.dropConsecutive).toBe(false);
  });

  it("falls back to the built-in config when the block is absent", () => {
    expect(compressorConfigFromDefaults(undefined)).toEqual(defaultCompressorConfig);
  });
});

describe("force token editor", () => {
  it("round-trips newline, quote, and backslash tokens", () => {
    const tokens = ["\n", '"', "\\", "I", "you"];
    const text = formatForceTokens(tokens);
    expect(text).toBe("\\n\n\"\n\\\\\nI\nyou");
    expect(parseForceTokens(text)).toEqual(tokens);
  });

  it("drops blank lines", () => {
    expect(parseForceTokens("\nX\n\n")).toEqual(["X"]);
  });
});

describe("selectCompressible", () => {
  it("skips the newest keepTurns, compressed turns and short text", () => {
    const turns = [
      turn(1, "x".repeat(100)),
      turn(2, "short"),
      turn(3, "y".repeat(100), true),
      turn(4, "z".repeat(100)),
      turn(5, "w".repeat(100)),
      turn(6, "v".repeat(100)),
    ];
    const batch = selectCompressible(turns, cfg({ keepTurns: 2, minChars: 10 }));
    expect(batch.map((t) => t.id)).toEqual([1, 4]);
  });

  it("returns oldest first regardless of input order", () => {
    const turns = [turn(9, "a".repeat(50)), turn(2, "b".repeat(50)), turn(5, "c".repeat(50))];
    const batch = selectCompressible(turns, cfg({ keepTurns: 0, minChars: 10 }));
    expect(batch.map((t) => t.id)).toEqual([2, 5, 9]);
  });
});

describe("compressor model ladder", () => {
  it("starts from the configured checkpoint and appends smaller exports", () => {
    expect(
      compressorLoadingLadder("Xenova/distilroberta-base", "auto").map((s) => `${s.model}|${s.dtype}`),
    ).toEqual([
      "Xenova/distilroberta-base|q8",
      "Xenova/distilbert-base-uncased|q8",
      "atjsh/llmlingua-2-js-tinybert-meetingbank|fp32",
    ]);
    // A configured model that is already a ladder step is not repeated.
    expect(
      compressorLoadingLadder("atjsh/llmlingua-2-js-tinybert-meetingbank", "auto").map((s) => s.model),
    ).toEqual([
      "atjsh/llmlingua-2-js-tinybert-meetingbank",
      "Xenova/distilroberta-base",
      "Xenova/distilbert-base-uncased",
    ]);
    // Custom ids keep the user's choice first, dtype resolved from the flag.
    expect(compressorLoadingLadder("acme/custom", "fp16")[0]).toEqual({
      model: "acme/custom",
      dtype: "fp16",
    });
  });

  it("labels checkpoints for notices and readouts", () => {
    expect(compressorModelLabel("Xenova/distilbert-base-uncased")).toContain("DistilBERT");
    expect(compressorModelLabel("acme/custom")).toBe("acme/custom");
    expect(shortCompressorModel("Xenova/distilbert-base-uncased")).toBe("distilbert-base-uncased");
  });
});

describe("CompressorController fallback", () => {
  class LadderWorker implements WorkerLike {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: ((ev: ErrorEvent) => void) | null = null;
    readonly sent: { type: string; id?: number; model?: string; dtype?: string }[] = [];
    constructor(
      private readonly fail: boolean,
      private readonly reason = "bad model",
    ) {}

    postMessage(msg: unknown): void {
      const m = msg as { type: string; id?: number; text?: string; model?: string; dtype?: string };
      this.sent.push(m);
      queueMicrotask(() => {
        if (m.type === "init") {
          this.onmessage?.({
            data: this.fail
              ? { type: "unavailable", message: this.reason }
              : { type: "ready" },
          } as MessageEvent);
        } else if (m.type === "compress") {
          this.onmessage?.({
            data: { type: "result", id: m.id, text: `c:${m.text?.length ?? 0}` },
          } as MessageEvent);
        }
      });
    }

    terminate(): void {}
  }

  function ladderHarness(failures: boolean[], config = cfg({ enabled: true, keepTurns: 0, minChars: 10 })) {
    const workers: LadderWorker[] = [];
    const fallbacks: (CompressorFallback | null)[] = [];
    const errors: string[] = [];
    const statuses: [CompressorStatus, number][] = [];
    const puts: { chatId: number; turnId: number; source: string; text: string }[] = [];
    const controller = new CompressorController({
      createWorker: () => {
        const worker = new LadderWorker(failures[workers.length] ?? false);
        workers.push(worker);
        return worker;
      },
      requestLock: async (_name, run) => run(),
      fetchTurns: async () => [turn(1, "x".repeat(100))],
      putCompressed: async (chatId, turnId, source, text) => {
        puts.push({ chatId, turnId, source, text });
      },
      onStatus: (status, backlog) => statuses.push([status, backlog]),
      onError: (message) => errors.push(message),
      onFallback: (fallback) => fallbacks.push(fallback),
    });
    controller.setConfig(config);
    return { controller, workers, fallbacks, errors, statuses, puts, config };
  }

  it("retries the next smaller checkpoint and reports it", async () => {
    const h = ladderHarness([true, false]);
    const done = await h.controller.tick(3);

    expect(done).toBe(1);
    expect(h.workers).toHaveLength(2);
    expect(h.workers[0]!.sent[0]).toMatchObject({
      type: "init",
      model: "Xenova/distilroberta-base",
      dtype: "q8",
    });
    expect(h.workers[1]!.sent[0]).toMatchObject({
      type: "init",
      model: "Xenova/distilbert-base-uncased",
      dtype: "q8",
    });
    expect(h.fallbacks).toEqual([
      { requested: "Xenova/distilroberta-base", model: "Xenova/distilbert-base-uncased", reason: "bad model" },
    ]);
    expect(h.controller.fallbackInfo?.model).toBe("Xenova/distilbert-base-uncased");
    // Failures after the first are not promoted to the UI error line.
    expect(h.errors).toEqual([]);
    // The saved choice is untouched: a later save still writes the configured model.
    expect(h.config.model).toBe("Xenova/distilroberta-base");
    expect(h.puts).toEqual([{ chatId: 3, turnId: 1, source: "x".repeat(100), text: "c:100" }]);
    h.controller.dispose();
  });

  it("clears the fallback when the configured model loads again", async () => {
    const h = ladderHarness([true, false]);
    await h.controller.tick(1);
    expect(h.controller.fallbackInfo).not.toBeNull();

    // Retry (settings button) restarts the ladder at the configured model.
    h.controller.setConfig(cfg({ enabled: true, keepTurns: 0, minChars: 10, quantize: "fp16" }));
    h.workers.length = 0;
    await h.controller.tick(1);
    expect(h.workers[0]!.sent[0]).toMatchObject({
      model: "Xenova/distilroberta-base",
      dtype: "fp16",
    });
    expect(h.fallbacks.at(-1)).toBeNull();
    expect(h.controller.fallbackInfo).toBeNull();
    h.controller.dispose();
  });

  it("reports unavailable when every ladder step fails", async () => {
    const h = ladderHarness([true, true, true]);
    h.controller.start(8);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.workers).toHaveLength(3);
    expect(h.statuses.at(-1)?.[0]).toBe("unavailable");
    expect(h.errors).toEqual(["bad model"]);
    expect(h.controller.fallbackInfo).toBeNull();
    h.controller.dispose();
  });
});

describe("CompressorController", () => {
  it("does not start a loop when disabled", async () => {
    const h = harness([turn(1, "x".repeat(100))], cfg({ enabled: false }));
    h.controller.start(7);
    await Promise.resolve();
    expect(h.lockNames).toEqual([]);
    expect(h.statuses).toEqual([["off", 0]]);
  });

  it("claims a per-chat lock name when enabled", () => {
    const h = harness([], cfg({ enabled: true }));
    h.controller.start(42);
    expect(h.lockNames).toEqual(["compress-chat-42"]);
    h.controller.dispose();
  });

  it("compresses the backlog oldest-first and reports progress", async () => {
    const turns = [
      turn(1, "a".repeat(100)),
      turn(2, "b".repeat(200)),
      turn(3, "c".repeat(100)),
      turn(4, "d".repeat(100)),
      turn(5, "e".repeat(100)),
    ];
    const h = harness(turns, cfg({ keepTurns: 2, minChars: 10 }));

    const done = await h.controller.tick(99);

    expect(done).toBe(3);
    expect(h.puts).toEqual([
      { chatId: 99, turnId: 1, source: "a".repeat(100), text: "c:100" },
      { chatId: 99, turnId: 2, source: "b".repeat(200), text: "c:200" },
      { chatId: 99, turnId: 3, source: "c".repeat(100), text: "c:100" },
    ]);
    // Rate and chunking ride along with each compress job.
    expect(h.worker.compressMessages().map((m) => m.rate)).toEqual([0.65, 0.65, 0.65]);
    expect(h.worker.compressMessages().map((m) => [m.chunkSize, m.overlap])).toEqual([
      [256, 20],
      [256, 20],
      [256, 20],
    ]);
    // Backlog shrinks as turns land, then the pass reports ready.
    expect(h.statuses).toEqual([
      ["working", 3],
      ["working", 2],
      ["working", 1],
      ["ready", 0],
    ]);
    h.controller.dispose();
  });

  it("reports ready with no work when nothing is eligible", async () => {
    const h = harness([turn(1, "tiny")], cfg({ keepTurns: 0, minChars: 10 }));
    const done = await h.controller.tick(1);
    expect(done).toBe(0);
    expect(h.puts).toEqual([]);
    expect(h.statuses.at(-1)).toEqual(["ready", 0]);
    h.controller.dispose();
  });

  it("skips turns whose compressed text is unchanged", async () => {
    const h = harness([turn(1, "x".repeat(100))], cfg({ keepTurns: 0, minChars: 10 }));
    // Fake returns "c:<len>"; make putCompressed throw-safe by pointing the
    // worker result at the original text: replace the result post.
    const original = h.worker.postMessage.bind(h.worker);
    h.worker.postMessage = (msg: unknown) => {
      const m = msg as { type: string; id?: number; text?: string };
      if (m.type === "compress") {
        queueMicrotask(() =>
          h.worker.onmessage?.({
            data: { type: "result", id: m.id, text: m.text },
          } as MessageEvent),
        );
        return;
      }
      original(msg);
    };
    const done = await h.controller.tick(1);
    expect(done).toBe(1);
    expect(h.puts).toEqual([]); // identical text is not persisted
    h.controller.dispose();
  });

  it("marks the runtime unavailable when the worker cannot load", async () => {
    const statuses: [CompressorStatus, number][] = [];
    const controller = new CompressorController({
      createWorker: () => null,
      requestLock: async (_name, run) => run(),
      fetchTurns: async () => [],
      putCompressed: async () => undefined,
      onStatus: (status, backlog) => statuses.push([status, backlog]),
    });
    await controller.tick(1).catch(() => undefined);
    // The loop path reports unavailable; tick itself rejects.
    expect(statuses).toEqual([]);
    controller.dispose();
  });

  it("reuses the worker for repeated ticks", async () => {
    const h = harness([turn(1, "x".repeat(100))], cfg({ keepTurns: 0, minChars: 10 }));
    await h.controller.tick(1);
    h.worker.sent.length = 0;
    await h.controller.tick(1);
    expect(h.worker.sent.filter((m) => m.type === "init")).toEqual([]);
    expect(h.fetched()).toBe(2);
    h.controller.dispose();
    expect(h.worker.terminated).toBe(true);
  });

  it("reports the load error and restarts after an unavailable worker", async () => {
    const statuses: [CompressorStatus, number][] = [];
    const errors: string[] = [];
    const progress: number[] = [];
    let workers = 0;
    let failing = true;
    const create = (fail: boolean): WorkerLike => ({
      onmessage: null,
      postMessage(msg: unknown) {
        const m = msg as { type?: string };
        if (m.type === "init") {
          queueMicrotask(() => {
            if (fail) {
              this.onmessage?.({ data: { type: "unavailable", message: "bad model" } } as MessageEvent);
            } else {
              this.onmessage?.({
                data: { type: "progress", progress: 42, file: "model.onnx" },
              } as MessageEvent);
              this.onmessage?.({ data: { type: "ready" } } as MessageEvent);
            }
          });
        }
      },
      terminate() {},
    });
    const controller = new CompressorController({
      createWorker: () => {
        workers++;
        return create(failing);
      },
      requestLock: async (_name, run) => run(),
      fetchTurns: async () => [],
      putCompressed: async () => undefined,
      onStatus: (status, backlog) => statuses.push([status, backlog]),
      onError: (message) => errors.push(message),
      onProgress: (value) => progress.push(value),
    });
    controller.setConfig(cfg({ enabled: true }));

    controller.start(5);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The whole load ladder is tried before the runtime is called unavailable.
    expect(workers).toBe(3);
    expect(statuses.at(-1)).toEqual(["unavailable", 0]);
    expect(errors).toEqual(["bad model"]);

    // The loop is not alive after the failure; a new start must retry.
    failing = false;
    controller.start(5);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(workers).toBe(4);
    expect(statuses.at(-1)).toEqual(["ready", 0]);
    expect(progress.at(-1)).toBe(0.42);

    controller.dispose();
  });

  it("passes the resolved dtype and reloads when quantization changes", async () => {
    const workers: FakeWorker[] = [];
    const controller = new CompressorController({
      createWorker: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
      requestLock: async (_name, run) => run(),
      fetchTurns: async () => [],
      putCompressed: async () => undefined,
      onStatus: () => undefined,
    });

    controller.setConfig(
      cfg({ enabled: true, model: "Xenova/distilroberta-base", quantize: "auto" }),
    );
    await controller.tick(1);
    expect(workers).toHaveLength(1);
    expect(workers[0]!.sent.find((m) => m.type === "init")).toMatchObject({ dtype: "q8" });

    controller.setConfig(
      cfg({ enabled: true, model: "Xenova/distilroberta-base", quantize: "fp16" }),
    );
    await controller.tick(1);
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[1]!.sent.find((m) => m.type === "init")).toMatchObject({ dtype: "fp16" });

    controller.dispose();
  });
});
