import { describe, expect, it } from "vitest";
import {
  LIBRARY_ROUTE_KINDS,
  SETTINGS_ROUTE_TABS,
  canWriteHistory,
  chatIdFromPath,
  chatIdFromRoute,
  chatPath,
  isChatId,
  isLibraryRouteKind,
  isPopoutPath,
  isSettingsRouteTab,
  isWindowRouteKind,
  legacyWindowTarget,
  libraryPath,
  normalizeLegacyRoute,
  routeTargetPath,
  settingsPath,
  uiBasePath,
  windowKindFromPath,
  windowPath,
  windowPathFor,
} from "./url";
import type { LegacyWindowParams } from "./url";
import { settingsTabIds } from "../settings/tab-map";

/** `legacyWindowTarget` as a rendered path; throws when a value does not map. */
function legacy(value: string, params: LegacyWindowParams = {}): string {
  const target = legacyWindowTarget(value, params);
  if (target === null) throw new Error(`legacyWindowTarget(${value}) did not map`);
  return routeTargetPath(target);
}

describe("path builders", () => {
  it("builds the grammar from ui-host.md section 7", () => {
    expect(uiBasePath("react")).toBe("/react");
    expect(chatPath("react", 5)).toBe("/react/chat/5");
    expect(chatPath("react", "abc")).toBe("/react/chat/abc");
    expect(windowPath("react", "party")).toBe("/react/window/party");
    expect(windowPath("react", "party", { chat: 5 })).toBe("/react/window/party?chat=5");
    expect(windowPath("react", "party", { chat: 5, tab: "log" })).toBe("/react/window/party?chat=5&tab=log");
    expect(windowPath("react", "party", { chat: 5, turn: "3" })).toBe("/react/window/party?chat=5&turn=3");
    expect(settingsPath("react", "theme")).toBe("/react/settings/theme");
    expect(libraryPath("react", "lore")).toBe("/react/library/lore");
  });
});

describe("route targets", () => {
  it("builds a basepath-free window target", () => {
    expect(windowPathFor("party")).toEqual({ path: "/window/party" });
    expect(windowPathFor("party", 5)).toEqual({ path: "/window/party", search: { chat: "5" } });
    expect(windowPathFor("party", "")).toEqual({ path: "/window/party" });
  });

  it("renders a target as pathname plus search", () => {
    expect(routeTargetPath({ path: "/window/party" })).toBe("/window/party");
    expect(routeTargetPath({ path: "/window/party", search: { chat: "5", tab: "log" } })).toBe(
      "/window/party?chat=5&tab=log",
    );
  });
});

describe("popout history ownership", () => {
  it("flags only /<ui>/window/... as popout paths", () => {
    expect(isPopoutPath("/react/window/party", "react")).toBe(true);
    expect(isPopoutPath("/react/window/party/x", "react")).toBe(true);
    expect(isPopoutPath("/react/chat/5", "react")).toBe(false);
    expect(isPopoutPath("/react/", "react")).toBe(false);
    expect(isPopoutPath("/other/window/party", "react")).toBe(false);
  });

  it("keeps canWriteHistory the inverse of isPopoutPath", () => {
    expect(canWriteHistory("/react/chat/5", "react")).toBe(true);
    expect(canWriteHistory("/react/window/party", "react")).toBe(false);
  });

  it("reads the window kind out of the popout pathname", () => {
    expect(windowKindFromPath("/react/window/party", "react")).toBe("party");
    expect(windowKindFromPath("/react/window/party/extra", "react")).toBe("party");
    expect(windowKindFromPath("/react/window/party%2Dx", "react")).toBe("party-x");
    expect(windowKindFromPath("/react/window/", "react")).toBeNull();
    expect(windowKindFromPath("/react/chat/5", "react")).toBeNull();
    expect(windowKindFromPath("/other/window/party", "react")).toBeNull();
  });
});

describe("chat id grammar", () => {
  it("accepts the ids boot scopes and the chat route both allow", () => {
    expect(isChatId("5")).toBe(true);
    expect(isChatId("a.b_c-1")).toBe(true);
    expect(isChatId("")).toBe(false);
    expect(isChatId("-leading")).toBe(false);
    expect(isChatId("bad id")).toBe(false);
    expect(isChatId("x".repeat(65))).toBe(false);
  });

  it("reads the id out of the chat pathname only", () => {
    expect(chatIdFromPath("/react/chat/5", "react")).toBe("5");
    expect(chatIdFromPath("/react/chat/a%2Db", "react")).toBe("a-b");
    expect(chatIdFromPath("/react/chat/5/extra", "react")).toBe("5");
    expect(chatIdFromPath("/react/chat/bad!id", "react")).toBeNull();
    expect(chatIdFromPath("/react/chat/%E0%A4%A", "react")).toBeNull();
    expect(chatIdFromPath("/react/settings/5", "react")).toBeNull();
    expect(chatIdFromPath("/other/chat/5", "react")).toBeNull();
    expect(chatIdFromPath("/reactx/chat/5", "react")).toBeNull();
  });

  it("reads the same id from the router-space path", () => {
    expect(chatIdFromRoute("/chat/5")).toBe("5");
    expect(chatIdFromRoute("/chat/5/extra")).toBe("5");
    expect(chatIdFromRoute("/settings/5")).toBeNull();
    expect(chatIdFromRoute("/")).toBeNull();
    // One grammar: the absolute reader is this one plus the base segment.
    expect(chatIdFromRoute("/chat/5")).toBe(chatIdFromPath("/react/chat/5", "react"));
  });
});

describe("route-kind validators", () => {
  it("accepts only the library kinds", () => {
    expect(LIBRARY_ROUTE_KINDS.every((kind) => isLibraryRouteKind(kind))).toBe(true);
    for (const value of ["lore", "universes ", "", "Settings"]) {
      expect(isLibraryRouteKind(value), value).toBe(false);
    }
  });

  it("accepts only the settings ids the map covers", () => {
    // The metadata map is the row owner; the grammar list is the id owner, and
    // the two must name the same set (a missing row is a dead nav entry).
    expect([...settingsTabIds()].sort()).toEqual([...SETTINGS_ROUTE_TABS].sort());
    for (const id of SETTINGS_ROUTE_TABS) expect(isSettingsRouteTab(id)).toBe(true);
    for (const value of ["bogus", "", "Chat-Config"]) {
      expect(isSettingsRouteTab(value), value).toBe(false);
    }
  });

  it("accepts the current window kinds only", () => {
    for (const kind of [
      "party",
      "lore",
      "queue",
      "notifications",
      "media",
      "history",
      "turn-detail",
      "context",
      "starred",
      "lorebook",
      "chat-settings",
      "settings",
      "guided",
    ]) {
      expect(isWindowRouteKind(kind), kind).toBe(true);
    }
    for (const value of ["nope", "", "Party", "guarded"]) {
      expect(isWindowRouteKind(value), value).toBe(false);
    }
  });
});

describe("legacyWindowTarget", () => {
  /** The nine chat-scoped rows: the chat always rides into the target query. */
  const CHAT_SCOPED: ReadonlyArray<readonly [string, string]> = [
    ["chat-history", "/window/history?chat=5"],
    ["party-manager", "/window/party?chat=5"],
    ["media-rail", "/window/media?chat=5"],
    ["activity", "/window/notifications?chat=5"],
    ["context", "/window/context?chat=5"],
    ["chat-starred", "/window/starred?chat=5"],
    ["chat-lorebook", "/window/lorebook?chat=5"],
    ["turn-detail", "/window/turn-detail?chat=5"],
    ["chat-settings", "/window/chat-settings?chat=5&tab=general"],
  ];

  /** The three global rows: a chat on the legacy url is not carried. */
  const GLOBAL: ReadonlyArray<readonly [string, string]> = [
    ["settings", "/window/settings?tab=chat-config"],
    ["debug", "/window/settings?tab=debug"],
    ["global-lorebook", "/library/lorebook"],
  ];

  it("maps all 13 legacy values", () => {
    expect(CHAT_SCOPED.length + GLOBAL.length + 1).toBe(13);
    for (const [value, expected] of CHAT_SCOPED) {
      expect(legacy(value, { chat: "5" }), value).toBe(expected);
    }
    for (const [value, expected] of GLOBAL) {
      expect(legacy(value, { chat: "5" }), value).toBe(expected);
    }
    expect(legacy("ui-kit", { dev: true })).toBe("/dev/kitchen-sink");
  });

  it("maps the dev kitchen sink only in a dev build", () => {
    expect(legacyWindowTarget("ui-kit", { dev: true })).toEqual({ path: "/dev/kitchen-sink" });
    expect(legacyWindowTarget("ui-kit", { dev: false })).toBeNull();
    expect(legacyWindowTarget("ui-kit")).toBeNull();
  });

  it("drops an unknown value and keeps the current kind names", () => {
    expect(legacyWindowTarget("nope")).toBeNull();
    expect(legacyWindowTarget("nope", { chat: "5" })).toBeNull();
    expect(legacy("party", { chat: "5" })).toBe("/window/party?chat=5");
  });

  it("parses turn only for turn-detail and only when it is a number", () => {
    expect(legacy("turn-detail", { chat: "5", turn: "3" })).toBe("/window/turn-detail?chat=5&turn=3");
    expect(legacy("turn-detail", { chat: "5", turn: "x" })).toBe("/window/turn-detail?chat=5");
    // A stray turn on another kind is never carried.
    expect(legacy("chat-history", { chat: "5", turn: "3" })).toBe("/window/history?chat=5");
  });

  it("maps the legacy chat-settings tabs and defaults the rest", () => {
    expect(legacy("chat-settings", { chat: "5", tab: "party" })).toBe(
      "/window/chat-settings?chat=5&tab=party",
    );
    expect(legacy("chat-settings", { chat: "5", tab: "bogus" })).toBe(
      "/window/chat-settings?chat=5&tab=general",
    );
  });

  it("maps the legacy settings tabs through the P4A table", () => {
    const tabOf = (tab: string | null): string | undefined =>
      legacyWindowTarget("settings", { tab })?.search?.tab;
    expect(tabOf("appearance")).toBe("chat-config");
    expect(tabOf("history")).toBe("chat-config");
    expect(tabOf("generation")).toBe("connections");
    expect(tabOf("defaults")).toBe("connection-roles");
    expect(tabOf("users")).toBe("users");
    expect(tabOf("bogus")).toBe("chat-config");
    expect(tabOf(null)).toBe("chat-config");
  });

  it("drops a chat id the legacy grammar rejects", () => {
    expect(legacyWindowTarget("chat-history", { chat: "bad id" })).toEqual({ path: "/window/history" });
    expect(legacyWindowTarget("chat-history", { chat: null })).toEqual({ path: "/window/history" });
  });
});

function normalize(path: string, uiId = "react", dev = false): string | null {
  return normalizeLegacyRoute(new URL(path, "https://host.test"), uiId, { dev });
}

describe("normalizeLegacyRoute", () => {
  it("rewrites ?chat=<id> into the chat route", () => {
    expect(normalize("/react/?chat=5")).toBe("/react/chat/5");
    expect(normalize("/react?chat=5")).toBe("/react/chat/5");
  });

  it("rewrites ?landing=1 to the ui root", () => {
    expect(normalize("/react/?landing=1")).toBe("/react/");
  });

  it("maps a legacy ?window= value to its destination", () => {
    expect(normalize("/react/?window=party-manager")).toBe("/react/window/party");
    expect(normalize("/react/?window=party-manager&chat=5")).toBe("/react/window/party?chat=5");
    expect(normalize("/react/chat/5?window=chat-history")).toBe("/react/window/history?chat=5");
    expect(normalize("/react/?window=turn-detail&chat=5&turn=3")).toBe(
      "/react/window/turn-detail?chat=5&turn=3",
    );
    expect(normalize("/react/?window=chat-settings&chat=5&tab=party")).toBe(
      "/react/window/chat-settings?chat=5&tab=party",
    );
    expect(normalize("/react/?window=debug")).toBe("/react/window/settings?tab=debug");
    expect(normalize("/react/?window=global-lorebook&chat=5")).toBe("/react/library/lorebook");
  });

  it("maps a current kind name, so ?window=party keeps its chat", () => {
    expect(normalize("/react/?window=party")).toBe("/react/window/party");
    expect(normalize("/react/?window=party&chat=5")).toBe("/react/window/party?chat=5");
  });

  it("maps the dev kitchen sink only when the build has one", () => {
    expect(normalize("/react/?window=ui-kit", "react", true)).toBe("/react/dev/kitchen-sink");
    expect(normalize("/react/?window=ui-kit")).toBe("/react/");
  });

  it("drops an unknown window and still normalizes the chat", () => {
    expect(normalize("/react/?window=nope")).toBe("/react/");
    expect(normalize("/react/?window=nope&chat=5")).toBe("/react/chat/5");
  });

  it("strips every legacy param from the surviving search", () => {
    expect(normalize("/react/?chat=5&tab=log")).toBe("/react/chat/5");
    expect(normalize("/react/chat/5?turn=2&window=party")).toBe("/react/window/party?chat=5");
    expect(normalize("/react/?chat=bad!id")).toBe("/react/");
  });

  it("preserves unknown params", () => {
    expect(normalize("/react/?window=party&sort=name")).toBe("/react/window/party?sort=name");
    expect(normalize("/react/?chat=5&debug=1")).toBe("/react/chat/5?debug=1");
  });

  it("returns null when the url is already normalized", () => {
    expect(normalize("/react/chat/5")).toBeNull();
    expect(normalize("/react/")).toBeNull();
    expect(normalize("/react/settings/theme")).toBeNull();
  });

  it("returns null for paths outside the ui segment", () => {
    expect(normalize("/other/?chat=5")).toBeNull();
    expect(normalize("/?chat=5")).toBeNull();
  });

  it("leaves popout, settings, and library paths byte identical", () => {
    // A popout keeps `?chat=`, `?tab=`, and `?turn=` in its own URL: rewriting
    // it would land the popout window on the chat route.
    expect(normalize("/react/window/party?chat=5&tab=log&turn=3")).toBeNull();
    expect(normalize("/react/window/party?chat=5")).toBeNull();
    expect(normalize("/react/window/party?window=party")).toBeNull();
    expect(normalize("/react/settings/chat-config?tab=history")).toBeNull();
    expect(normalize("/react/settings/chat-config?chat=5")).toBeNull();
    expect(normalize("/react/library/lore?chat=5")).toBeNull();
  });

  it("still rewrites the old root and chat query routes", () => {
    expect(normalize("/react/?chat=5")).toBe("/react/chat/5");
    expect(normalize("/react/chat/5?chat=7")).toBe("/react/chat/7");
    // An invalid value is stripped from the chat route, never relocated.
    expect(normalize("/react/chat/5?chat=bad!id")).toBe("/react/chat/5");
  });

  it("is idempotent", () => {
    const once = normalize("/react/?chat=5&window=party&debug=1");
    expect(once).toBe("/react/window/party?chat=5&debug=1");
    expect(normalize(once as string)).toBeNull();

    const chatOnce = normalize("/react/chat/5?chat=7");
    expect(chatOnce).toBe("/react/chat/7");
    expect(normalize(chatOnce as string)).toBeNull();
    // A popout is already final: the second call sees the same url.
    expect(normalize("/react/window/party?chat=5&tab=log&turn=3")).toBeNull();
    expect(normalize("/react/window/party?chat=5&tab=log&turn=3")).toBeNull();
  });
});
