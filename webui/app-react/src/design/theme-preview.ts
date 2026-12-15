// Runtime-only theme preview (ui-editor-shell.md 9.2.4, amendment A-6/A-17).
//
// The Appearance form repaints the token pipeline from its draft without a row
// write: `AppProviders` resolves `preview ?? theme/active row` before
// `resolveThemeEnvelope`. There is no persistence here -- the module store dies
// with the document, and the page clears it on unmount, on Discard, and after a
// successful save. A second entry, a second writer, or a localStorage mirror is
// a defect (the `theme/active` row is the only persisted theme owner).

import type { ThemeEnvelope } from "./ui-config";

let preview: ThemeEnvelope | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** Sets (or clears with `null`) the running preview envelope. */
export function setThemePreview(envelope: ThemeEnvelope | null): void {
  if (preview === envelope) return;
  preview = envelope;
  notify();
}

/** The current preview, or null when the committed row is authoritative. */
export function getThemePreview(): ThemeEnvelope | null {
  return preview;
}

/** One subscription per consumer; React binds it through `useSyncExternalStore`. */
export function subscribeThemePreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Drops the preview so the committed `theme/active` row paints again. */
export function clearThemePreview(): void {
  setThemePreview(null);
}
