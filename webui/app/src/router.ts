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
  | "settings";

export interface Route {
  windowKind: WindowKind | null;
  chatId: number | null;
  landing: boolean;
}

function kindOf(raw: string | null): WindowKind | null {
  switch (raw) {
    case "chat-history":
    case "last-reply":
    case "prompt-bar":
    case "party-manager":
    case "media-rail":
    case "settings":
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
  return {
    windowKind,
    chatId: validChat,
    landing: windowKind === null && validChat === null,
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

/** Child-window URL, optionally pinned to a chat. */
export function routeForWindow(kind: WindowKind, chatId?: number | null): string {
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("window", kind);
  if (chatId && chatId > 0) url.searchParams.set("chat", String(chatId));
  return url.pathname + url.search;
}

/** Opens a child window for one component. */
export function openWindowFor(kind: WindowKind, chatId?: number | null): void {
  const features = [
    "popup=yes",
    "width=520",
    "height=760",
    "menubar=no",
    "toolbar=no",
    "location=no",
    "status=no",
    "resizable=yes",
    "scrollbars=yes",
  ].join(",");
  window.open(routeForWindow(kind, chatId), `chronicles-${kind}`, features);
}
