// Collapsed media groups (ui-remaining-surfaces.md 13 P5.3b row 6, D-C).
// Session memory only: a module-scoped `chatId -> Set<turnId>` that survives a
// rail/window/popout host swap inside one document and is lost on reload. No
// `ui_state` row, no `surface-state.ts`, no localStorage: 9.5 says a reload
// starts expanded.
//
// The snapshot is the stored `Set` reference (or the shared empty set), so
// `useSyncExternalStore` never allocates per render and an untouched chat keeps
// one identity across hosts.

import { useCallback, useSyncExternalStore } from "react";

const collapsed = new Map<number, Set<number>>();
const listeners = new Set<() => void>();

const EMPTY: ReadonlySet<number> = new Set<number>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** The collapsed turn ids for one chat; stable until that chat is toggled. */
export function collapsedTurns(chatId: number): ReadonlySet<number> {
  return collapsed.get(chatId) ?? EMPTY;
}

export function isCollapsed(chatId: number, turnId: number): boolean {
  return collapsed.get(chatId)?.has(turnId) === true;
}

/**
 * Flips one group. The set is replaced, never mutated in place: the snapshot
 * identity is what tells `useSyncExternalStore` that this chat changed, and an
 * untouched chat keeps its old reference for free.
 */
export function toggleGroup(chatId: number, turnId: number): void {
  const next = new Set(collapsed.get(chatId));
  if (next.has(turnId)) next.delete(turnId);
  else next.add(turnId);
  collapsed.set(chatId, next);
  notify();
}

export function subscribeCollapsed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Drops every chat's collapsed set; a test seam, never a production path. */
export function resetCollapsed(): void {
  collapsed.clear();
  notify();
}

/** One chat's collapsed turn ids, re-read whenever any group is toggled. */
export function useCollapsedTurns(chatId: number): ReadonlySet<number> {
  const subscribe = useCallback((listener: () => void) => subscribeCollapsed(listener), []);
  return useSyncExternalStore(subscribe, () => collapsedTurns(chatId));
}
