// URL routing: master landing/chat pages and child windows.
//
// Precedence: ?window=<component> > ?chat=<id> > ?landing=1 > landing.
// Child windows may pin a chat with &chat=<id>.

export type WindowKind =
  | "chat-history"
  | "party-manager"
  | "media-rail"
  | "activity"
  | "settings"
  | "chat-settings"
  | "chat-state"
  | "debug"
  | "context"
  | "turn-detail"
  | "chat-lorebook"
  | "global-lorebook"
  | "ui-kit";

export interface Route {
  windowKind: WindowKind | null;
  chatId: number | null;
  landing: boolean;
  /** Selected tab for ?window=settings deep links. */
  tab: string | null;
  /** Turn ID for ?window=turn-detail. */
  turnId: number | null;
  /** Draft key for ?window=turn-detail (transient draft details). */
  draftKey: string | null;
}

function kindOf(raw: string | null): WindowKind | null {
  switch (raw) {
    case "chat-history":
    case "party-manager":
    case "media-rail":
    case "activity":
    case "settings":
    case "chat-settings":
    case "chat-state":
    case "debug":
    case "context":
    case "turn-detail":
    case "chat-lorebook":
    case "global-lorebook":
    case "ui-kit":
      return raw;
    default:
      return null;
  }
}

/** Parses a URL query into a route. */
export function parseRoute(search: string = location.search): Route {
  const params = new URLSearchParams(search);
  const windowKind = kindOf(params.get("window"));
  const chatRaw = params.get("chat");
  const chatId = chatRaw ? Number(chatRaw) : NaN;
  const validChat = Number.isInteger(chatId) && chatId > 0 ? chatId : null;
  const tab =
    windowKind === "settings" || windowKind === "debug" || windowKind === "chat-settings"
      ? (params.get("tab") ?? "").trim() || null
      : null;
  const turnRaw = params.get("turn");
  const turnNumber = turnRaw ? Number(turnRaw) : NaN;
  const turnId =
    windowKind === "turn-detail" && Number.isInteger(turnNumber) && turnNumber > 0
      ? turnNumber
      : null;
  const draftKey =
    windowKind === "turn-detail" ? (params.get("draft") ?? "").trim() || null : null;
  return {
    windowKind,
    chatId: validChat,
    landing: windowKind === null && validChat === null,
    tab,
    turnId,
    draftKey,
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
  if ((kind === "settings" || kind === "debug" || kind === "chat-settings") && tab) {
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
  "chat-state": [720, 820],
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
