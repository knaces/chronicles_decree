// URL routing: master landing/chat pages and child windows.
//
// Precedence: ?window=<component> > ?chat=<id> > ?landing=1 > landing.
// Child windows may pin a chat with &chat=<id>.

/** Every child window the shell can render, in `?window=` spelling. */
export const WINDOW_KINDS = [
  "chat-history",
  "party-manager",
  "media-rail",
  "activity",
  "settings",
  "chat-settings",
  "chat-starred",
  "debug",
  "context",
  "turn-detail",
  "chat-lorebook",
  "global-lorebook",
  "ui-kit",
] as const;

export type WindowKind = (typeof WINDOW_KINDS)[number];

/** Library overlay kinds (`kind=library`), owned by the route layer. */
export type LibraryKind = "promptbook" | "universes" | "characters";

/** Settings tabs, including the Generation workspace aliases. */
export type SettingsTab =
  | "profile"
  | "appearance"
  | "quickreplies"
  | "generation"
  | "connections"
  | "defaults"
  | "queue"
  | "images"
  | "compression"
  | "scroll"
  | "history"
  | "regex"
  | "system"
  | "backup"
  | "shared"
  | "debug"
  | "about";

/** Chat-settings tabs accepted from an overlay deep link. */
export type ChatSettingsTab = "general" | "images" | "history";

/** Debug window tabs (`?window=debug`). */
export type DebugTab = "overview" | "capture" | "images" | "terminal";

const WINDOW_KIND_SET: ReadonlySet<string> = new Set(WINDOW_KINDS);

/** True when a `?window=` value names a window the shell knows. */
export function isWindowKind(value: string | null): value is WindowKind {
  return value !== null && WINDOW_KIND_SET.has(value);
}

/** Windows whose URL accepts a `tab=` deep link. */
const TAB_WINDOW_KINDS: ReadonlySet<WindowKind> = new Set(["settings", "debug", "chat-settings"]);

/** True when this window reads/stores a tab deep link. */
export function windowTakesTab(kind: WindowKind | null): kind is WindowKind {
  return kind !== null && TAB_WINDOW_KINDS.has(kind);
}

export interface Route {
  windowKind: WindowKind | null;
  chatId: number | null;
  landing: boolean;
  /** Selected tab for ?window=settings deep links. */
  tab: string | null;
  /** Turn ID for ?window=turn-detail. */
  turnId: number | null;
}

/** Parses a URL query into a route. */
export function parseRoute(search: string = location.search): Route {
  const params = new URLSearchParams(search);
  const rawKind = params.get("window");
  const windowKind = isWindowKind(rawKind) ? rawKind : null;
  const chatRaw = params.get("chat");
  const chatId = chatRaw ? Number(chatRaw) : NaN;
  const validChat = Number.isInteger(chatId) && chatId > 0 ? chatId : null;
  const tab = windowTakesTab(windowKind) ? (params.get("tab") ?? "").trim() || null : null;
  const turnRaw = params.get("turn");
  const turnNumber = turnRaw ? Number(turnRaw) : NaN;
  const turnId =
    windowKind === "turn-detail" && Number.isInteger(turnNumber) && turnNumber > 0
      ? turnNumber
      : null;
  return {
    windowKind,
    chatId: validChat,
    landing: windowKind === null && validChat === null,
    tab,
    turnId,
  };
}

/** Same path with ?chat=<id> (child window param preserved). */
export function routeForChat(id: number): string {
  const url = new URL(location.href);
  url.searchParams.delete("landing");
  url.searchParams.set("chat", String(id));
  return url.pathname + url.search;
}

/** Same path with no chat/landing params. */
export function routeForLanding(): string {
  const url = new URL(location.href);
  url.searchParams.delete("chat");
  url.searchParams.delete("landing");
  url.searchParams.delete("window");
  return url.pathname + url.search;
}

/** Child-window URL, optionally pinned to a chat and a settings tab. */
export function routeForWindow(
  kind: WindowKind,
  chatId?: number | null,
  tab?: string | null,
  extra?: Record<string, string>,
): string {
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("window", kind);
  if (chatId && chatId > 0) url.searchParams.set("chat", String(chatId));
  if (windowTakesTab(kind) && tab) {
    url.searchParams.set("tab", tab);
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value) url.searchParams.set(key, value);
  }
  return url.pathname + url.search;
}

const WINDOW_SIZES: Partial<Record<WindowKind, [number, number]>> = {
  debug: [980, 820],
  "chat-settings": [900, 860],
  "chat-starred": [720, 820],
  "party-manager": [680, 820],
  activity: [520, 760],
  context: [900, 800],
  "turn-detail": [960, 760],
  "chat-lorebook": [1200, 820],
  "global-lorebook": [1200, 820],
  "ui-kit": [1040, 900],
};

/** Opens a child window for one component. */
export function openWindowFor(
  kind: WindowKind,
  chatId?: number | null,
  tab?: string | null,
  extra?: Record<string, string>,
): void {
  const [width, height] = WINDOW_SIZES[kind] ?? [520, 760];
  const features = [
    "popup=yes",
    `width=${width}`,
    `height=${height}`,
    "menubar=no",
    "toolbar=no",
    "location=no",
    "status=no",
    "resizable=yes",
    "scrollbars=yes",
  ].join(",");
  window.open(routeForWindow(kind, chatId, tab, extra), `chronicles-${kind}`, features);
}
