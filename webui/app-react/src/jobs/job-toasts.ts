// Job terminal toasts (ui-composer-jobs.md C-14, C-15, 4.11; ui-design-spec.md
// 3.7/4.11). One rule, one observer: `shouldToast` decides, `planJobToasts`
// adds the one-toast-per-id memory, `syncJobToasts` is the one bridge that
// shows and hides through Mantine's id, and `useJobToasts` mounts it.
//
// Load-bearing rules:
// - Focused window only: an unfocused popout never toasts; its dock pill and
//   rail badge carry the count (A-8).
// - A card visible in the expanded dock is not toasted (no duplicate card).
// - A record closed as `done` with `phaseLabel === "unconfirmed"` (a 404 or a
//   vanished active job) never shows a success toast.
// - Marking a terminal record handled happens once per document, so three
//   terminal events for one id produce one toast at most.
// - A toast never outlives its card: a dismissed or removed record hides the
//   notification and drops its dedupe entry, so a re-entered id can toast again.

import { useEffect, useSyncExternalStore } from "react";
import { notifications } from "@mantine/notifications";
import { jobStore } from "./job-store";
import type { JobStoreState } from "./job-store";
import { isInDock } from "./job-selectors";
import { isTerminalPhase } from "./job-types";
import type { JobRecord } from "./job-types";

export interface ToastContext {
  /** The dock renders its cards (not the collapsed pill). */
  dockExpanded: boolean;
  /** The same record is one of the dock's visible cards. */
  inDock: boolean;
  documentVisible: boolean;
  /** `document.hasFocus()` at the moment the terminal event arrived. */
  windowFocused: boolean;
}

export function shouldToast(record: JobRecord, ctx: ToastContext): boolean {
  if (!isTerminalPhase(record.phase)) return false;
  if (record.dismissed) return false;
  if (ctx.dockExpanded && ctx.inDock) return false;
  if (!ctx.documentVisible || !ctx.windowFocused) return false;
  // A cancellation is only surfaced when the dock cannot show the card.
  if (record.phase === "cancelled" && ctx.dockExpanded) return false;
  if (record.phase === "done" && record.phaseLabel === "unconfirmed") return false;
  return true;
}

export interface JobToast {
  id: string;
  title: string;
  message: string;
  color: string;
  autoClose: number | false;
}

const SUCCESS_AUTOCLOSE_MS = 5_000;

const TOAST_COLOR: Record<"done" | "error" | "cancelled", string> = {
  done: "green",
  error: "red",
  cancelled: "gray",
};

function toastMessage(record: JobRecord): string {
  if (record.phase === "error") {
    return record.error !== undefined && record.error !== ""
      ? record.error
      : "The job failed. Open the turn to repair it.";
  }
  if (record.phase === "cancelled") return "Cancelled.";
  return record.subtitle !== "" ? record.subtitle : "Finished.";
}

/** Terminal record -> toast payload; `error` is the only persistent one. */
export function jobToast(record: JobRecord): JobToast {
  const phase = record.phase === "error" || record.phase === "cancelled" ? record.phase : "done";
  return {
    id: record.id,
    title: record.title,
    message: toastMessage(record),
    color: TOAST_COLOR[phase],
    autoClose: record.phase === "error" ? false : SUCCESS_AUTOCLOSE_MS,
  };
}

export interface ToastPlanOptions {
  dockExpanded: boolean;
  documentVisible: boolean;
  windowFocused: boolean;
}

/**
 * Terminal records not yet handled by this document, marked handled as they
 * are visited; the returned list is what should actually be shown.
 */
export function planJobToasts(
  state: JobStoreState,
  options: ToastPlanOptions,
  toasted: Set<string>,
): JobToast[] {
  const planned: JobToast[] = [];
  for (const id of state.order) {
    const record = state.byId[id];
    if (!record || !isTerminalPhase(record.phase) || toasted.has(id)) continue;
    // A dismissed record never wants a toast, so it is never marked handled:
    // the hide pass must not see it as a live toast to close.
    if (record.dismissed) continue;
    toasted.add(id);
    const ctx: ToastContext = {
      dockExpanded: options.dockExpanded,
      inDock: isInDock(state, id),
      documentVisible: options.documentVisible,
      windowFocused: options.windowFocused,
    };
    if (shouldToast(record, ctx)) planned.push(jobToast(record));
  }
  return planned;
}

const toasted = new Set<string>();

/** Test-only seam: the per-document memory outlives a mount/unmount cycle. */
export function resetJobToasts(): void {
  toasted.clear();
}

/**
 * Toasted ids whose card is gone: dismissed or removed from the store. Each is
 * dropped from the per-document memory (a later re-entry may toast again) and
 * returned once for the caller to hide.
 */
export function planJobToastHides(state: JobStoreState, memory: Set<string>): string[] {
  const hides: string[] = [];
  for (const id of memory) {
    const record = state.byId[id];
    if (record && !record.dismissed) continue;
    memory.delete(id);
    hides.push(id);
  }
  return hides;
}

/**
 * One store pass: show what `planJobToasts` planned, then hide every toast
 * whose record was dismissed or removed (`clearCompleted` hides all affected
 * toasts in one pass). Idempotent: each id transitions once.
 */
export function syncJobToasts(
  state: JobStoreState,
  options: ToastPlanOptions,
  memory: Set<string> = toasted,
): void {
  for (const toast of planJobToasts(state, options, memory)) {
    notifications.show({
      id: toast.id,
      title: toast.title,
      message: toast.message,
      color: toast.color,
      autoClose: toast.autoClose,
    });
  }
  for (const id of planJobToastHides(state, memory)) notifications.hide(id);
}

const subscribeJobs = (listener: () => void): (() => void) => jobStore.subscribe(listener);

function readFocus(): { documentVisible: boolean; windowFocused: boolean } {
  if (typeof document === "undefined") return { documentVisible: false, windowFocused: false };
  return {
    documentVisible: document.visibilityState !== "hidden",
    windowFocused: typeof document.hasFocus === "function" ? document.hasFocus() : false,
  };
}

/** Observes terminal transitions: one toast per job id, and no orphan toasts. */
export function useJobToasts({ dockExpanded }: { dockExpanded: boolean }): void {
  const state = useSyncExternalStore(subscribeJobs, () => jobStore.getState());

  useEffect(() => {
    syncJobToasts(state, { dockExpanded, ...readFocus() });
  }, [state, dockExpanded]);
}
