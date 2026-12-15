// perf-scroll.spec.ts -- P6 Phase 2 P-3 (ui-cutover.md 9.1, 18).
//
// Budget of record: no long task > 50 ms during a 1000-turn scroll sweep.
// Method: open fixture chat 1 (bulk fixture: 1000 turns), wait stream ready and
// initial virtualization settle, then record PerformanceObserver
// {entryTypes:["longtask"]} plus requestAnimationFrame deltas while scrolling
// #chat-stream in steps to the top and back to the bottom. Fails on ANY long
// task > 50 ms (reporting duration + attribution) and on any rAF gap > 50 ms.
//
// Fixture gating: requires E2E_FIXTURE=bulk (skipUnlessFixture("bulk")), where
// chat 1 has 1000 turns (> the 60-turn virtualization threshold). No screenshots
// and no persistent state writes; the sweep only scrolls the session-local
// stream viewport.
import { expect, test } from "../fixtures";
import { gotoChat, skipUnlessFixture } from "../lib/harness";
import { waitStreamStable } from "../lib/readers";
import {
  LONG_TASK_BUDGET_MS,
  acquirePerfLock,
  releasePerfLock,
} from "./perf-helpers";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({}, testInfo) => {
  testInfo.setTimeout(600_000);
  skipUnlessFixture("bulk");
  await acquirePerfLock();
});

test.afterEach(async () => {
  await releasePerfLock();
});

interface LongTaskRecord {
  startTime: number;
  duration: number;
  name: string;
  attribution: string[];
}

interface RafGapRecord {
  at: number;
  gap: number;
}

test("@perf P-3 1000-turn scroll sweep: no long task > 50 ms and no rAF gap > 50 ms", async ({
  page,
  server,
}) => {
  // DEFECT: the shell fill fix restored #chat-stream's scroll range (14579px),
  // so the sweep now runs, but the 1000-turn scroll still emits 20 long tasks
  // of 53-74 ms and 13 rAF gaps > 50 ms on the host runner (P-3 budget 50 ms).
  // The scroll-range assertions stay in place and now pass; the long-task
  // assertions keep the contract until the stream scroll render cost lands.
  test.fail(
    true,
    "DEFECT: P-3 1000-turn scroll sweep exceeds the 50 ms long-task/rAF-gap budget (20 long tasks 53-74 ms, 13 rAF gaps > 50 ms; scroll range now works)",
  );
  await gotoChat(page, server, "1");
  await expect(page.locator("[data-stream-virtualized]")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator("[data-stream-turn]").first()).toBeVisible({ timeout: 30_000 });
  // Initial virtualization/scroll settle before the observer window opens.
  await waitStreamStable(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolveFrame) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
      }),
  );

  const sweep = await page.evaluate(async () => {
    const viewport = document.getElementById("chat-stream");
    if (viewport === null) throw new Error("perf P-3: #chat-stream viewport is missing");

    const longTasks: LongTaskRecord[] = [];
    const record = (entry: PerformanceEntry): void => {
      const attributed = entry as PerformanceEntry & {
        attribution?: Array<{
          name?: string;
          containerType?: string;
          containerName?: string;
          containerId?: string;
        }>;
      };
      const attribution = (attributed.attribution ?? []).map((item) => {
        const parts = [item.name, item.containerType, item.containerName, item.containerId].filter(
          (part): part is string => typeof part === "string" && part.length > 0,
        );
        return parts.join(":");
      });
      longTasks.push({
        startTime: entry.startTime,
        duration: entry.duration,
        name: entry.name,
        attribution,
      });
    };

    let observing = false;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) record(entry);
    });
    try {
      observer.observe({ entryTypes: ["longtask"] });
      observing = true;
    } catch {
      observing = false;
    }

    const rafGaps: RafGapRecord[] = [];
    let rafRunning = true;
    let last = performance.now();
    const rafLoop = (now: number): void => {
      if (!rafRunning) return;
      const gap = now - last;
      last = now;
      if (gap > 0) rafGaps.push({ at: now, gap });
      requestAnimationFrame(rafLoop);
    };
    requestAnimationFrame((now) => {
      last = now;
      requestAnimationFrame(rafLoop);
    });

    const nextFrame = (): Promise<void> =>
      new Promise((resolveFrame) => {
        requestAnimationFrame(() => resolveFrame());
      });
    await nextFrame();

    const step = Math.max(240, Math.floor(viewport.clientHeight * 0.75));
    let steps = 0;
    let minTopSeen = viewport.scrollTop;
    let maxTopSeen = viewport.scrollTop;
    const scrollTo = async (top: number): Promise<void> => {
      viewport.scrollTo(0, top);
      steps += 1;
      minTopSeen = Math.min(minTopSeen, viewport.scrollTop);
      maxTopSeen = Math.max(maxTopSeen, viewport.scrollTop);
      await nextFrame();
    };

    const startTop = viewport.scrollTop;
    const scrollRange = Math.max(0, viewport.scrollHeight - viewport.clientHeight);

    // Sweep to the top in viewport-fraction steps.
    for (let y = startTop; y > 0; y -= step) {
      await scrollTo(y);
    }
    await scrollTo(0);

    // Sweep back to the bottom in steps, recomputing total size as the
    // virtualizer measures rows.
    let y = 0;
    let guard = 0;
    for (;;) {
      const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (y > maxTop) y = maxTop;
      await scrollTo(y);
      guard += 1;
      if (y >= maxTop || guard > 600) break;
      y += step;
    }
    await scrollTo(Math.max(0, viewport.scrollHeight - viewport.clientHeight));
    const finalRange = Math.max(0, viewport.scrollHeight - viewport.clientHeight);

    rafRunning = false;
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 60));
    if (observing) {
      for (const entry of observer.takeRecords()) record(entry);
      observer.disconnect();
    }

    return {
      steps,
      startTop,
      endTop: viewport.scrollTop,
      scrollHeight: viewport.scrollHeight,
      clientHeight: viewport.clientHeight,
      scrollRange,
      finalRange,
      minTopSeen,
      maxTopSeen,
      longTasks,
      rafGaps,
    };
  });

  const blocking = sweep.longTasks.filter((task) => task.duration > LONG_TASK_BUDGET_MS);
  const rafGaps = sweep.rafGaps.filter((gap) => gap.gap > LONG_TASK_BUDGET_MS);
  const maxLongTask = sweep.longTasks.reduce((max, task) => Math.max(max, task.duration), 0);
  const maxRafGap = sweep.rafGaps.reduce((max, gap) => Math.max(max, gap.gap), 0);
  console.log(
    `[perf:P-3] steps=${sweep.steps} clientHeight=${sweep.clientHeight} scrollHeight=${sweep.scrollHeight} ` +
      `scrollRange=${sweep.scrollRange} startTop=${sweep.startTop} endTop=${sweep.endTop} ` +
      `minTopSeen=${sweep.minTopSeen} maxTopSeen=${sweep.maxTopSeen} finalRange=${sweep.finalRange} ` +
      `longTasks=${sweep.longTasks.length} maxLongTask=${maxLongTask.toFixed(1)}ms blocking=${blocking.length} ` +
      `rafSamples=${sweep.rafGaps.length} maxRafGap=${maxRafGap.toFixed(1)}ms rafOver=${rafGaps.length}`,
  );

  // The sweep must actually traverse a scrollable #chat-stream; a zero-range
  // viewport would make the long-task result vacuous.
  expect(
    sweep.scrollRange,
    `P-3 #chat-stream is not scrollable: clientHeight=${sweep.clientHeight} scrollHeight=${sweep.scrollHeight} scrollRange=${sweep.scrollRange} (shell layout defect)`,
  ).toBeGreaterThan(0);
  expect(
    sweep.maxTopSeen,
    `P-3 scroll sweep never moved #chat-stream: steps=${sweep.steps} minTopSeen=${sweep.minTopSeen} maxTopSeen=${sweep.maxTopSeen} scrollRange=${sweep.scrollRange}`,
  ).toBeGreaterThan(0);
  expect(sweep.steps, "P-3 scroll sweep must take multiple steps").toBeGreaterThan(3);

  expect(
    blocking,
    `P-3 long tasks > ${LONG_TASK_BUDGET_MS} ms during the 1000-turn scroll sweep: ${JSON.stringify(blocking)}`,
  ).toEqual([]);
  expect(
    rafGaps,
    `P-3 requestAnimationFrame gaps > ${LONG_TASK_BUDGET_MS} ms during the 1000-turn scroll sweep: ${JSON.stringify(rafGaps)}`,
  ).toEqual([]);
});
