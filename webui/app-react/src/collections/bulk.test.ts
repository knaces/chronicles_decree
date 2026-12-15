// Sequential bulk runner (ui-collections-guided.md 5.3, 8.1): serial order,
// partial failure, abort, 404-as-success, cap refusal, and per-row progress.

import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/http";
import { BULK_CAP, runBulk } from "./bulk";
import type { BulkProgress } from "./bulk";

describe("runBulk", () => {
  it("runs rows serially in the given order", async () => {
    const seen: string[] = [];
    let live = 0;
    let peak = 0;
    const result = await runBulk(["a", "b", "c"], async (key) => {
      live += 1;
      peak = Math.max(peak, live);
      seen.push(key);
      await Promise.resolve();
      live -= 1;
    });

    expect(seen).toEqual(["a", "b", "c"]);
    expect(peak).toBe(1);
    expect(result).toEqual({ ok: ["a", "b", "c"], failed: [], cancelled: false });
  });

  it("keeps going after a failure and reports every failed row", async () => {
    const result = await runBulk(["a", "b", "c", "d"], async (key) => {
      if (key === "b") throw new Error("boom");
      if (key === "d") throw new ApiError(500, "server down");
    });

    expect(result.ok).toEqual(["a", "c"]);
    expect(result.failed).toEqual([
      { key: "b", message: "boom" },
      { key: "d", message: "server down" },
    ]);
    expect(result.cancelled).toBe(false);
  });

  it("counts a 404 as success because the row is already gone", async () => {
    const result = await runBulk(["a"], async () => {
      throw new ApiError(404, "not found", "not_found");
    });
    expect(result).toEqual({ ok: ["a"], failed: [], cancelled: false });
  });

  it("stops only on abort and keeps the completed rows", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const result = await runBulk(
      ["a", "b", "c"],
      async (key) => {
        calls.push(key);
        if (key === "a") controller.abort();
      },
      { signal: controller.signal },
    );

    expect(calls).toEqual(["a"]);
    expect(result).toEqual({ ok: ["a"], failed: [], cancelled: true });
  });

  it("treats an abort during a failing row as cancellation", async () => {
    const controller = new AbortController();
    const result = await runBulk(
      ["a", "b"],
      async (key) => {
        if (key === "a") {
          controller.abort();
          throw new Error("aborted");
        }
      },
      { signal: controller.signal },
    );
    expect(result).toEqual({ ok: [], failed: [], cancelled: true });
  });

  it("refuses a selection above the cap instead of running it", async () => {
    const op = vi.fn(async () => {});
    const keys = Array.from({ length: 101 }, (_, index) => `k${index}`);
    const result = await runBulk(keys, op);

    expect(result).toEqual({ ok: [], failed: [], cancelled: false, capped: true });
    expect(op).not.toHaveBeenCalled();
    expect(BULK_CAP).toBe(100);
  });

  it("reports progress per completed row with a 1-based index", async () => {
    const progress: BulkProgress[] = [];
    await runBulk(
      ["a", "b"],
      async (key) => {
        if (key === "b") throw new Error("nope");
      },
      { onProgress: (entry) => progress.push(entry) },
    );

    expect(progress).toEqual([
      { key: "a", index: 1, total: 2, ok: true },
      { key: "b", index: 2, total: 2, ok: false },
    ]);
  });
});
