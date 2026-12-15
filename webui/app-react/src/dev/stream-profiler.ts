// DEV-only turn commit profiler (ui-cutover.md 9.1 P-2, 9.2). Wraps one
// rendered turn in `React.Profiler` and counts commits per turn key, split by
// whether the turn was live (annotation present) or sealed at commit time.
//
// Counter contract (`window.__uiPerf`, present only while this module is
// installed):
//
//   __uiPerf.turnCommits: { [turnKey]: { sealed: number; live: number } }
//   __uiPerf.reset(): void
//
// A commit is counted under the flag in effect for that render, so a turn that
// streams live and later seals accumulates in `live` while live and in
// `sealed` afterwards. The presence of `window.__uiPerf` is the install signal:
// a spec waits for it before driving a stream, and its absence in a production
// build proves the profiler was tree-shaken (9.2).
import { Profiler, createElement } from "react";
import type { ReactNode } from "react";

export interface TurnCommitCounts {
  /** Commits recorded while the turn was sealed (no annotation). */
  sealed: number;
  /** Commits recorded while the turn carried the live tail. */
  live: number;
}

export interface UiPerfCounters {
  turnCommits: Record<string, TurnCommitCounts>;
  /** Clears every counted commit; the counter objects stay readable. */
  reset(): void;
}

declare global {
  interface Window {
    __uiPerf?: UiPerfCounters;
  }
}

function counters(): UiPerfCounters {
  if (window.__uiPerf) return window.__uiPerf;
  const created: UiPerfCounters = {
    turnCommits: {},
    reset() {
      for (const key of Object.keys(created.turnCommits)) delete created.turnCommits[key];
    },
  };
  window.__uiPerf = created;
  return created;
}

function recordTurnCommit(turnKey: string, live: boolean): void {
  const store = counters();
  const counts = store.turnCommits[turnKey] ?? { sealed: 0, live: 0 };
  store.turnCommits[turnKey] = counts;
  if (live) counts.live += 1;
  else counts.sealed += 1;
}

/**
 * Wraps a turn body in a Profiler keyed by the turn key. Commits are the
 * render-path truth: a sealed turn that never re-renders adds nothing, so the
 * P-2 spec can assert `sealed === 0` across a 60-chunk stream.
 */
export function profileTurn(turnKey: string, live: boolean, body: ReactNode): ReactNode {
  return createElement(
    Profiler,
    { id: turnKey, onRender: () => recordTurnCommit(turnKey, live) },
    body,
  );
}

/** Clears the counters; a spec calls it after the profiler is confirmed present. */
export function resetTurnCommits(): void {
  counters().reset();
}
