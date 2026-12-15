// The remembered workspace route (ui-editor-shell.md 4.4/4.7 row 1, 9.2.1).
//
// This module is the single owner of the last non-settings, router-space path
// (`/`, `/chat/<id>`). The settings page host reads it for Close (4.7 row 1) and
// for the page -> window `replace` (4.4); nothing scans history and no caller
// uses `history.back()`, so closing a deep-linked settings page still lands in
// the app instead of a dead end or an external referrer.
//
// Router-space only: the build base (`/react`, ...) is stripped by the router,
// and every consumer passes the same pathname the router state exposes.
// React-free by design; the class-based router binding lives in `host/router.tsx`.

const SETTINGS_PREFIX = "/settings/";

let workspacePath = "/";

/**
 * Records the workspace route. Settings paths are ignored by construction, so
 * opening a settings page never becomes its own Close target; every other
 * router-space pathname replaces the previous one.
 */
export function rememberWorkspacePath(pathname: string): void {
  if (pathname === "" || pathname.startsWith(SETTINGS_PREFIX)) return;
  workspacePath = pathname;
}

/** The destination for Close and the page -> window `replace`; default `/`. */
export function workspaceReturnPath(): string {
  return workspacePath;
}

/** Test-only reset: the module store is per-document and never persisted. */
export function resetWorkspaceReturnPathForTests(): void {
  workspacePath = "/";
}
