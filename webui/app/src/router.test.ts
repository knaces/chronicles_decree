import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WINDOW_KINDS,
  isWindowKind,
  parseRoute,
  routeForChat,
  routeForLanding,
  routeForWindow,
  windowTakesTab,
} from "./router";

describe("parseRoute", () => {
  it("defaults to the landing page", () => {
    expect(parseRoute("")).toEqual({ windowKind: null, chatId: null, landing: true, tab: null, turnId: null, draftKey: null });
  });

  it("parses a chat id", () => {
    expect(parseRoute("?chat=3")).toEqual({ windowKind: null, chatId: 3, landing: false, tab: null, turnId: null, draftKey: null });
  });

  it("rejects invalid chat ids", () => {
    for (const raw of ["abc", "0", "-2", "1.5", ""]) {
      expect(parseRoute(`?chat=${raw}`).chatId).toBeNull();
    }
  });

  it("prefers a child window over a chat", () => {
    expect(parseRoute("?window=chat-history&chat=4")).toEqual({
      windowKind: "chat-history",
      chatId: 4,
      landing: false,
      tab: null,
      turnId: null,
      draftKey: null,
    });
  });

  it("parses a settings deep-link tab", () => {
    expect(parseRoute("?window=settings&tab=images").tab).toBe("images");
    expect(parseRoute("?window=settings").tab).toBeNull();
    // Debug/chat-settings windows accept their own tab; other windows ignore it.
    expect(parseRoute("?window=debug&tab=terminal").tab).toBe("terminal");
    expect(parseRoute("?window=chat-settings&tab=history").tab).toBe("history");
    expect(parseRoute("?window=chat-history&tab=terminal").tab).toBeNull();
  });

  it("parses debug, context, and lorebook child windows", () => {
    expect(parseRoute("?window=debug&chat=4").windowKind).toBe("debug");
    expect(parseRoute("?window=context&chat=4").windowKind).toBe("context");
    expect(parseRoute("?window=chat-starred&chat=4").windowKind).toBe("chat-starred");
    expect(parseRoute("?window=turn-detail&chat=4&turn=12").windowKind).toBe("turn-detail");
    expect(parseRoute("?window=turn-detail&chat=4&turn=12").turnId).toBe(12);
    expect(parseRoute("?window=turn-detail&chat=4&turn=abc").turnId).toBeNull();
    expect(parseRoute("?window=turn-detail&chat=4&draft=draft-1").draftKey).toBe("draft-1");
    expect(parseRoute("?window=turn-detail&chat=4&draft=").draftKey).toBeNull();
    expect(parseRoute("?window=chat-lorebook&chat=4").windowKind).toBe("chat-lorebook");
    expect(parseRoute("?window=global-lorebook").windowKind).toBe("global-lorebook");
    expect(parseRoute("?window=global-lorebook").chatId).toBeNull();
  });

  it("ignores unknown window kinds but keeps the chat", () => {
    expect(parseRoute("?window=nope").windowKind).toBeNull();
    expect(parseRoute("?window=nope&chat=2").chatId).toBe(2);
  });

  it("knows every listed kind and which ones take a tab", () => {
    for (const kind of WINDOW_KINDS) {
      expect(isWindowKind(kind)).toBe(true);
      expect(parseRoute(`?window=${kind}`).windowKind).toBe(kind);
    }
    expect(isWindowKind("nope")).toBe(false);
    expect(isWindowKind(null)).toBe(false);
    expect(WINDOW_KINDS.filter((kind) => windowTakesTab(kind))).toEqual([
      "settings",
      "chat-settings",
      "debug",
    ]);
  });

  it("treats landing=1 as the landing page", () => {
    expect(parseRoute("?landing=1").landing).toBe(true);
  });
});

describe("route builders", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { href: "http://localhost:8080/default/" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds a chat route", () => {
    expect(routeForChat(5)).toBe("/default/?chat=5");
  });

  it("builds the landing route and drops chat/landing/window", () => {
    vi.stubGlobal("location", {
      href: "http://localhost:8080/default/?landing=1&chat=5&window=chat-history",
    });
    expect(routeForLanding()).toBe("/default/");
  });

  it("builds a pinned child-window route", () => {
    expect(routeForWindow("party-manager", 7)).toBe("/default/?window=party-manager&chat=7");
    expect(routeForWindow("settings")).toBe("/default/?window=settings");
    expect(routeForWindow("settings", null, "history")).toBe("/default/?window=settings&tab=history");
    expect(routeForWindow("debug", 7)).toBe("/default/?window=debug&chat=7");
    expect(routeForWindow("debug", 7, "terminal")).toBe("/default/?window=debug&chat=7&tab=terminal");
    expect(routeForWindow("chat-settings", 7, "history")).toBe(
      "/default/?window=chat-settings&chat=7&tab=history",
    );
    expect(routeForWindow("chat-settings", 7)).toBe("/default/?window=chat-settings&chat=7");
    expect(routeForWindow("context", 7)).toBe("/default/?window=context&chat=7");
    expect(routeForWindow("chat-lorebook", 7)).toBe("/default/?window=chat-lorebook&chat=7");
    expect(routeForWindow("global-lorebook")).toBe("/default/?window=global-lorebook");
  });
});
