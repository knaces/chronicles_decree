// Job dock items (ui-composer-jobs.md C-14, P2-9; ui-foundation.md 13.4).
// The whole adapter between the one job store and `JobDockShell`: a pure
// `records -> ReactNode[]` mapping plus one hook that returns the shell's own
// prop names. No record, count, or status is stored here.
//
// Load-bearing rules:
// - `worstStatus` comes from `selectWorstStatus` (paused -> running,
//   cancelled -> done is already mapped there); never re-derive it.
// - The dock shows `selectDock().items` (live first, then the newest terminal)
//   and `total` (everything visible) so the shell's "+N" stays truthful.

import { useMemo, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { JobDockShellProps } from "../shell/job-dock";
import { jobStore } from "./job-store";
import { selectCounts, selectDock, selectWorstStatus } from "./job-selectors";
import type { JobRecord } from "./job-types";
import { JobCard } from "./job-card";

export interface JobDockHandlers {
  onOpen(id: string): void;
  onCancel(id: string): void;
  onDismiss(id: string): void;
  /** Terminal image cards only; the host supplies the shared adapter. */
  onRegenerate?(id: string): void;
}

/** The exact prop names `JobDockShell` reads; the shell supplies the rest. */
export type JobDockView = Pick<JobDockShellProps, "items" | "activeCount" | "worstStatus" | "total">;

const subscribeJobs = (listener: () => void): (() => void) => jobStore.subscribe(listener);

export function jobDockItems(
  records: readonly JobRecord[],
  handlers: JobDockHandlers,
): ReactNode[] {
  return records.map((record) => (
    <JobCard
      key={record.id}
      record={record}
      onOpen={handlers.onOpen}
      onCancel={handlers.onCancel}
      onDismiss={handlers.onDismiss}
      onRegenerate={handlers.onRegenerate}
    />
  ));
}

export function useJobDock(chatId: number | null, handlers: JobDockHandlers): JobDockView {
  const state = useSyncExternalStore(subscribeJobs, () => jobStore.getState());

  return useMemo(() => {
    const scope = { chatId };
    const dock = selectDock(state, scope);
    return {
      items: jobDockItems(dock.items, handlers),
      activeCount: selectCounts(state, scope).active,
      worstStatus: selectWorstStatus(state, scope),
      total: dock.total,
    };
  }, [state, chatId, handlers]);
}
