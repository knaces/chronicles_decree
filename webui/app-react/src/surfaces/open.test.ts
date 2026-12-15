// The one opener (ui-remaining-surfaces.md 5.2/5.3, "No direct openWindowFor-style
// call"): a host the def does not declare is refused, a repeat focuses one host, a
// host change moves (never clones), and a popout request produces the instance's
// popout key through the document port. Assertions read the real tab and window
// seams from `src/test/surfaces.ts`, not mocks of them.

import { afterEach, describe, expect, it } from "vitest";
import { popoutKey } from "../host/popouts";
import { clearTabGuards, registerDirtyPredicate } from "../shell/tabs/dirty-guard";
import { surfaceHarness } from "../test/surfaces";
import type { SurfaceHarness } from "../test/surfaces";
import { clearTab, peekTab } from "./instance-tab";
import { adoptSurfaceTabs, openSurface } from "./open";
import "./index";
import type { SurfaceKind } from "./types";

const PARTY_KEY = "party@chat:12";
const SETTINGS_KEY = "chat-settings@chat:12";

let harness: SurfaceHarness | null = null;

function setup(): SurfaceHarness {
  harness = surfaceHarness();
  return harness;
}

afterEach(() => {
  harness?.dispose();
  harness = null;
  clearTab(SETTINGS_KEY);
  clearTabGuards(SETTINGS_KEY);
});

describe("openSurface", () => {
  it("opens a rail surface at its default host and writes no window", async () => {
    const h = setup();
    h.registerTab(PARTY_KEY, "party");
    expect(await openSurface({ kind: "party", chatId: 12 })).toBe("opened");
    expect(h.tabs.snapshot().hosts[PARTY_KEY]).toBe("left");
    expect(h.tabs.snapshot().rails.left.order).toEqual([PARTY_KEY]);
    expect(h.manager.snapshot().open).toEqual([]);
  });

  it("focuses one host when the same instance opens twice", async () => {
    const h = setup();
    h.registerTab(PARTY_KEY, "party");
    await openSurface({ kind: "party", chatId: 12 });
    expect(await openSurface({ kind: "party", chatId: 12 })).toBe("focused");
    expect(h.tabs.snapshot().rails.left.order).toEqual([PARTY_KEY]);

    expect(await openSurface({ kind: "party", chatId: 12 }, "window")).toBe("moved");
    expect(await openSurface({ kind: "party", chatId: 12 }, "window")).toBe("focused");
    expect(h.manager.snapshot().open).toEqual([PARTY_KEY]);
    expect(h.tabs.snapshot().rails.left.order).toEqual([]);
  });

  it("moves between hosts with one tab record, never a clone", async () => {
    const h = setup();
    h.registerTab(PARTY_KEY, "party");
    await openSurface({ kind: "party", chatId: 12 });

    expect(await openSurface({ kind: "party", chatId: 12 }, "window")).toBe("moved");
    expect(h.tabs.snapshot().hosts[PARTY_KEY]).toBe("window");
    expect(h.manager.snapshot().open).toEqual([PARTY_KEY]);

    // Back to the rail: the manager's dock path moves the tab and drops the record.
    expect(await openSurface({ kind: "party", chatId: 12 }, "rail-left")).toBe("moved");
    expect(h.tabs.snapshot().hosts[PARTY_KEY]).toBe("left");
    expect(h.manager.snapshot().open).toEqual([]);
    expect(Object.keys(h.tabs.snapshot().hosts)).toEqual([PARTY_KEY]);
  });

  it("opens the page-hosted row at the page host", async () => {
    const h = setup();
    h.registerTab("settings@global", "settings");
    expect(await openSurface({ kind: "settings" })).toBe("opened");
    expect(h.tabs.snapshot().hosts["settings@global"]).toBe("page");
    expect(h.manager.snapshot().open).toEqual([]);
  });

  it("pops out at the declared host and projects the P1 popout key", async () => {
    const h = setup();
    h.registerTab(PARTY_KEY, "party");
    await openSurface({ kind: "party", chatId: 12 }, "window");

    expect(await openSurface({ kind: "party", chatId: 12 }, "popout")).toBe("opened");
    expect(h.popoutTargets).toHaveLength(1);
    // The target is the instance's projection (`popoutTargetFor`), not the key.
    expect(h.popoutTargets[0]).toEqual({ kind: "party", chatId: 12 });
    expect(popoutKey(h.popoutTargets[0])).toBe("party:12");
    expect(h.manager.snapshot().host[PARTY_KEY]).toBe("popout");
  });

  it("keeps a transient kind in-app and out of the persisted row", async () => {
    const h = setup();
    h.registerTab("guided", "guided");
    expect(await openSurface({ kind: "guided" })).toBe("opened");
    expect(h.manager.snapshot()).toEqual({ open: ["guided"], host: { guided: "window" } });
    expect(h.windows.getState().value).toEqual({ open: [], host: {} });
  });

  it("refuses a host or a popout the def does not declare", async () => {
    const h = setup();
    h.registerTab("guided", "guided");
    expect(await openSurface({ kind: "guided" }, "rail-left")).toBe("rejected");
    expect(await openSurface({ kind: "guided" }, "popout")).toBe("rejected");
    expect(h.tabs.snapshot().hosts).toEqual({});
    expect(h.manager.snapshot().open).toEqual([]);
    expect(h.popoutTargets).toEqual([]);
  });

  it("reports an unknown kind, and unavailable with no published document port", async () => {
    const h = setup();
    expect(await openSurface({ kind: "ghost" as SurfaceKind })).toBe("unknown");

    h.dispose();
    expect(await openSurface({ kind: "party", chatId: 12 })).toBe("unavailable");
  });

  it("records the requested tab before the open and keeps the key tab-free", async () => {
    const h = setup();
    expect(await openSurface({ kind: "chat-settings", chatId: 12, tab: "regex" }, "window")).toBe(
      "opened",
    );
    expect(peekTab(SETTINGS_KEY)).toBe("regex");
    expect(h.manager.snapshot().open).toEqual([SETTINGS_KEY]);

    // The same instance focused from another caller: an absent tab keeps the one
    // the surface already has, and a new tab records without a second window.
    expect(await openSurface({ kind: "chat-settings", chatId: 12 }, "window")).toBe("focused");
    expect(peekTab(SETTINGS_KEY)).toBe("regex");
    expect(await openSurface({ kind: "chat-settings", chatId: 12, tab: "party" }, "window")).toBe(
      "focused",
    );
    expect(peekTab(SETTINGS_KEY)).toBe("party");
    expect(h.manager.snapshot().open).toEqual([SETTINGS_KEY]);
  });

  it("carries the recorded tab into the popout target", async () => {
    const h = setup();
    await openSurface({ kind: "chat-settings", chatId: 12, tab: "images" }, "window");
    expect(await openSurface({ kind: "chat-settings", chatId: 12 }, "popout")).toBe("opened");
    expect(h.popoutTargets).toHaveLength(1);
    expect(h.popoutTargets[0]).toEqual({
      kind: "chat-settings",
      chatId: 12,
      tab: "images",
    });
    expect(popoutKey(h.popoutTargets[0])).toBe("chat-settings:12:images");
  });

  it("refuses the popout while the instance holds a dirty draft, and writes nothing", async () => {
    const h = setup();
    const release = registerDirtyPredicate(SETTINGS_KEY, () => true);
    try {
      expect(
        await openSurface({ kind: "chat-settings", chatId: 12, tab: "regex" }, "popout"),
      ).toBe("rejected");
    } finally {
      release();
    }
    // No popout, no host record, and no tab seed: the guard runs first.
    expect(h.popoutTargets).toEqual([]);
    expect(h.tabs.snapshot().hosts).toEqual({});
    expect(peekTab(SETTINGS_KEY)).toBeUndefined();

    // A clean instance pops out normally afterwards.
    expect(await openSurface({ kind: "chat-settings", chatId: 12, tab: "regex" }, "popout")).toBe(
      "opened",
    );
    expect(h.popoutTargets).toHaveLength(1);
    expect(h.manager.snapshot().host[SETTINGS_KEY]).toBe("popout");
  });

  it("keeps the in-app window open path free of the popout guard", async () => {
    const h = setup();
    const release = registerDirtyPredicate(SETTINGS_KEY, () => true);
    try {
      expect(await openSurface({ kind: "chat-settings", chatId: 12, tab: "general" }, "window")).toBe(
        "opened",
      );
    } finally {
      release();
    }
    expect(h.manager.snapshot().open).toEqual([SETTINGS_KEY]);
    expect(h.popoutTargets).toEqual([]);
  });
});

describe("surface -> tab bridge", () => {
  it("registers the instance's tab def on first open, exactly once", async () => {
    const h = setup();
    expect(await openSurface({ kind: "party", chatId: 12 })).toBe("opened");

    const def = h.tabs.def(PARTY_KEY);
    expect(def).toBeDefined();
    expect(def?.kind).toBe("party");
    expect(def?.title).toBe("Party");
    expect(def?.defaultHost).toBe("left");
    expect(def?.defaultSize).toEqual({ width: 420, height: 640 });

    expect(await openSurface({ kind: "party", chatId: 12 })).toBe("focused");
    // Re-opening focuses the one host and never re-registers.
    expect(h.tabs.def(PARTY_KEY)).toBe(def);
    expect(h.tabs.defs().filter((entry) => entry.id === PARTY_KEY)).toHaveLength(1);
  });

  it("keeps one tab record while the instance moves across hosts", async () => {
    const h = setup();
    await openSurface({ kind: "party", chatId: 12 });
    const def = h.tabs.def(PARTY_KEY);

    expect(await openSurface({ kind: "party", chatId: 12 }, "window")).toBe("moved");
    expect(h.tabs.def(PARTY_KEY)).toBe(def);
    expect(Object.keys(h.tabs.snapshot().hosts)).toEqual([PARTY_KEY]);

    expect(await openSurface({ kind: "party", chatId: 12 }, "rail-left")).toBe("moved");
    expect(h.tabs.def(PARTY_KEY)).toBe(def);
    expect(Object.keys(h.tabs.snapshot().hosts)).toEqual([PARTY_KEY]);
  });

  it("adopts a persisted key with no openSurface call and drops it when it leaves", async () => {
    const h = setup();
    adoptSurfaceTabs(h.tabs, [PARTY_KEY]);
    expect(h.tabs.def(PARTY_KEY)?.kind).toBe("party");

    // Nothing hosts it: the next reconciliation removes the def, so a closed
    // instance never lingers in the rail's tab picker.
    adoptSurfaceTabs(h.tabs);
    expect(h.tabs.def(PARTY_KEY)).toBeUndefined();
  });

  it("leaves a def another owner registered and drops its own on window close", async () => {
    const h = setup();
    h.registerTab("guided:scenario:Ashfall", "guided");
    adoptSurfaceTabs(h.tabs);
    expect(h.tabs.def("guided:scenario:Ashfall")).toBeDefined();

    await openSurface({ kind: "party", chatId: 12 }, "window");
    expect(h.tabs.def(PARTY_KEY)).toBeDefined();
    await h.manager.close(PARTY_KEY);
    expect(h.tabs.def(PARTY_KEY)).toBeUndefined();
    expect(h.tabs.def("guided:scenario:Ashfall")).toBeDefined();
  });
});
