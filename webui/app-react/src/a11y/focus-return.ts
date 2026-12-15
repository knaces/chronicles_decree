// Focus return for a transient overlay (ui-foundation.md F-21, P5 Phase 6).
// A surface that takes focus on open restores it to whatever held focus before:
// the layer records the opener under its own key and returns focus on close.
//
// Load-bearing rules:
// - `rememberFocus` is first-writer-per-key: a remount inside the same key must
//   not overwrite the opener with the overlay's own root.
// - Only a connected `HTMLElement` is recorded, and only a still-connected one
//   is focused again; a trigger that left the document is silently skipped.
// - Restore deletes the entry whether or not it focused, so one opener never
//   receives focus twice.

const remembered = new Map<string, HTMLElement>();

/** Records the current focus owner for `key`; a repeat call is a no-op. */
export function rememberFocus(key: string): void {
  if (typeof document === "undefined") return;
  if (remembered.has(key)) return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.isConnected) return;
  remembered.set(key, active);
}

/** Focuses the remembered owner when it is still mounted, then forgets it. */
export function restoreFocus(key: string): void {
  const target = remembered.get(key);
  if (!target) return;
  remembered.delete(key);
  if (!target.isConnected) return;
  target.focus({ preventScroll: true });
}

/** Drops one key without focusing it (the overlay closed to another target). */
export function forgetFocus(key: string): void {
  remembered.delete(key);
}

/** Test-only seam: clears every recorded opener. */
export function resetFocusReturn(): void {
  remembered.clear();
}
