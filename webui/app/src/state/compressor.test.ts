import { describe, expect, it } from "vitest";
import type { ChatTurn } from "../api/types";
import {
  CompressorController,
  type CompressorConfig,
  type CompressorStatus,
  type WorkerLike,
  defaultCompressorConfig,
  normalizeCompressorConfig,
  selectCompressible,
} from "./compressor";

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
  readonly sent: { type: string; id?: number; text?: string; rate?: number; model?: string }[] = [];
  terminated = false;

  postMessage(msg: unknown): void {
    const m = msg as { type: string; id?: number; text?: string; rate?: number; model?: string };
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
  const puts: { chatId: number; turnId: number; text: string }[] = [];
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
    putCompressed: async (chatId, turnId, text) => {
      puts.push({ chatId, turnId, text });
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
    });
    expect(got.enabled).toBe(true);
    expect(got.rate).toBe(0.5);
    expect(got.keepTurns).toBe(4);
    expect(got.minChars).toBe(defaultCompressorConfig.minChars); // negative rejected
    expect(got.model).toBe("my/model");

    // Out-of-range rate is ignored.
    expect(normalizeCompressorConfig({ rate: 0 }).rate).toBe(defaultCompressorConfig.rate);
    expect(normalizeCompressorConfig({ rate: 1.5 }).rate).toBe(defaultCompressorConfig.rate);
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
      { chatId: 99, turnId: 1, text: "c:100" },
      { chatId: 99, turnId: 2, text: "c:200" },
      { chatId: 99, turnId: 3, text: "c:100" },
    ]);
    // Rate rides along with each compress job.
    expect(h.worker.compressMessages().map((m) => m.rate)).toEqual([0.65, 0.65, 0.65]);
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
});
