// Tab leave-guard seam (ui-foundation.md 8, Phase 2 contract table).
//
// Ownership: P2 owns this module -- the dirty-predicate and save-handler
// registries, the replaceable leave guard, and `assertCanLeave` as the single
// decision function the tab model calls. The discard dialog (F-14
// `discardGuard`) and the save implementation belong to P4A; Phase 3 injects
// the dialog-backed guard through `setLeaveGuard`, so no dialog is installed
// here.
//
// Consequence: a dirty tab with no installed guard answers "stay". A dirty tab
// is never discarded silently, and nothing here saves on its own. An unknown id
// is clean; a predicate or a guard that throws fails safe (dirty / stay) rather
// than losing edits.

export type LeaveDecision = "leave" | "stay";

export interface LeaveContext {
  id: string;
  save?: () => Promise<void> | void;
}

export type LeaveGuard = (context: LeaveContext) => Promise<LeaveDecision>;

const DEFAULT_DECISION: LeaveDecision = "stay";

const predicates = new Map<string, () => boolean>();
const saveHandlers = new Map<string, () => Promise<void> | void>();
const warnedPredicates = new Set<string>();

let leaveGuard: LeaveGuard | null = null;

/** The uninstalled guard: never leave, because no dialog can ask. */
const defaultGuard: LeaveGuard = async () => DEFAULT_DECISION;

export function registerDirtyPredicate(id: string, isDirty: () => boolean): () => void {
  predicates.set(id, isDirty);
  warnedPredicates.delete(id);
  return () => {
    if (predicates.get(id) === isDirty) predicates.delete(id);
  };
}

export function registerSaveHandler(id: string, save: () => Promise<void> | void): () => void {
  saveHandlers.set(id, save);
  return () => {
    if (saveHandlers.get(id) === save) saveHandlers.delete(id);
  };
}

/**
 * Total: an unknown id is clean, and a predicate that throws is dirty (the
 * alternative would discard edits). The throw is reported once per id so a
 * broken predicate does not flood the console.
 */
export function isTabDirty(id: string): boolean {
  const predicate = predicates.get(id);
  if (!predicate) return false;
  try {
    return predicate() === true;
  } catch (error) {
    if (!warnedPredicates.has(id)) {
      warnedPredicates.add(id);
      console.warn(`dirty-guard: predicate for "${id}" threw, treating the tab as dirty`, error);
    }
    return true;
  }
}

/** Detaches both registrations for one id (a screen unmounting its tab). */
export function clearTabGuards(id: string): void {
  predicates.delete(id);
  saveHandlers.delete(id);
  warnedPredicates.delete(id);
}

/**
 * Installs the guard (P4A/Phase 3) or restores the default with `null`.
 * Returns a disposer that restores the previous guard.
 */
export function setLeaveGuard(guard: LeaveGuard | null): () => void {
  const previous = leaveGuard;
  leaveGuard = guard;
  return () => {
    leaveGuard = previous;
  };
}

/**
 * The only decision function the tab model calls. Clean tabs never reach the
 * guard; a dirty tab follows the installed guard, and a throwing guard keeps
 * the tab (fail-safe).
 */
export async function assertCanLeave(id: string): Promise<boolean> {
  if (!isTabDirty(id)) return true;
  const guard = leaveGuard ?? defaultGuard;
  const save = saveHandlers.get(id);
  try {
    const decision = await guard(save ? { id, save } : { id });
    return decision === "leave";
  } catch (error) {
    console.warn(`dirty-guard: leave guard for "${id}" threw, staying`, error);
    return false;
  }
}
