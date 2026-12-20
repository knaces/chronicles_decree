// Timer helpers for both browser (numeric) and Node (unref-able) timers.

/** Call `timer.unref()` when the runtime provides it; numeric/no-op timers pass. */
export function unrefTimer(timer: unknown): void {
  if (timer === null || timer === undefined) return;
  if (typeof timer !== 'object' && typeof timer !== 'function') return;
  const candidate = timer as { unref?: unknown };
  if (typeof candidate.unref === 'function') candidate.unref();
}
