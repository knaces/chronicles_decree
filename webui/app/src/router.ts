// URL routing: master landing/chat pages and child windows.
//
// Precedence: ?window=<component> > ?chat=<id> > ?landing=1 > landing.
// Child windows may pin a chat with &chat=<id>.

export type WindowKind =
  | "chat-history"
  | "last-reply"
  | "prompt-bar"
  | "party-manager"
  | "media-rail"
  | "settings"
  | "chat-settings"
  | "users"
  | "debug"
  | "context"
  | "chat-lorebook"
  | "global-lorebook";

export interface Route {
  windowKind: WindowKind | null;
  chatId: number | null;
  landing: boolean;
  /** Selected tab for ?window=settings deep links. */
  tab: string | null;
}

function kindOf(raw: string | null): WindowKind | null {
  switch (raw) {
    case "chat-history":
    case "last-reply":
    case "prompt-bar":
    case "party-manager":
    case "media-rail":
    case "settings":
    case "chat-settings":
    case "users":
    case "debug":
    case "context":
    case "chat-lorebook":
    case "global-lorebook":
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
  return {
    windowKind,
    chatId: validChat,
    landing: windowKind === null && validChat === null,
    tab,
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
export function routeForWindow(kind: WindowKind, chatId?: number | null, tab?: string | null): string {
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("window", kind);
  if (chatId && chatId > 0) url.searchParams.set("chat", String(chatId));
  if ((kind === "settings" || kind === "debug" || kind === "chat-settings") && tab) {
    url.searchParams.set("tab", tab);
  }
  return url.pathname + url.search;
}

const WINDOW_SIZES: Partial<Record<WindowKind, [number, number]>> = {
  debug: [980, 820],
  "chat-settings": [900, 860],
  "party-manager": [680, 820],
  context: [900, 800],
  "chat-lorebook": [1200, 820],
  "global-lorebook": [1200, 820],
};

/** Opens a child window for one component. */
export function openWindowFor(kind: WindowKind, chatId?: number | null, tab?: string | null): void {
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
  window.open(routeForWindow(kind, chatId, tab), `chronicles-${kind}`, features);
}
