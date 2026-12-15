// Guided preview scheduling (ui-collections-guided.md 5.7). Pure and testable:
// a 350 ms debounce plus a monotonic sequence guard, with the timer API
// injected so a test never waits on a real clock. No DOM, no Lit, no fetch.
//
// The task receives `isCurrent()`; it must check it after every await before
// applying a response. A new schedule (or cancel) invalidates the in-flight run
// immediately, so an older preview cannot overwrite a newer one. The task owns
// its own error handling; the scheduler never swallows a failure.

export const PREVIEW_DEBOUNCE_MS = 350;

/** Per-run template/schema edits; a blank or unchanged field is omitted. */
export interface GuidedOverrides {
  template?: string;
  schema?: string;
}

/**
 * The per-run override diff: send a field only when it differs from the loaded
 * profile guide and is not blank. Reverting means copying the base back, which
 * makes the diff empty again.
 */
export function promptOverrides(input: {
  template: string;
  schema: string;
  baseTemplate: string;
  baseSchema: string;
}): GuidedOverrides {
  const body: GuidedOverrides = {};
  if (input.template !== input.baseTemplate && input.template.trim()) {
    body.template = input.template;
  }
  if (input.schema !== input.baseSchema && input.schema.trim()) {
    body.schema = input.schema;
  }
  return body;
}

/** The two timer calls the scheduler needs; production uses `setTimeout`. */
export interface TimerApi {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

export type PreviewTask = (isCurrent: () => boolean) => void | Promise<void>;

export interface PreviewScheduler {
  /** Replaces a pending run and invalidates one already in flight. */
  schedule(task: PreviewTask): void;
  /** Drops the pending timer and invalidates the in-flight task. */
  cancel(): void;
  /** Runs now (a retry or a test) with the same sequence semantics. */
  runNow(task: PreviewTask): Promise<void>;
  /** True while a debounced run has not fired yet. */
  readonly pending: boolean;
}

export interface PreviewSchedulerOptions {
  delayMs?: number;
  timers?: TimerApi;
}

const defaultTimers: TimerApi = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createPreviewScheduler(
  options: PreviewSchedulerOptions = {},
): PreviewScheduler {
  const delayMs = options.delayMs ?? PREVIEW_DEBOUNCE_MS;
  const timers = options.timers ?? defaultTimers;
  let handle: unknown = null;
  let seq = 0;

  const run = async (task: PreviewTask): Promise<void> => {
    const id = ++seq;
    await task(() => id === seq);
  };

  return {
    schedule(task) {
      if (handle !== null) {
        timers.clear(handle);
        handle = null;
      }
      // Invalidate an in-flight run at edit time, not after the next debounce:
      // a late response for the old brief must never paint the new one.
      seq += 1;
      handle = timers.set(() => {
        handle = null;
        void run(task);
      }, delayMs);
    },
    cancel() {
      if (handle !== null) {
        timers.clear(handle);
        handle = null;
      }
      seq += 1;
    },
    runNow(task) {
      if (handle !== null) {
        timers.clear(handle);
        handle = null;
      }
      return run(task);
    },
    get pending() {
      return handle !== null;
    },
  };
}
