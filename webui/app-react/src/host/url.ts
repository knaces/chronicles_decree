// Path grammar for the React UI (ui-host.md section 7). The Lit UI keeps its
// own query router in app/src/router.ts; neither module imports the other.
//
//   /<ui>/                     landing
//   /<ui>/chat/<chatId>        master chat
//   /<ui>/window/<kind>        popout host (?chat=, ?tab=, ?turn=)
//   /<ui>/settings/<tab>       settings page
//   /<ui>/library/<kind>       library page
//
// This module is the one route-grammar owner (ui-integration-remediation RM-4):
// the library kinds, the settings tabs, the window-kind names, and the legacy
// `?window=` table live here, and a feature folder keeps only its metadata. A
// feature never validates a URL and never restates this vocabulary.

import type { SurfaceKind } from "../surfaces/types";

const WINDOW_SEGMENT = "/window";
const CHAT_SEGMENT = "/chat";

export function uiBasePath(uiId: string): string {
  return "/" + uiId;
}

export function chatPath(uiId: string, chatId: string | number): string {
  return `${uiBasePath(uiId)}${CHAT_SEGMENT}/${encodeURIComponent(String(chatId))}`;
}

export function windowPath(
  uiId: string,
  kind: string,
  params: { chat?: string | number; tab?: string; turn?: string | number } = {},
): string {
  const search = new URLSearchParams();
  if (params.chat !== undefined) search.set("chat", String(params.chat));
  if (params.tab) search.set("tab", params.tab);
  if (params.turn !== undefined) search.set("turn", String(params.turn));
  const query = search.toString();
  const path = `${uiBasePath(uiId)}${WINDOW_SEGMENT}/${encodeURIComponent(kind)}`;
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
  const base = `${uiBasePath(uiId)}${WINDOW_SEGMENT}`;
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function canWriteHistory(pathname: string, uiId: string): boolean {
  return !isPopoutPath(pathname, uiId);
}

// ---------------------------------------------------------------------------
// Route targets
// ---------------------------------------------------------------------------

/**
 * A router-space destination: the build base (`/react`, ...) is not part of it.
 * `beforeLoad` redirects and the legacy normalizer both build their answer from
 * this shape, so a destination the grammar decides is one the router can go to.
 */
export interface RouteTarget {
  /** Router-space pathname, e.g. `/window/party` or `/library/lorebook`. */
  path: string;
  /** Search params the target fixes (chat, tab, turn); absent means none. */
  search?: Record<string, string>;
}

/** `target` as router-space `pathname + search`. */
export function routeTargetPath(target: RouteTarget): string {
  const query = new URLSearchParams(target.search ?? {}).toString();
  return query ? `${target.path}?${query}` : target.path;
}

/**
 * The popout destination of one window kind; `id` is the chat the popout pins
 * (the `?chat=<id>` of ui-remaining-surfaces.md 7). Basepath-free: the absolute
 * URL builder stays `windowPath(uiId, kind, params)`, this one serves the
 * grammar's own tables.
 */
export function windowPathFor(kind: string, id?: string | number): RouteTarget {
  const path = `${WINDOW_SEGMENT}/${encodeURIComponent(kind)}`;
  const chat = id === undefined || id === null || String(id) === "" ? null : String(id);
  return chat === null ? { path } : { path, search: { chat } };
}

// ---------------------------------------------------------------------------
// Library kinds
// ---------------------------------------------------------------------------

/**
 * The routable library kinds (ui-collections-guided.md 5.5, 6.7). The route
 * grammar owns the list; `library/kinds.ts` keeps the titles and the surface id
 * and re-exports these names, so a kind one consumer accepts is never rejected
 * by another.
 */
export const LIBRARY_ROUTE_KINDS = ["universes", "characters", "promptbook", "lorebook"] as const;

export type LibraryRouteKind = (typeof LIBRARY_ROUTE_KINDS)[number];

const LIBRARY_ROUTE_KIND_SET: ReadonlySet<string> = new Set(LIBRARY_ROUTE_KINDS);

/** True only for a routable library kind. */
export function isLibraryRouteKind(value: string): value is LibraryRouteKind {
  return LIBRARY_ROUTE_KIND_SET.has(value);
}

// ---------------------------------------------------------------------------
// Settings tabs
// ---------------------------------------------------------------------------

/**
 * Every routable settings id, in plan 5.1 order. The grammar owns the id list and
 * `settings/tab-map.ts` owns one metadata row per id: a row naming an id outside
 * this list is a type error, and the map's coverage of the list is asserted in
 * `host/url.test.ts`. A gated or unregistered id is still *routable* here; the
 * page host decides visibility (5.2).
 */
export const SETTINGS_ROUTE_TABS = [
  "chat-config",
  "defaults",
  "compression",
  "scroll",
  "connections",
  "connection-roles",
  "queue",
  "images",
  "quick-replies",
  "regex",
  "shared",
  "profile",
  "about",
  "debug",
  "system",
  "compression-server",
  "companion",
  "backup",
  "users",
] as const;

export type SettingsRouteTab = (typeof SETTINGS_ROUTE_TABS)[number];

const SETTINGS_ROUTE_TAB_SET: ReadonlySet<string> = new Set(SETTINGS_ROUTE_TABS);

/** True only for a settings id in the map (gated rows included). */
export function isSettingsRouteTab(value: string): value is SettingsRouteTab {
  return SETTINGS_ROUTE_TAB_SET.has(value);
}

/** `/settings/<tab>` on an unknown or unauthorized id (ui-editor-shell.md 5.2). */
export const DEFAULT_SETTINGS_TAB: SettingsRouteTab = "chat-config";

/**
 * Old query-route settings tab ids (ui-editor-shell.md 5.3). `defaults` is the
 * *old* id (connection roles); the new `defaults` page is profile defaults. The
 * collision is resolved by this one-shot mapping, never by renaming the page.
 */
const LEGACY_SETTINGS_TABS: ReadonlyMap<string, SettingsRouteTab> = new Map<string, SettingsRouteTab>([
  ["appearance", "chat-config"],
  ["history", "chat-config"],
  ["generation", "connections"],
  ["defaults", "connection-roles"],
]);

/** The P4A page an old query-route tab id maps onto, or null. Apply once only. */
export function legacySettingsTab(tab: string): SettingsRouteTab | null {
  return LEGACY_SETTINGS_TABS.get(tab) ?? null;
}

/** The six chat-settings tabs a legacy `?window=chat-settings&tab=` may name. */
export const CHAT_SETTINGS_TABS = [
  "general",
  "party",
  "images",
  "history",
  "regex",
  "compression",
] as const;

export type ChatSettingsTab = (typeof CHAT_SETTINGS_TABS)[number];

/**
 * The chat-settings tab a `?tab=` value names, or `general`. The legacy link and
 * the popout document (`host-boot.ts` seeds the instance tab store from it) both
 * normalize here, so an unknown value can never seed an unroutable tab.
 */
export function chatSettingsTab(tab: string | null | undefined): ChatSettingsTab {
  const value = tab ?? "";
  return (CHAT_SETTINGS_TABS as readonly string[]).includes(value)
    ? (value as ChatSettingsTab)
    : "general";
}

// ---------------------------------------------------------------------------
// Window kinds and the legacy `?window=` table
// ---------------------------------------------------------------------------

/**
 * The window-kind vocabulary as route data. `satisfies` rejects a name that is
 * not a `SurfaceKind` and `WindowRouteKindsExhaustive` fails to compile when the
 * union grows, so a kind P5 adds cannot stay unmapped here by accident. The
 * defs, sizes, and transient flags stay in `src/surfaces`; this is the grammar's
 * copy of the names, never a second registry.
 */
export const WINDOW_ROUTE_KINDS = [
  "guided",
  "dev",
  "chat-settings",
  "lorebook",
  "history",
  "turn-detail",
  "context",
  "starred",
  "party",
  "lore",
  "queue",
  "notifications",
  "media",
  "settings",
] as const satisfies readonly SurfaceKind[];

type AssertCovered<T extends never> = T;

/** Compile-time proof that `WINDOW_ROUTE_KINDS` covers the whole union. */
export type WindowRouteKindsExhaustive = AssertCovered<
  Exclude<SurfaceKind, (typeof WINDOW_ROUTE_KINDS)[number]>
>;

const WINDOW_ROUTE_KIND_SET: ReadonlySet<string> = new Set(WINDOW_ROUTE_KINDS);

export function isWindowRouteKind(value: string): value is (typeof WINDOW_ROUTE_KINDS)[number] {
  return WINDOW_ROUTE_KIND_SET.has(value);
}

/** The window kind a `/<ui>/window/<kind>` pathname carries, or null. */
export function windowKindFromPath(pathname: string, uiId: string): string | null {
  const prefix = `${uiBasePath(uiId)}${WINDOW_SEGMENT}/`;
  if (!pathname.startsWith(prefix)) return null;
  const segment = pathname.slice(prefix.length).split("/")[0] ?? "";
  if (segment === "") return null;
  let kind: string;
  try {
    kind = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return kind.length > 0 ? kind : null;
}

/** The legacy `?window=` context: its sibling legacy params and the build mode. */
export interface LegacyWindowParams {
  /** The legacy `?chat=` id; only the chat-scoped rows carry it. */
  chat?: string | null;
  /** The legacy `?tab=` value (`settings`, `chat-settings`). */
  tab?: string | null;
  /** The legacy `?turn=` value (`turn-detail` only). */
  turn?: string | null;
  /** `?window=ui-kit` maps to the dev sink only when the build has one. */
  dev?: boolean;
}

/** A null target is the "drop the value, keep chat" answer (ui-remaining-surfaces.md 7). */
interface LegacyWindowRow {
  target(params: LegacyWindowParams): RouteTarget | null;
}

/** The legacy chat-id grammar the old query routes used (looser than `isChatId`). */
const LEGACY_CHAT_ID = /^[A-Za-z0-9_-]+$/;

/** The dev kitchen sink is a router-space path; `dev/kitchen-sink-path.ts` owns the predicate. */
const DEV_KITCHEN_SINK_PATH = "/dev/kitchen-sink";

function carryChat(chat: string | null | undefined): string | undefined {
  if (chat === null || chat === undefined) return undefined;
  // The destination is a React route/query, so the receiving grammar decides.
  return isChatId(chat) ? chat : undefined;
}

function withSearch(target: RouteTarget, extra: Record<string, string>): RouteTarget {
  return { path: target.path, search: { ...target.search, ...extra } };
}

function chatRow(
  kind: string,
  extra?: (params: LegacyWindowParams) => Record<string, string>,
): LegacyWindowRow {
  return {
    target(params) {
      const target = windowPathFor(kind, carryChat(params.chat));
      return extra ? withSearch(target, extra(params)) : target;
    },
  };
}

function turnParam(turn: string | null | undefined): Record<string, string> {
  return turn !== null && turn !== undefined && /^\d{1,9}$/.test(turn) ? { turn } : {};
}

function settingsTabFor(tab: string | null | undefined): SettingsRouteTab {
  if (tab === null || tab === undefined || tab === "") return DEFAULT_SETTINGS_TAB;
  return legacySettingsTab(tab) ?? (isSettingsRouteTab(tab) ? tab : DEFAULT_SETTINGS_TAB);
}

/**
 * One row per legacy `?window=` value (ui-remaining-surfaces.md 7). `settings`
 * and `debug` are global windows (no chat); `global-lorebook` is a page; `ui-kit`
 * has a destination only in a dev build.
 */
const LEGACY_WINDOW_ROWS: ReadonlyMap<string, LegacyWindowRow> = new Map<string, LegacyWindowRow>([
  ["chat-history", chatRow("history")],
  ["party-manager", chatRow("party")],
  ["media-rail", chatRow("media")],
  ["activity", chatRow("notifications")],
  ["context", chatRow("context")],
  ["chat-starred", chatRow("starred")],
  ["chat-lorebook", chatRow("lorebook")],
  ["turn-detail", chatRow("turn-detail", (params) => turnParam(params.turn))],
  ["chat-settings", chatRow("chat-settings", (params) => ({ tab: chatSettingsTab(params.tab) }))],
  [
    "settings",
    { target: (params) => withSearch(windowPathFor("settings"), { tab: settingsTabFor(params.tab) }) },
  ],
  ["debug", { target: () => withSearch(windowPathFor("settings"), { tab: "debug" }) }],
  ["global-lorebook", { target: () => ({ path: "/library/lorebook" }) }],
  ["ui-kit", { target: (params) => (params.dev === true ? { path: DEV_KITCHEN_SINK_PATH } : null) }],
]);

/**
 * Where a legacy `?window=<value>` goes (ui-remaining-surfaces.md 7): the 13 old
 * values, then a current kind name (`?window=party`), then `null` -- the caller
 * keeps `chat` and drops the value. Pure and table driven; it takes the sibling
 * legacy params because two rows (`turn-detail`, `settings`) are defined in
 * terms of `?turn=` and `?tab=`, and no ui id because every destination is
 * router-space.
 */
export function legacyWindowTarget(
  value: string,
  params: LegacyWindowParams = {},
): RouteTarget | null {
  const row = LEGACY_WINDOW_ROWS.get(value);
  if (row !== undefined) return row.target(params);
  if (isWindowRouteKind(value)) return windowPathFor(value, carryChat(params.chat));
  return null;
}

// ---------------------------------------------------------------------------
// Chat ids
// ---------------------------------------------------------------------------

/**
 * The chat id grammar. `bootstrapHost` (boot scopes) and the router (the live
 * `chat/$chatId` param) both read it through `isChatId`, so an id one of them
 * rejects is never accepted by the other.
 */
const CHAT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isChatId(value: string): boolean {
  return CHAT_ID_PATTERN.test(value);
}

/**
 * The chat id a router-space pathname (`/chat/<id>`) carries, or null. The
 * absolute form below is this function plus the base segment, so the boot
 * grammar, the router, and the remembered workspace path share one reader.
 */
export function chatIdFromRoute(pathname: string): string | null {
  const prefix = `${CHAT_SEGMENT}/`;
  if (!pathname.startsWith(prefix)) return null;
  const segment = pathname.slice(prefix.length).split("/")[0] ?? "";
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return isChatId(id) ? id : null;
}

/**
 * The chat id a `/<ui>/chat/<id>` pathname carries, or null when the path is
 * not the chat route or the id fails `isChatId`. Runs before the router mounts
 * (boot scopes) and after it (nothing: the route param is decoded for us).
 */
export function chatIdFromPath(pathname: string, uiId: string): string | null {
  const base = uiBasePath(uiId);
  if (!pathname.startsWith(`${base}/`)) return null;
  return chatIdFromRoute(pathname.slice(base.length));
}

// ---------------------------------------------------------------------------
// Legacy normalization
// ---------------------------------------------------------------------------

// Legacy query params the router owns. Always stripped from the master
// surfaces below, even when they carry no usable value, so a second normalize
// call is a no-op.
const LEGACY_PARAMS = ["chat", "landing", "window", "tab", "turn"];

function isDevBuild(): boolean {
  return import.meta.env?.DEV === true;
}

/**
 * One-shot normalization of the old query routes, run by bootstrapHost before
 * the router mounts. Returns the `pathname + search` to hand to
 * history.replaceState, or null when the url already matches the grammar.
 *
 * Only the two master surfaces that carried the old query grammar are
 * rewritten: the UI root and `/<ui>/chat/<id>`. Every other path under the UI
 * base -- `/<ui>/window/<kind>`, `/<ui>/settings/<tab>`, `/<ui>/library/<kind>`
 * -- is returned byte identical, because a popout keeps `?chat=`, `?tab=`, and
 * `?turn=` in its own URL and rewriting it would drop the popout on the chat
 * route.
 *
 * - `?window=<value>` -> `legacyWindowTarget`'s destination, which wins over
 *   `?chat=` because a window link is the more specific request; an unmapped
 *   value is dropped and `?chat=` still resolves
 * - `?chat=<id>` -> `/<ui>/chat/<id>` (root and chat routes)
 * - `?landing=1` (on the ui root) -> `/<ui>/`
 */
export function normalizeLegacyRoute(
  url: URL,
  uiId: string,
  opts: { dev?: boolean } = {},
): string | null {
  const base = uiBasePath(uiId);
  const pathname = url.pathname;
  const atRoot = pathname === base || pathname === `${base}/`;
  if (!atRoot && chatIdFromPath(pathname, uiId) === null) return null;

  const params = url.searchParams;
  if (!LEGACY_PARAMS.some((name) => params.has(name))) return null;

  const chat = params.get("chat");
  const windowValue = params.get("window");
  // A window row carries the chat the link was about: the query value wins, and
  // a link that already sits on the chat route supplies it from the pathname.
  const windowChat = chat ?? chatIdFromPath(pathname, uiId);
  const target =
    windowValue === null
      ? null
      : legacyWindowTarget(windowValue, {
          chat: windowChat,
          tab: params.get("tab"),
          turn: params.get("turn"),
          dev: opts.dev ?? isDevBuild(),
        });

  let nextPath = pathname;
  const fixed = new URLSearchParams();
  if (target !== null) {
    nextPath = `${base}${target.path}`;
    for (const [name, value] of Object.entries(target.search ?? {})) fixed.set(name, value);
  } else if (chat !== null && LEGACY_CHAT_ID.test(chat)) {
    nextPath = `${base}${CHAT_SEGMENT}/${chat}`;
  } else if (atRoot && params.has("landing")) {
    nextPath = `${base}/`;
  }

  const surviving = new URLSearchParams(fixed);
  for (const [name, value] of params) {
    if (LEGACY_PARAMS.includes(name)) continue;
    surviving.append(name, value);
  }
  const query = surviving.toString();
  const next = query ? `${nextPath}?${query}` : nextPath;
  const current = `${pathname}${url.search}`;
  return next === current ? null : next;
}
