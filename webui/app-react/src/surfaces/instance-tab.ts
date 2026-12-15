// The active tab of one surface instance (ui-remaining-surfaces.md 13 P5.5
// D-5a-1). A chat-settings window serves every tab, so the tab is session state
// next to the instance key and NEVER part of that key (`instances.ts`): one
// `chat-settings@chat:12` window, six tabs, one draft.
//
// Memory only: no persist, no UI-state row, no request. The map lives for the
// document session (D-5a-14), so a host transfer keeps the tab and nothing here
// ever writes. `surfaces/open.ts` seeds it before an open/focus, `host-boot.ts`
// seeds it in a popout document from `?tab=`, and the body reads and writes it
// through `subscribeTab`/`setTab`. An unknown key answers the caller's fallback;
// `parseSurfaceInstance` stays the only key reader.

const tabs = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

function notify(key: string): void {
  const entries = listeners.get(key);
  if (!entries) return;
  for (const listener of [...entries]) listener();
}

/** The active tab of `key`, or `fallback` when the instance never named one. */
export function tabFor(key: string, fallback: string): string {
  return tabs.get(key) ?? fallback;
}

/** The stored tab, or `undefined` -- what `popoutTargetFor` projects (`?tab=`). */
export function peekTab(key: string): string | undefined {
  return tabs.get(key);
}

/** Records the active tab; the same value is a no-op, so `open` never churns. */
export function setTab(key: string, tab: string): void {
  if (tabs.get(key) === tab) return;
  tabs.set(key, tab);
  notify(key);
}

/** Subscribes to one instance's tab changes; the disposer drops the listener. */
export function subscribeTab(key: string, listener: () => void): () => void {
  let entries = listeners.get(key);
  if (!entries) {
    entries = new Set();
    listeners.set(key, entries);
  }
  entries.add(listener);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(key);
  };
}

/** Forgets one instance's tab (a close path); absent keys notify nobody. */
export function clearTab(key: string): void {
  if (!tabs.delete(key)) return;
  notify(key);
}
