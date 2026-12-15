// The one drain/wait pair for component tests. A fixed `flush()` round count
// for an assertion passes when a file runs alone and fails when the whole suite
// shares the CPU: the same loading -> content swap needs more rounds under load.
// So `flush` only drains React's own queue after an interaction, and every
// assertion that used to over-wait polls a predicate through `waitUntil` with a
// wall-clock budget that fails loudly instead of looping.
//
// Test-only (the directory is fixture territory, not shipped source); it never
// reaches the app bundle because no page or host module imports it.

import { act } from "react";

export interface WaitUntilOptions {
  /** Wall-clock budget; the default covers a loaded full-suite run. */
  timeoutMs?: number;
  /** Extra delay per attempt; `0` yields one macrotask between two renders. */
  intervalMs?: number;
}

/**
 * Drains React's queue through `passes` macrotasks: committed effects, resolved
 * promises, and due timers all land between two passes. A round count is safe
 * here because it drives no unmeasured wall clock - an already-resolved stub
 * response or a state echo needs a couple of hops, not a loaded machine's
 * worth of time. Anything that waits on real elapsed time (a query settling, a
 * debounce) polls a predicate through `waitUntil` instead.
 */
export async function flush(passes = 3): Promise<void> {
  for (let pass = 0; pass < passes; pass += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/**
 * Runs `predicate` until it holds, one React flush between attempts. Throws
 * with the budget that expired, so a real hang still fails with a useful
 * message instead of a silent pass.
 */
export async function waitUntil(
  predicate: () => boolean,
  options: WaitUntilOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const intervalMs = options.intervalMs ?? 0;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() >= deadline) {
      throw new Error(`waitUntil: the condition did not settle within ${timeoutMs}ms`);
    }
    // One act flush plus one macrotask: committed effects, resolved promises,
    // and due timers all land between two attempts.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    });
  }
}
