import { describe, expect, it } from "vitest";
import * as zIndex from "./z-index";
import { Z } from "./z-index";

// Mantine defaults we deliberately do not touch (ui-foundation.md F-05/6.7).
const MENU_POPOVER = 300;
const TOAST_LIGHTBOX_SPOTLIGHT = 400;

describe("overlay constants", () => {
  it("exports one object and no other values", () => {
    expect(Object.keys(zIndex)).toEqual(["Z"]);
    expect(Object.keys(Z).sort()).toEqual(["contextMenu", "window", "windowMax"]);
  });

  it("pins the documented values", () => {
    expect(Z.window).toBe(100);
    expect(Z.windowMax).toBe(149);
    expect(Z.contextMenu).toBe(300);
  });

  it("orders windows under menus, modals, toasts, lightbox, and spotlight", () => {
    expect(Z.window).toBeLessThan(Z.windowMax);
    expect(Z.windowMax).toBeLessThan(MENU_POPOVER);
    expect(Z.windowMax).toBeLessThan(TOAST_LIGHTBOX_SPOTLIGHT);
    expect(Z.contextMenu).toBe(MENU_POPOVER);
    expect(MENU_POPOVER).toBeLessThan(TOAST_LIGHTBOX_SPOTLIGHT);
  });

  it("keeps the window band exactly 50 wide between chrome and menus", () => {
    const CHROME_Z = 20;
    expect(Z.windowMax - Z.window + 1).toBe(50);
    expect(Z.window).toBeGreaterThan(CHROME_Z);
    expect(Z.windowMax).toBeLessThan(Z.contextMenu);
  });

  it("keeps contextMenu inside the menu band and below the toast layer", () => {
    expect(Z.contextMenu).toBeGreaterThanOrEqual(MENU_POPOVER);
    expect(Z.contextMenu).toBeLessThan(TOAST_LIGHTBOX_SPOTLIGHT);
    expect(Z.windowMax).toBeLessThan(Z.contextMenu);
    expect(Z.windowMax).toBeLessThan(TOAST_LIGHTBOX_SPOTLIGHT);
  });
});
