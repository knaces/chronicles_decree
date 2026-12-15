// Shared helpers for the P6 Phase 2 performance gate specs
// (ui-cutover.md 9.1, 9.2, 18 Phase 2). Budgets below are the plan numbers of
// record; this module never raises or lowers one.
//
// Exports:
// - Budget constants and sample counts (P-1/P-3/P-4).
// - median(samples): arithmetic median (P-1, 3 cold runs).
// - nearestRankP95(samples): nearest-rank p95 (P-4, 5 iterations -> max).
// - installFirstPaintMarks(): page.addInitScript observer for P-1. Native
//   app-ready/chat-ready performance.mark instrumentation is absent in
//   app-react (P5 open item O-7), so the observer marks the app's real DOM
//   readiness boundaries instead.
// - readPerfMarks(page, names): performance.getEntriesByName values via
//   page.evaluate.
// - waitForPerfMarks(page, names, timeoutMs): waits until each mark exists.
// - armOpenProbe(page, options) / waitOpenProbe(page): P-4 click -> ready
//   boundary measurement. The probe marks performance "surface-open-start" in a
//   document capture click listener and "surface-open-end"/"surface-open" when
//   the ready selector is in the DOM (optional visibility + settle rAFs).
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";

export const APP_READY_BUDGET_MS = 2000;
export const CHAT_READY_BUDGET_MS = 2500;
export const LONG_TASK_BUDGET_MS = 50;
export const SURFACE_OPEN_P95_BUDGET_MS = 250;
export const FIRST_PAINT_RUNS = 3;
export const SURFACE_OPEN_ITERATIONS = 5;

// Cross-worker serialization for the perf files: Playwright's webServer runs
// two workers and `fullyParallel` can schedule different perf files at once, so
// CPU-sensitive measurements would contend. One atomic temp-folder lock lets
// only one perf test measure at a time across workers; release is idempotent.
const PERF_LOCK_DIR = join(tmpdir(), "chronicles-perf-gate.lock");
const PERF_LOCK_STALE_MS = 10 * 60 * 1000;
const PERF_LOCK_WAIT_MS = 10 * 60 * 1000;
let heldPerfToken: string | null = null;

export async function acquirePerfLock(): Promise<void> {
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + PERF_LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(PERF_LOCK_DIR);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const stat = statSync(PERF_LOCK_DIR);
        if (Date.now() - stat.mtimeMs > PERF_LOCK_STALE_MS) {
          rmSync(PERF_LOCK_DIR, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error("perf gate: timed out waiting for the cross-worker perf lock");
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 150));
      continue;
    }
    writeFileSync(
      join(PERF_LOCK_DIR, "owner.json"),
      JSON.stringify({ token, pid: process.pid, at: Date.now() }),
      "utf8",
    );
    heldPerfToken = token;
    return;
  }
}

export async function releasePerfLock(): Promise<void> {
  const token = heldPerfToken;
  if (token === null) return;
  heldPerfToken = null;
  try {
    const ownerPath = join(PERF_LOCK_DIR, "owner.json");
    const raw = readFileSync(ownerPath, "utf8");
    const parsed = JSON.parse(raw) as { token?: string };
    if (parsed.token !== token) return;
  } catch {
    return;
  }
  rmSync(PERF_LOCK_DIR, { recursive: true, force: true });
}

export function median(samples: readonly number[]): number {
  if (samples.length === 0) throw new Error("perf helper: median of empty samples");
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Nearest-rank percentile: rank = ceil(0.95 * n), 1-based into the sorted list. */
export function nearestRankP95(samples: readonly number[]): number {
  if (samples.length === 0) throw new Error("perf helper: p95 of empty samples");
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil(0.95 * sorted.length);
  return sorted[Math.max(0, rank - 1)]!;
}

/**
 * P-1 injected observer (run before navigation). It marks:
 * - app-ready: #root[data-ui-ready="surface"] AND the shell surface ready.
 * - chat-ready: chat-stream surface ready AND a first stream row/turn inside
 *   it, marked one animation frame after first observation so the row painted.
 *
 * Kept as a standalone function so Playwright can serialize it into
 * page.addInitScript. It marks once per document and stops its rAF loop when
 * both marks exist.
 */
export function installFirstPaintMarks(): void {
  const state = { app: false, chat: false, frame: 0, chatFrame: -1, raf: 0 };
  const mark = (name: string): void => {
    if (performance.getEntriesByName(name).length === 0) performance.mark(name);
  };
  const tick = (): void => {
    state.frame += 1;
    if (!state.app) {
      const root = document.querySelector('#root[data-ui-ready="surface"]');
      const shell = document.querySelector(
        '[data-ui-surface="shell"][data-ui-ready="surface"]',
      );
      if (root !== null && shell !== null) {
        mark("app-ready");
        state.app = true;
      }
    }
    if (!state.chat) {
      const stream = document.querySelector(
        '[data-ui-surface="chat-stream"][data-ui-ready="surface"]',
      );
      const row = document.querySelector(
        '[data-ui-surface="chat-stream"] [data-stream-row], ' +
          '[data-ui-surface="chat-stream"] [data-stream-turn]',
      );
      if (stream !== null && row !== null) {
        if (state.chatFrame < 0) {
          state.chatFrame = state.frame;
        } else if (state.frame > state.chatFrame) {
          mark("chat-ready");
          state.chat = true;
        }
      } else {
        state.chatFrame = -1;
      }
    }
    if (state.app && state.chat) return;
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}

/** Reads performance.getEntriesByName(name)[0].startTime for each name. */
export async function readPerfMarks(
  page: Page,
  names: readonly string[],
): Promise<Record<string, number | null>> {
  return page.evaluate((wanted) => {
    const result: Record<string, number | null> = {};
    for (const name of wanted) {
      const entries = performance.getEntriesByName(name);
      result[name] = entries.length > 0 ? entries[0]!.startTime : null;
    }
    return result;
  }, [...names]);
}

export async function waitForPerfMarks(
  page: Page,
  names: readonly string[],
  timeoutMs: number,
): Promise<void> {
  await page.waitForFunction(
    (wanted) =>
      wanted.every((name) => performance.getEntriesByName(name).length > 0),
    [...names],
    { timeout: timeoutMs },
  );
}

export interface OpenProbeOptions {
  /** Selector whose match (and readiness) ends the measurement. */
  readySelector: string;
  /** Require a non-zero box and non-hidden computed style (default true). */
  requireVisible?: boolean;
  /** Extra rAFs to wait after the ready match (default 0). */
  settleFrames?: number;
}

interface ProbeWindow extends Window {
  __e2ePerfProbe?: {
    done: boolean;
    ms: number;
    start: number;
    end: number;
  };
}

/**
 * Arms a one-shot surface-open probe. Call immediately before the real click
 * that opens the surface; the next click anywhere is the start mark. The probe
 * finishes when readySelector first matches (and is visible when required),
 * then records performance marks/measure under the surface-open* names.
 */
export async function armOpenProbe(page: Page, options: OpenProbeOptions): Promise<void> {
  await page.evaluate(
    (config) => {
      performance.clearMarks("surface-open-start");
      performance.clearMarks("surface-open-end");
      performance.clearMeasures("surface-open");
      const win = window as ProbeWindow;
      const state = { done: false, ms: 0, start: 0, end: 0 };
      win.__e2ePerfProbe = state;

      let observer: MutationObserver | null = null;
      let scheduled = false;
      let remaining = config.settleFrames;
      let started = false;

      const isReady = (): boolean => {
        const el = document.querySelector(config.readySelector);
        if (el === null) return false;
        if (!config.requireVisible) return true;
        if (!(el instanceof HTMLElement)) return true;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== "hidden" && style.display !== "none";
      };

      const cleanup = (): void => {
        if (observer !== null) {
          observer.disconnect();
          observer = null;
        }
        document.removeEventListener("click", onClick, true);
      };

      const finish = (): void => {
        if (state.done) return;
        state.end = performance.now();
        performance.mark("surface-open-end");
        try {
          performance.measure("surface-open", "surface-open-start", "surface-open-end");
        } catch {
          // The marks exist in the same document; a failed measure is non-fatal.
        }
        state.ms = state.end - state.start;
        state.done = true;
        cleanup();
      };

      const maybeReady = (): void => {
        if (state.done || !started) return;
        if (!isReady()) {
          remaining = config.settleFrames;
          scheduled = false;
          return;
        }
        if (remaining <= 0) {
          finish();
          return;
        }
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
          scheduled = false;
          if (state.done || !started) return;
          if (!isReady()) {
            remaining = config.settleFrames;
            return;
          }
          remaining -= 1;
          if (remaining <= 0) finish();
          else maybeReady();
        });
      };

      const onClick = (): void => {
        if (started) return;
        started = true;
        state.start = performance.now();
        performance.mark("surface-open-start");
        document.removeEventListener("click", onClick, true);
        observer = new MutationObserver(() => maybeReady());
        observer.observe(document, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-ui-ready"],
        });
        maybeReady();
      };

      document.addEventListener("click", onClick, true);
    },
    {
      readySelector: options.readySelector,
      requireVisible: options.requireVisible ?? true,
      settleFrames: options.settleFrames ?? 0,
    },
  );
}

/** Resolves to the measured open duration in milliseconds. */
export async function waitOpenProbe(page: Page, timeoutMs = 15_000): Promise<number> {
  await page.waitForFunction(
    () => {
      const win = window as ProbeWindow;
      return win.__e2ePerfProbe?.done === true;
    },
    undefined,
    { timeout: timeoutMs },
  );
  const ms = await page.evaluate(() => {
    const win = window as ProbeWindow;
    return win.__e2ePerfProbe?.ms ?? Number.NaN;
  });
  if (!Number.isFinite(ms)) {
    throw new Error("perf helper: surface-open probe produced no finite duration");
  }
  return ms;
}
