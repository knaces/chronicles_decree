// The Phase 1 exit (ui-remaining-surfaces.md 13, Phase 1): a surface added with one
// definition and one component is picked up by the registry and the opener with no
// router, tab, window, popout, menu, or rail edit. Every new row lives in this test;
// no production file names the rehearsal kind.
//
// The def borrows an existing size row because `sizes.ts` is the only size table.

import { afterEach, describe, expect, it } from "vitest";
import { popoutKey } from "../host/popouts";
import { surfaceHarness } from "../test/surfaces";
import type { SurfaceHarness } from "../test/surfaces";
import { surfaceInstanceKey } from "./instances";
import { openSurface } from "./open";
import { listSurfaces, registerSurface, surfaceFor } from "./registry";
import { sizeFor } from "./sizes";
import "./index";
import type { SurfaceInstance, SurfaceKind } from "./types";

const KIND = "test-rehearsal" as SurfaceKind;
const INSTANCE: SurfaceInstance = { kind: KIND, chatId: 7 };
const KEY = "test-rehearsal@chat:7";

registerSurface({
  kind: KIND,
  title: "Rehearsal",
  hosts: ["rail-left", "window", "page", "popout"],
  defaultHost: "rail-left",
  route: true,
  popout: true,
  instance: "chat",
  ...sizeFor("party"),
  transfers: ["left", "page", "popout"],
  load: async () => ({ default: () => null }),
});

let harness: SurfaceHarness | null = null;

afterEach(() => {
  harness?.dispose();
  harness = null;
});

describe("phase 1 exit: one def plus one component", () => {
  it("appears in listSurfaces, resolves through surfaceFor, and carries one loader", async () => {
    expect(listSurfaces().map((def) => def.kind)).toContain(KIND);
    expect(surfaceFor(KIND)?.defaultHost).toBe("rail-left");
    expect(surfaceInstanceKey(INSTANCE)).toBe(KEY);

    const module = await surfaceFor(KIND)?.load();
    expect(typeof module?.default).toBe("function");
  });

  it("opens at each host it declares and yields a popout key", async () => {
    const h = surfaceHarness();
    harness = h;
    h.registerTab(KEY, KIND);

    expect(await openSurface(INSTANCE)).toBe("opened");
    expect(h.tabs.snapshot().hosts[KEY]).toBe("left");

    expect(await openSurface(INSTANCE, "window")).toBe("moved");
    expect(h.manager.snapshot().open).toEqual([KEY]);

    expect(await openSurface(INSTANCE, "page")).toBe("moved");
    expect(h.tabs.snapshot().hosts[KEY]).toBe("page");
    expect(h.manager.snapshot().open).toEqual([]);

    expect(await openSurface(INSTANCE, "window")).toBe("moved");
    expect(await openSurface(INSTANCE, "popout")).toBe("opened");
    expect(h.popoutTargets).toHaveLength(1);
    // The P1 popout key carries the chat, not the instance key (P5.1b, R-1).
    expect(popoutKey(h.popoutTargets[0])).toBe("test-rehearsal:7");
    expect(Object.keys(h.tabs.snapshot().hosts)).toEqual([KEY]);
  });
});
