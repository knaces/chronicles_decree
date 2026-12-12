// `layout/shell` row resolution and its single writer (ui-foundation.md 7.2).
//
// The row is sparse: a class key appears only after the user changes that
// class, `56` means collapsed, and `lastExpanded` holds the width an expand
// restores. This module writes one merge patch naming only the classes it
// changed, so a second window editing another class is never clobbered. It
// creates no store, mirror, or transport: the row store is P1's.

import { deepEqual } from "../host/ui-state-client";
import type { RowStore } from "../host/ui-state-row";
import { CLASS_DEFAULTS, RAIL_COLLAPSED, clampRailSize } from "./responsive";
import type { RailSide, ShellClass } from "./responsive";
import type { RailSizes } from "./split-guard";

export interface ClassLayout {
  left?: number;
  right?: number;
  lastExpanded?: Partial<RailSizes>;
}

export interface LayoutRow {
  lastClass?: string;
  xl?: ClassLayout;
  wide?: ClassLayout;
  laptop?: ClassLayout;
  compact?: ClassLayout;
  overlay?: ClassLayout;
}

export interface ResolvedRailSizes {
  left: number;
  right: number;
  collapsed: Record<RailSide, boolean>;
  lastExpanded: Partial<RailSizes>;
}

export const LAYOUT_WRITE_DEBOUNCE_MS = 300;

export interface LayoutWriter {
  apply(cls: ShellClass, patch: ClassLayout): void;
  flush(): Promise<void>;
  dispose(): void;
  pending(): LayoutRow | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asLayoutRow(value: unknown): LayoutRow {
  return isRecord(value) ? (value as LayoutRow) : {};
}

/** A stored size, or the caller's fallback when the value is missing/junk. */
function sizeOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function classAt(row: LayoutRow | undefined, cls: ShellClass): ClassLayout {
  const layout = row?.[cls];
  return isRecord(layout) ? (layout as ClassLayout) : {};
}

/**
 * Effective rails for one class: class default, then the class override,
 * clamped. Reads only; a missing/junk row resolves to class defaults and
 * writes nothing. A class change therefore never expands what the new class
 * collapses (a `wide` override does not apply to `laptop`).
 */
export function resolveRailSizes(row: LayoutRow | undefined, cls: ShellClass): ResolvedRailSizes {
  const layout = classAt(row, cls);
  const defaults = CLASS_DEFAULTS[cls];
  const left = clampRailSize("left", sizeOr(layout.left, defaults.left));
  const right = clampRailSize("right", sizeOr(layout.right, defaults.right));
  return {
    left: left.size,
    right: right.size,
    collapsed: { left: left.size === RAIL_COLLAPSED, right: right.size === RAIL_COLLAPSED },
    lastExpanded: layout.lastExpanded ? { ...layout.lastExpanded } : {},
  };
}

function mergeClass(base: ClassLayout, patch: ClassLayout): ClassLayout {
  const next: ClassLayout = { ...base };
  if (patch.left !== undefined) next.left = patch.left;
  if (patch.right !== undefined) next.right = patch.right;
  if (patch.lastExpanded !== undefined) {
    next.lastExpanded = { ...base.lastExpanded, ...patch.lastExpanded };
  }
  return next;
}

function cloneClass(layout: ClassLayout): ClassLayout {
  const next: ClassLayout = { ...layout };
  if (layout.lastExpanded) next.lastExpanded = { ...layout.lastExpanded };
  return next;
}

/**
 * Debounced merge-only writer for `layout/shell`. `apply` coalesces per class;
 * one flush emits a single patch for every changed class, skips classes whose
 * merged value already equals the row (deep-equal), then awaits the row
 * store's transport flush.
 */
export function createLayoutWriter(opts: {
  store: RowStore;
  debounceMs?: number;
}): LayoutWriter {
  const { store } = opts;
  const debounceMs = opts.debounceMs ?? LAYOUT_WRITE_DEBOUNCE_MS;

  let pendingByClass: Partial<Record<ShellClass, ClassLayout>> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const flush = async (): Promise<void> => {
    if (disposed) return;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const entries = Object.entries(pendingByClass) as [ShellClass, ClassLayout][];
    if (entries.length === 0) return;
    // Taken before the await: an apply during the write must survive.
    pendingByClass = {};

    const row = asLayoutRow(store.getState().value);
    const patch: Record<string, unknown> = {};
    for (const [cls, pendingClass] of entries) {
      const currentClass = classAt(row, cls);
      const nextClass = mergeClass(currentClass, pendingClass);
      if (deepEqual(currentClass, nextClass)) continue;
      patch[cls] = nextClass;
    }
    if (Object.keys(patch).length === 0) return;

    store.patch(patch);
    await store.flush();
  };

  const apply = (cls: ShellClass, patch: ClassLayout): void => {
    if (disposed) return;
    pendingByClass[cls] = mergeClass(pendingByClass[cls] ?? {}, patch);
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, debounceMs);
  };

  const dispose = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    disposed = true;
    pendingByClass = {};
  };

  const pending = (): LayoutRow | undefined => {
    const entries = Object.entries(pendingByClass) as [ShellClass, ClassLayout][];
    if (entries.length === 0) return undefined;
    const row: LayoutRow = {};
    for (const [cls, layout] of entries) row[cls] = cloneClass(layout);
    return row;
  };

  return { apply, flush, dispose, pending };
}

/**
 * Flush the layout writer when the document is hidden or the route changes
 * (pushState/popstate). Returns an idempotent unbind.
 */
export function bindLayoutLifecycle(
  writer: { flush(): Promise<void> },
  opts?: { win?: Pick<Window, "addEventListener" | "removeEventListener"> },
): () => void {
  const target = opts?.win ?? (typeof window !== "undefined" ? window : undefined);
  if (!target) return () => {};

  const onLeave = (): void => {
    void writer.flush();
  };
  target.addEventListener("pagehide", onLeave);
  target.addEventListener("popstate", onLeave);

  let bound = true;
  return () => {
    if (!bound) return;
    bound = false;
    target.removeEventListener("pagehide", onLeave);
    target.removeEventListener("popstate", onLeave);
  };
}
