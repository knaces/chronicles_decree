// Wire UI-state address grammar matching server/internal/uistate/uistate.go:
// one compiled pattern per element, no other rules.

/** UI owner id (`ui` wire field): `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. */
export const UI_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Namespace: `[a-z][a-z0-9._-]{0,47}`. */
export const UI_NAMESPACE_RE = /^[a-z][a-z0-9._-]{0,47}$/;
/** Key: `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. */
export const UI_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Entity scope: `[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. */
export const UI_SCOPE_RE = /^[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Default (non-entity) scope for every address operation. */
export const UI_DEFAULT_SCOPE = 'ui' as const;

export function isValidUiId(ui: string): boolean {
  return UI_ID_RE.test(ui);
}

export function isValidUiNamespace(namespace: string): boolean {
  return UI_NAMESPACE_RE.test(namespace);
}

export function isValidUiKey(key: string): boolean {
  return UI_KEY_RE.test(key);
}

/** True for the default `ui` literal or a `<kind>:<id>` entity scope. */
export function isValidUiScope(scope: string): boolean {
  return scope === UI_DEFAULT_SCOPE || UI_SCOPE_RE.test(scope);
}

/** Empty/null scope resolves to the default `ui` scope (server normalizeScope). */
export function normalizeUiScope(scope?: string | null): string {
  return scope ? scope : UI_DEFAULT_SCOPE;
}
