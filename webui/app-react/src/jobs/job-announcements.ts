// Job terminal announcements (P5 Phase 6, ui-foundation.md F-21). One observer
// of the single job store: a newly seen terminal phase speaks through the
// app-root announcer, and the toast bridge keeps its own separate memory.
//
// Load-bearing rules:
// - The first scan seeds the seen set without announcing, so restored or
//   history records never speak on mount.
// - A terminal record is announced once per `<id>:<phase>`; dismissal neither
//   repeats nor re-arms it.
// - `done`/`cancelled` are polite; `error` is assertive, one region per urgency.
// - Nothing here imports or mutates the toast memory; the two observers share
//   only the store.

import { useEffect, useRef } from "react";
import { announce } from "../a11y/announcer";
import { jobStore } from "./job-store";
import type { JobStoreState } from "./job-store";
import { isTerminalPhase } from "./job-types";
import type { JobRecord } from "./job-types";

function terminalKey(record: JobRecord): string {
  return `${record.id}:${record.phase}`;
}

function announceTerminal(record: JobRecord): void {
  const key = `job:${terminalKey(record)}`;
  if (record.phase === "error") {
    announce(`Job failed: ${record.title}`, { key, politeness: "assertive" });
    return;
  }
  if (record.phase === "cancelled") {
    announce(`Job cancelled: ${record.title}`, { key });
    return;
  }
  announce(`Job complete: ${record.title}`, { key });
}

/** Speaks job terminal transitions; mounted once beside the toast bridge. */
export function useJobAnnouncements(): void {
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    const scan = (state: JobStoreState): void => {
      const next = new Set<string>();
      for (const id of state.order) {
        const record = state.byId[id];
        if (!record || !isTerminalPhase(record.phase)) continue;
        const key = terminalKey(record);
        next.add(key);
        if (seen.current === null || seen.current.has(key)) continue;
        if (record.dismissed) continue;
        announceTerminal(record);
      }
      seen.current = next;
    };
    scan(jobStore.getState());
    return jobStore.subscribe(scan);
  }, []);
}
