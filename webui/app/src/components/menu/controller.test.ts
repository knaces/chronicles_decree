import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MenuController } from "./controller";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MenuController", () => {
  it("tracks nested open paths and reports each change", () => {
    const changes: string[][] = [];
    const menu = new MenuController({ onChange: (path) => changes.push([...path]) });
    menu.open(["a"]);
    menu.open(["a", "b"]);
    expect(menu.isOpen(["a"])).toBe(true);
    expect(menu.isOpen(["a", "b"])).toBe(true);
    expect(menu.isOpen(["a", "b", "c"])).toBe(false);
    expect(menu.isOpen(["b"])).toBe(false);
    expect(changes).toEqual([["a"], ["a", "b"]]);
  });

  it("ignores hover while closed and opens a root after the delay", () => {
    const menu = new MenuController();
    menu.hoverRoot("b");
    vi.advanceTimersByTime(80);
    expect(menu.openPath).toEqual([]);

    menu.open(["a"]);
    menu.hoverRoot("b");
    vi.advanceTimersByTime(79);
    expect(menu.openPath).toEqual(["a"]);
    vi.advanceTimersByTime(1);
    expect(menu.openPath).toEqual(["b"]);
  });

  it("opens a submenu only while its parent is open", () => {
    const menu = new MenuController();
    menu.hoverSubmenu(["a", "b"], ["a"]);
    vi.advanceTimersByTime(80);
    expect(menu.openPath).toEqual([]);

    menu.open(["a"]);
    menu.hoverSubmenu(["a", "b"], ["a"]);
    vi.advanceTimersByTime(80);
    expect(menu.openPath).toEqual(["a", "b"]);
  });

  it("closes a panel after the leave delay and keeps the parent", () => {
    const menu = new MenuController();
    menu.open(["a", "b"]);
    menu.leavePath(["a", "b"]);
    vi.advanceTimersByTime(149);
    expect(menu.openPath).toEqual(["a", "b"]);
    vi.advanceTimersByTime(1);
    expect(menu.openPath).toEqual(["a"]);
  });

  it("cancels a pending leave when the pointer returns", () => {
    const menu = new MenuController();
    menu.open(["a"]);
    menu.leavePath(["a"]);
    menu.hoverSubmenu(["a", "b"], ["a"]);
    vi.advanceTimersByTime(150);
    expect(menu.openPath).toEqual(["a", "b"]);
  });

  it("closes the deepest panel, then the root, asking for focus", () => {
    const focused: string[][] = [];
    const menu = new MenuController({
      onFocusRequest: (path) => focused.push([...path]),
    });
    menu.open(["a", "b", "c"]);
    menu.closeDeepest();
    expect(menu.openPath).toEqual(["a", "b"]);
    menu.closeDeepest();
    expect(menu.openPath).toEqual(["a"]);
    menu.closeDeepest();
    expect(menu.openPath).toEqual([]);
    expect(focused).toEqual([["a", "b"], ["a"], ["a"]]);
  });

  it("toggles the deepest open panel and opens otherwise", () => {
    const menu = new MenuController();
    menu.toggle(["a"]);
    expect(menu.openPath).toEqual(["a"]);
    menu.toggle(["a", "b"]);
    expect(menu.openPath).toEqual(["a", "b"]);
    menu.toggle(["a", "b"]);
    expect(menu.openPath).toEqual(["a"]);
    menu.toggle(["a"]);
    expect(menu.openPath).toEqual([]);
  });

  it("closeAll restores focus to the root and reset clears state", () => {
    const focused: string[][] = [];
    const menu = new MenuController({
      onFocusRequest: (path) => focused.push([...path]),
    });
    menu.open(["a", "b"]);
    menu.closeAll(true);
    expect(menu.openPath).toEqual([]);
    expect(focused).toEqual([["a"]]);

    menu.open(["a"]);
    menu.reset();
    expect(menu.openPath).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(menu.openPath).toEqual([]);
  });
});
