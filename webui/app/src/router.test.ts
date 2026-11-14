import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRoute, routeForChat, routeForLanding, routeForWindow } from "./router";

describe("parseRoute", () => {
  it("defaults to the landing page", () => {
    expect(parseRoute("")).toEqual({ windowKind: null, chatId: null, landing: true });
  });

  it("parses a chat id", () => {
    expect(parseRoute("?chat=3")).toEqual({ windowKind: null, chatId: 3, landing: false });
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
    });
  });

  it("ignores unknown window kinds but keeps the chat", () => {
    expect(parseRoute("?window=nope").windowKind).toBeNull();
    expect(parseRoute("?window=nope&chat=2").chatId).toBe(2);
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
  });
});
