// Guided preview scheduling (ui-collections-guided.md 5.7): 350 ms debounce,
// stale-response sequence guard, injectable timers, and the per-run override
// diff.

import { describe, expect, it } from "vitest";
import type { TimerApi } from "./preview";
import {
  PREVIEW_DEBOUNCE_MS,
  createPreviewScheduler,
  promptOverrides,
} from "./preview";

interface ManualTimers {
  timers: TimerApi;
  delays: number[];
  fire(): void;
  pending(): number;
  cleared(): number;
}

function manualTimers(): ManualTimers {
  let next = 1;
  const handles = new Map<number, () => void>();
  const delays: number[] = [];
  let cleared = 0;
  const timers: TimerApi = {
    set(callback, delayMs) {
      const id = next;
      next += 1;
      handles.set(id, callback);
      delays.push(delayMs);
      return id;
    },
    clear(handle) {
      if (handles.delete(handle as number)) cleared += 1;
    },
  };
  return {
    timers,
    delays,
    fire() {
      const callbacks = [...handles.values()];
      handles.clear();
      for (const callback of callbacks) callback();
    },
    pending: () => handles.size,
    cleared: () => cleared,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("createPreviewScheduler", () => {
  it("debounces to the last task at 350 ms", () => {
    const manual = manualTimers();
    const scheduler = createPreviewScheduler({ timers: manual.timers });
    const runs: string[] = [];

    scheduler.schedule(() => {
      runs.push("one");
    });
    scheduler.schedule(() => {
      runs.push("two");
    });

    expect(PREVIEW_DEBOUNCE_MS).toBe(350);
    expect(manual.delays).toEqual([350, 350]);
    expect(scheduler.pending).toBe(true);
    expect(runs).toEqual([]);

    manual.fire();
    expect(runs).toEqual(["two"]);
    expect(scheduler.pending).toBe(false);
  });

  it("accepts an injected delay", () => {
    const manual = manualTimers();
    createPreviewScheduler({ delayMs: 50, timers: manual.timers }).schedule(() => {});
    expect(manual.delays).toEqual([50]);
  });

  it("invalidates an older in-flight preview when a newer run starts", async () => {
    const manual = manualTimers();
    const scheduler = createPreviewScheduler({ timers: manual.timers });
    const gate = deferred<void>();
    const seen: boolean[] = [];

    const first = scheduler.runNow(async (isCurrent) => {
      await gate.promise;
      seen.push(isCurrent());
    });
    const second = scheduler.runNow(async (isCurrent) => {
      seen.push(isCurrent());
    });
    await second;
    gate.resolve();
    await first;

    expect(seen).toEqual([true, false]);
  });

  it("invalidates immediately on a new schedule and on cancel", async () => {
    const manual = manualTimers();
    const scheduler = createPreviewScheduler({ timers: manual.timers });
    const scheduled = deferred<void>();
    const cancelled = deferred<void>();
    const seen: boolean[] = [];

    const first = scheduler.runNow(async (isCurrent) => {
      await scheduled.promise;
      seen.push(isCurrent());
    });
    scheduler.schedule(() => {});
    scheduled.resolve();
    await first;

    const second = scheduler.runNow(async (isCurrent) => {
      await cancelled.promise;
      seen.push(isCurrent());
    });
    scheduler.cancel();
    cancelled.resolve();
    await second;

    expect(seen).toEqual([false, false]);
    expect(manual.cleared()).toBeGreaterThan(0);
  });
});

describe("promptOverrides", () => {
  it("sends only changed, non-blank fields and reverts to an empty diff", () => {
    expect(
      promptOverrides({
        template: "base",
        schema: "{}",
        baseTemplate: "base",
        baseSchema: "{}",
      }),
    ).toEqual({});

    expect(
      promptOverrides({
        template: "edited",
        schema: " {} ",
        baseTemplate: "base",
        baseSchema: "{}",
      }),
    ).toEqual({ template: "edited", schema: " {} " });

    expect(
      promptOverrides({
        template: "   ",
        schema: "",
        baseTemplate: "base",
        baseSchema: "{}",
      }),
    ).toEqual({});

    const reverted = promptOverrides({
      template: "edited",
      schema: "{}",
      baseTemplate: "edited",
      baseSchema: "{}",
    });
    expect(reverted).toEqual({});
  });
});
