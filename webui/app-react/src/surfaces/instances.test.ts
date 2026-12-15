// The client instance grammar (ui-remaining-surfaces.md 5.2, section 6): the four
// shapes, the one serializer, and a parse that is total over user input. The key is
// tab/window identity only and never a UI-state row key (see `instances.ts`).

import { describe, expect, it } from "vitest";
import { popoutKey } from "../host/popouts";
import { isWindowRouteKind, windowKindFromPath, windowPath } from "../host/url";
import {
  parseSurfaceInstance,
  popoutTargetFor,
  surfaceInstanceFromRoute,
  surfaceInstanceKey,
  surfaceInstanceKeyFromRoute,
} from "./instances";
import { clearTab, setTab } from "./instance-tab";
import { listSurfaces, registerSurface } from "./registry";
import { sizeFor } from "./sizes";
import "./index";
import type { SurfaceDef, SurfaceInstance, SurfaceKind } from "./types";

// The `dev` row is registered by the dev entry (`dev/kitchen-sink.tsx`) in the app,
// so this file seeds the same row to cover the bare-key form (`dev`).
registerSurface({
  kind: "dev",
  title: "Kitchen sink",
  hosts: ["window"],
  defaultHost: "window",
  route: false,
  popout: false,
  instance: "transient",
  transient: true,
  ...sizeFor("dev"),
  transfers: [],
  load: async () => ({ default: () => null }),
});

/** The canonical instance of one def, by its instance rule. */
function sampleFor(def: SurfaceDef): SurfaceInstance {
  switch (def.instance) {
    case "global":
      return { kind: def.kind };
    case "chat":
      return { kind: def.kind, chatId: 12 };
    case "chat+turn":
      return { kind: def.kind, chatId: 12, turnId: 7 };
    case "transient":
      return def.kind === "dev"
        ? { kind: def.kind }
        : { kind: def.kind, chatId: 12, key: "universe#greeting" };
  }
}

describe("surfaceInstanceKey", () => {
  it("builds the four grammar shapes", () => {
    expect(surfaceInstanceKey({ kind: "party", chatId: 12 })).toBe("party@chat:12");
    expect(surfaceInstanceKey({ kind: "turn-detail", chatId: 12, turnId: 7 })).toBe(
      "turn-detail@chat:12#turn:7",
    );
    expect(surfaceInstanceKey({ kind: "settings" })).toBe("settings@global");
    expect(surfaceInstanceKey({ kind: "guided", chatId: 12, key: "universe#greeting" })).toBe(
      "guided@chat:12#universe#greeting",
    );
    expect(surfaceInstanceKey({ kind: "guided" })).toBe("guided");
    expect(surfaceInstanceKey({ kind: "dev" })).toBe("dev");
  });

  it("keeps the active tab out of the identity", () => {
    expect(surfaceInstanceKey({ kind: "chat-settings", chatId: 12, tab: "regex" })).toBe(
      "chat-settings@chat:12",
    );
  });

  it("refuses a shape its def does not allow", () => {
    expect(() => surfaceInstanceKey({ kind: "party" })).toThrow(/chat-scoped and needs a chatId/);
    expect(() => surfaceInstanceKey({ kind: "party", chatId: 12, turnId: 7 })).toThrow(
      /no turn in its instance key/,
    );
    expect(() => surfaceInstanceKey({ kind: "party", chatId: 12, key: "x" })).toThrow(
      /not transient and carries no opaque key/,
    );
    expect(() => surfaceInstanceKey({ kind: "party", chatId: 0 })).toThrow(/positive integer/);
    // A chat id string keeps the router's own alphabet (host/url.ts `isChatId`).
    expect(() => surfaceInstanceKey({ kind: "party", chatId: "not a chat id" })).toThrow(
      /chat id grammar/,
    );
    expect(() => surfaceInstanceKey({ kind: "party", chatId: "-x" })).toThrow(/chat id grammar/);
    expect(() =>
      surfaceInstanceKey({ kind: "ghost" as SurfaceKind, chatId: 1 }),
    ).toThrow(/unregistered kind/);
  });
});

describe("parseSurfaceInstance", () => {
  it("round-trips every registered kind's shape", () => {
    for (const def of listSurfaces()) {
      const instance = sampleFor(def);
      const key = surfaceInstanceKey(instance);
      expect(parseSurfaceInstance(key), key).toEqual({ ok: true, instance });
    }
  });

  it("parses the documented examples", () => {
    expect(parseSurfaceInstance("party@chat:12")).toEqual({
      ok: true,
      instance: { kind: "party", chatId: 12 },
    });
    expect(parseSurfaceInstance("turn-detail@chat:12#turn:7")).toEqual({
      ok: true,
      instance: { kind: "turn-detail", chatId: 12, turnId: 7 },
    });
    expect(parseSurfaceInstance("settings@global")).toEqual({
      ok: true,
      instance: { kind: "settings" },
    });
    expect(parseSurfaceInstance("guided@chat:12#universe#greeting")).toEqual({
      ok: true,
      instance: { kind: "guided", chatId: 12, key: "universe#greeting" },
    });
    expect(parseSurfaceInstance("guided#universe#greeting")).toEqual({
      ok: true,
      instance: { kind: "guided", key: "universe#greeting" },
    });
    expect(parseSurfaceInstance("dev")).toEqual({ ok: true, instance: { kind: "dev" } });
  });

  it("keeps a non-numeric chat id raw instead of rejecting it", () => {
    // The router accepts alphanumeric ids (`isChatId`), so the key grammar does
    // too and the scope segment is never rewritten.
    expect(parseSurfaceInstance("party@chat:abc")).toEqual({
      ok: true,
      instance: { kind: "party", chatId: "abc" },
    });
    expect(parseSurfaceInstance("party@chat:chat-42.a")).toEqual({
      ok: true,
      instance: { kind: "party", chatId: "chat-42.a" },
    });
    for (const chatId of ["abc", "chat-42.a", "0"]) {
      const key = `party@chat:${chatId}`;
      const parsed = parseSurfaceInstance(key);
      expect(parsed.ok, key).toBe(true);
      if (parsed.ok) expect(surfaceInstanceKey(parsed.instance)).toBe(key);
    }
    expect(surfaceInstanceKey({ kind: "party", chatId: "abc" })).toBe("party@chat:abc");
  });

  it("is total: bad input is a result, never a throw", () => {
    const cases: ReadonlyArray<readonly [string, "empty" | "unknown-kind" | "bad-scope" | "bad-fragment"]> = [
      ["", "empty"],
      ["ghost@chat:1", "unknown-kind"],
      ["party", "bad-scope"],
      ["party@global", "bad-scope"],
      ["party@chat:-x", "bad-scope"],
      ["party@chat:!bad", "bad-scope"],
      ["party@chat:", "bad-scope"],
      ["settings", "bad-scope"],
      ["settings@chat:1", "bad-scope"],
      ["party@chat:12#turn:7", "bad-fragment"],
      ["turn-detail@chat:12#x", "bad-fragment"],
      ["turn-detail@chat:12#turn:0", "bad-fragment"],
      ["turn-detail@chat:12#turn:7#turn:8", "bad-fragment"],
    ];
    for (const [key, reason] of cases) {
      expect(parseSurfaceInstance(key), key).toEqual({ ok: false, reason, key });
    }
  });
});

describe("route instance keys", () => {
  it("derives the popout route's instance key from kind and search", () => {
    expect(surfaceInstanceKeyFromRoute("history", { chat: "1" })).toBe("history@chat:1");
    expect(
      surfaceInstanceKeyFromRoute("turn-detail", { chat: "1", turn: "3" }),
    ).toBe("turn-detail@chat:1#turn:3");
    expect(surfaceInstanceKeyFromRoute("turn-detail", { chat: "1" })).toBe(
      "turn-detail@chat:1",
    );
    expect(surfaceInstanceKeyFromRoute("chat-settings", { chat: "1" })).toBe(
      "chat-settings@chat:1",
    );
    expect(surfaceInstanceKeyFromRoute("settings", {})).toBe("settings@global");
  });

  it("omits an invalid turn and refuses a missing chat or unroutable kind", () => {
    expect(surfaceInstanceKeyFromRoute("turn-detail", { chat: "1", turn: "0" })).toBe(
      "turn-detail@chat:1",
    );
    expect(surfaceInstanceKeyFromRoute("history", {})).toBeUndefined();
    expect(surfaceInstanceFromRoute("party", { chat: "bad id" })).toBeUndefined();
    expect(surfaceInstanceKeyFromRoute("guided", { chat: "1" })).toBeUndefined();
    expect(surfaceInstanceKeyFromRoute("ghost" as SurfaceKind, { chat: "1" })).toBeUndefined();
  });
});

describe("popoutTargetFor", () => {
  it("projects chat and turn from the one key parser", () => {
    expect(popoutTargetFor("party@chat:12")).toEqual({ kind: "party", chatId: 12 });
    expect(popoutTargetFor("turn-detail@chat:12#turn:7")).toEqual({
      kind: "turn-detail",
      chatId: 12,
      turn: 7,
    });
    expect(popoutTargetFor("settings@global")).toEqual({ kind: "settings" });
  });

  it("round-trips through the popout route the child rebuilds its key from", () => {
    for (const key of ["party@chat:12", "turn-detail@chat:12#turn:7", "party@chat:abc"]) {
      const target = popoutTargetFor(key);
      expect(target, key).toBeDefined();
      if (target === undefined) continue;
      const url = new URL(windowPath("react", target.kind, {
        chat: target.chatId,
        tab: target.tab,
        turn: target.turn,
      }), "https://host.test");
      expect(isWindowRouteKind(windowKindFromPath(url.pathname, "react") ?? "")).toBe(true);
      // The popout document rebuilds the master's popout key from its own URL.
      const rebuilt = popoutKey({
        kind: windowKindFromPath(url.pathname, "react") ?? "",
        chatId: url.searchParams.get("chat") ?? undefined,
        tab: url.searchParams.get("tab") ?? undefined,
        turn: url.searchParams.get("turn") ?? undefined,
      });
      expect(rebuilt).toBe(popoutKey(target));
    }
  });

  it("yields no target for a route: false or non-poppable kind", () => {
    expect(popoutTargetFor("guided")).toBeUndefined();
    expect(popoutTargetFor("ghost@chat:1")).toBeUndefined();
    expect(popoutTargetFor("not a key")).toBeUndefined();
  });

  it("projects the instance's active tab without touching the key", () => {
    const key = "chat-settings@chat:12";
    expect(popoutTargetFor(key)).toEqual({ kind: "chat-settings", chatId: 12 });
    setTab(key, "regex");
    try {
      const target = popoutTargetFor(key);
      expect(target).toEqual({ kind: "chat-settings", chatId: 12, tab: "regex" });
      // The key grammar is unchanged: one window per chat, the tab is a search param.
      expect(surfaceInstanceKey({ kind: "chat-settings", chatId: 12, tab: "regex" })).toBe(key);
      // The popout name and URL both carry it, and the child rebuilds the same key.
      expect(popoutKey(target ?? { kind: "chat-settings" })).toBe("chat-settings:12:regex");
      if (target === undefined) return;
      const url = new URL(
        windowPath("react", target.kind, { chat: target.chatId, tab: target.tab }),
        "https://host.test",
      );
      expect(url.searchParams.get("tab")).toBe("regex");
      expect(
        popoutKey({
          kind: windowKindFromPath(url.pathname, "react") ?? "",
          chatId: url.searchParams.get("chat") ?? undefined,
          tab: url.searchParams.get("tab") ?? undefined,
        }),
      ).toBe(popoutKey(target));
      // Only the tab-bearing instance gains it; a sibling key stays bare.
      expect(popoutTargetFor("party@chat:12")).toEqual({ kind: "party", chatId: 12 });
    } finally {
      clearTab(key);
    }
  });
});
