// The P3B job intents the rail panels dispatch (ui-remaining-surfaces.md 9.3/9.4,
// Phase 2 P5.2b). The Queue and Notifications mounts share these adapters so the
// cancel path is one `jobStore.cancel` call, never a second `/cancel` caller and
// never an optimistic phase change.
//
// A failed Stop is a background intent: the record stays, the SSE event or the
// snapshot is the authority, and the failure is logged rather than swallowed.

import { jobStore } from "../jobs/job-store";

export function cancelJob(id: string): void {
  void jobStore.cancel(id).catch((error: unknown) => {
    console.warn(`jobs: cancel failed for ${id}`, error);
  });
}

export function dismissJob(id: string): void {
  jobStore.dismiss(id);
}
