// Page visibility: the one reading of `document.visibilityState`. A visible but
// unfocused window counts as visible.

/** Nobody has looked at the app for this long, and nothing runs: syncing pauses. */
export const INACTIVE_AFTER_MS = 10 * 60_000;

export function pageVisible(): boolean {
  return typeof document === 'undefined' ? true : document.visibilityState === 'visible';
}

/** Call `listener` on every change; returns an unsubscribe function. */
export function onPageVisibility(listener: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined;
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}
