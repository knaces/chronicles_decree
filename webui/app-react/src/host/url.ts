// Path grammar for the React UI (ui-host.md section 7). The Lit UI keeps its
// own query router in app/src/router.ts; neither module imports the other.
//
//   /<ui>/                     landing
//   /<ui>/chat/<chatId>        master chat
//   /<ui>/window/<kind>        popout host (?chat=, ?tab=, ?turn=)
//   /<ui>/settings/<tab>       settings page
//   /<ui>/library/<kind>       library page

export function uiBasePath(uiId: string): string {
  return "/" + uiId;
}

export function chatPath(uiId: string, chatId: string | number): string {
  return `${uiBasePath(uiId)}/chat/${encodeURIComponent(String(chatId))}`;
}

export function windowPath(
  uiId: string,
  kind: string,
  params: { chat?: string | number; tab?: string; turn?: string } = {},
): string {
  const search = new URLSearchParams();
  if (params.chat !== undefined) search.set("chat", String(params.chat));
  if (params.tab) search.set("tab", params.tab);
  if (params.turn) search.set("turn", params.turn);
  const query = search.toString();
  const path = `${uiBasePath(uiId)}/window/${encodeURIComponent(kind)}`;
  return query ? `${path}?${query}` : path;
}

export function settingsPath(uiId: string, tab: string): string {
  return `${uiBasePath(uiId)}/settings/${encodeURIComponent(tab)}`;
}

export function libraryPath(uiId: string, kind: string): string {
  return `${uiBasePath(uiId)}/library/${encodeURIComponent(kind)}`;
}

/** `/<ui>/window/...` is a popout host, the one place that never writes history. */
export function isPopoutPath(pathname: string, uiId: string): boolean {
  const base = `${uiBasePath(uiId)}/window`;
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function canWriteHistory(pathname: string, uiId: string): boolean {
  return !isPopoutPath(pathname, uiId);
}

// Legacy query params the router owns. Always stripped, even when they carry
// no usable value, so a second normalize call is a no-op.
const LEGACY_PARAMS = ["chat", "landing", "window", "tab", "turn"];

const LEGACY_CHAT_ID = /^[A-Za-z0-9_-]+$/;

/**
 * One-shot normalization of the old query routes, run by bootstrapHost before
 * the router mounts. Returns the `pathname + search` to hand to
 * history.replaceState, or null when the url already matches the grammar.
 *
 * - `?chat=<id>` -> `/<ui>/chat/<id>`
 * - `?landing=1` (on the ui root) -> `/<ui>/`
 * - `?window=<kind>` is dropped; the surface registry owns that mapping (P5)
 */
export function normalizeLegacyRoute(url: URL, uiId: string): string | null {
  const base = uiBasePath(uiId);
  const pathname = url.pathname;
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return null;

  const params = url.searchParams;
  if (!LEGACY_PARAMS.some((name) => params.has(name))) return null;

  const chat = params.get("chat");
  const atRoot = pathname === base || pathname === `${base}/`;
  let nextPath = pathname;
  if (chat !== null && LEGACY_CHAT_ID.test(chat)) {
    nextPath = `${base}/chat/${chat}`;
  } else if (atRoot && params.has("landing")) {
    nextPath = `${base}/`;
  }

  const surviving = new URLSearchParams();
  for (const [name, value] of params) {
    if (LEGACY_PARAMS.includes(name)) continue;
    surviving.append(name, value);
  }
  const query = surviving.toString();
  const next = query ? `${nextPath}?${query}` : nextPath;
  const current = `${pathname}${url.search}`;
  return next === current ? null : next;
}
