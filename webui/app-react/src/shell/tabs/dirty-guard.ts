// Tab leave-guard seam (ui-foundation.md 8; ui-editor-shell.md 4.7, 12.1 A-8).
//
// Ownership: this module owns the dirty-predicate and save-handler registries,
// the replaceable single and multi leave guards, and the decision functions the
// shell calls (`assertCanLeave`, `assertCanLeaveAll`). The discard dialog
// (P2 `discardGuard`) and the save implementations belong to the surfaces;
// P4A `editor/leave-guard.ts` is the only installer of the guards, so no dialog
// is installed here.
//
// Consequence: a dirty tab with no installed guard answers "stay". A dirty tab
// is never discarded silently, and nothing here saves on its own. An unknown id
// is clean; a predicate or a guard that throws fails safe (dirty / stay).
//
// Registration is ref-counted and idempotent (A-8): every call is one live entry
// in a per-id list, the newest live entry of a kind is authoritative, and the id
// disappears only when its last entry is disposed. A StrictMode double mount
// registers twice, disposes twice, and leaves no orphan behind.

export type LeaveDecision = "leave" | "stay";

/** Guard metadata a surface registers next to its predicate (the A-5 inputs). */
export interface SurfaceGuardOptions {
  /** Human name for the sheet; `dirtySurfaces` falls back to the id. */
  title?: string;
  /** Evaluated when a sheet opens; absent means "saveable iff a save exists". */
  canSave?: () => boolean;
  /** Copy for the disabled Save action, e.g. "Fix 2 fields to save". */
  saveReason?: () => string;
  /** Stay + focus the first invalid field, so the sheet never traps. */
  onReview?: () => void;
}

export interface LeaveContext {
  id: string;
  save?: () => Promise<void> | void;
  title?: string;
  canSave?: boolean;
  saveReason?: string;
  onReview?: () => void;
}

export type LeaveGuard = (context: LeaveContext) => Promise<LeaveDecision>;

export interface MultiLeaveContext {
  surfaces: { id: string; title: string }[];
  /** Saves every listed surface in order; stops at the first failure. */
  save: () => Promise<boolean>;
}

export type MultiLeaveGuard = (context: MultiLeaveContext) => Promise<LeaveDecision>;

interface Registration {
  kind: "dirty" | "save";
  live: boolean;
  isDirty?: () => boolean;
  save?: () => Promise<void> | void;
  options?: SurfaceGuardOptions;
}

const DEFAULT_DECISION: LeaveDecision = "stay";

const registrations = new Map<string, Registration[]>();
const warnedPredicates = new Set<string>();

let leaveGuard: LeaveGuard | null = null;
let multiLeaveGuard: MultiLeaveGuard | null = null;

/** The uninstalled guard: never leave, because no dialog can ask. */
const defaultGuard: LeaveGuard = async () => DEFAULT_DECISION;

function addRegistration(id: string, registration: Registration): () => void {
  const entries = registrations.get(id);
  if (entries) entries.push(registration);
  else registrations.set(id, [registration]);
  warnedPredicates.delete(id);
  return () => {
    // Disposing twice is a no-op, and a dead entry never counts again.
    if (!registration.live) return;
    registration.live = false;
    const current = registrations.get(id);
    if (!current) return;
    const live = current.filter((entry) => entry.live);
    if (live.length === 0) registrations.delete(id);
    else registrations.set(id, live);
  };
}

export function registerDirtyPredicate(
  id: string,
  isDirty: () => boolean,
  options?: SurfaceGuardOptions,
): () => void {
  return addRegistration(id, { kind: "dirty", live: true, isDirty, options });
}

export function registerSaveHandler(
  id: string,
  save: () => Promise<void> | void,
  options?: SurfaceGuardOptions,
): () => void {
  return addRegistration(id, { kind: "save", live: true, save, options });
}

/** The newest live entry of one kind wins; dead entries are ignored. */
function newestLive(id: string, kind: Registration["kind"]): Registration | undefined {
  const entries = registrations.get(id);
  if (!entries) return undefined;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.live && entry.kind === kind) return entry;
  }
  return undefined;
}

/** Newest live registration per field, so a remount can restate only a title. */
function surfaceOptions(id: string): SurfaceGuardOptions {
  const merged: SurfaceGuardOptions = {};
  const entries = registrations.get(id);
  if (!entries) return merged;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    const options = entry.live ? entry.options : undefined;
    if (!options) continue;
    if (merged.title === undefined && options.title !== undefined) merged.title = options.title;
    if (merged.canSave === undefined && options.canSave !== undefined) {
      merged.canSave = options.canSave;
    }
    if (merged.saveReason === undefined && options.saveReason !== undefined) {
      merged.saveReason = options.saveReason;
    }
    if (merged.onReview === undefined && options.onReview !== undefined) {
      merged.onReview = options.onReview;
    }
  }
  return merged;
}

/**
 * Total: an unknown id is clean, and a predicate that throws is dirty (the
 * alternative would discard edits). The throw is reported once per id so a
 * broken predicate does not flood the console.
 */
export function isTabDirty(id: string): boolean {
  const predicate = newestLive(id, "dirty")?.isDirty;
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

/** Detaches every registration for one id (a screen unmounting its surface). */
export function clearTabGuards(id: string): void {
  const entries = registrations.get(id);
  if (entries) for (const entry of entries) entry.live = false;
  registrations.delete(id);
  warnedPredicates.delete(id);
}

/** Dirty ids in registration order; an id is listed once. */
export function dirtySurfaceIds(): string[] {
  const ids: string[] = [];
  for (const id of registrations.keys()) {
    if (isTabDirty(id)) ids.push(id);
  }
  return ids;
}

/** Dirty surfaces with the registered title, or the id when none is known. */
export function dirtySurfaces(): { id: string; title: string }[] {
  return dirtySurfaceIds().map((id) => ({ id, title: surfaceOptions(id).title ?? id }));
}

export function hasDirtySurface(): boolean {
  for (const id of registrations.keys()) {
    if (isTabDirty(id)) return true;
  }
  return false;
}

/**
 * Installs the single-surface guard or restores the default with `null`.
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
 * Installs the multi-surface guard (one sheet for N dirty surfaces) or clears
 * it with `null`. Returns a disposer that restores the previous guard.
 */
export function setMultiLeaveGuard(guard: MultiLeaveGuard | null): () => void {
  const previous = multiLeaveGuard;
  multiLeaveGuard = guard;
  return () => {
    multiLeaveGuard = previous;
  };
}

/** Everything `assertCanLeave` hands the guard; nothing is invented here. */
function leaveContext(id: string): LeaveContext {
  const context: LeaveContext = { id };
  const save = newestLive(id, "save")?.save;
  if (save) context.save = save;
  const options = surfaceOptions(id);
  if (options.title !== undefined) context.title = options.title;
  if (options.canSave) context.canSave = options.canSave();
  if (options.saveReason) context.saveReason = options.saveReason();
  if (options.onReview) context.onReview = options.onReview;
  return context;
}

/**
 * The only single-surface decision function the tab model calls. Clean tabs
 * never reach the guard; a dirty tab follows the installed guard, and a
 * throwing guard keeps the tab (fail-safe).
 */
export async function assertCanLeave(id: string): Promise<boolean> {
  if (!isTabDirty(id)) return true;
  const guard = leaveGuard ?? defaultGuard;
  try {
    const decision = await guard(leaveContext(id));
    return decision === "leave";
  } catch (error) {
    console.warn(`dirty-guard: leave guard for "${id}" threw, staying`, error);
    return false;
  }
}

/** Sequential, stops at the first failure; a surface with no save fails. */
function saveSurfaces(surfaces: { id: string }[]): Promise<boolean> {
  return (async () => {
    for (const surface of surfaces) {
      const save = newestLive(surface.id, "save")?.save;
      if (!save) return false;
      try {
        await save();
      } catch {
        return false;
      }
    }
    return true;
  })();
}

/**
 * Multi-surface decision for paths that leave everything (switch UI, logout,
 * route change). Zero dirty is a yes, exactly one dirty delegates to
 * `assertCanLeave` so the user still sees one sheet, and N dirty asks the multi
 * guard. No installed multi guard means stay.
 */
export async function assertCanLeaveAll(): Promise<boolean> {
  const surfaces = dirtySurfaces();
  if (surfaces.length === 0) return true;
  if (surfaces.length === 1) return assertCanLeave(surfaces[0].id);
  const guard = multiLeaveGuard;
  if (!guard) return false;
  try {
    const decision = await guard({ surfaces, save: () => saveSurfaces(surfaces) });
    return decision === "leave";
  } catch (error) {
    console.warn("dirty-guard: multi leave guard threw, staying", error);
    return false;
  }
}
