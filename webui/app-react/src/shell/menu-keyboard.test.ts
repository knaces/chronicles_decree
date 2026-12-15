// @vitest-environment happy-dom
// One keyboard path for context menus (F-10): native `Menu.ContextMenu` ships
// no keyboard handler, so `menu-keyboard.ts` decides the keys and dispatches
// the synthetic `contextmenu` at the anchor. Both consumers are behavior-tested
// against their own menus; this file owns the predicate and the dispatch.

import { describe, expect, it, vi } from "vitest";
import { isContextMenuKey, openContextMenuFromKey } from "./menu-keyboard";
import type { ContextMenuKeyEvent } from "./menu-keyboard";

function keyEvent(key: string, shiftKey = false): { event: ContextMenuKeyEvent; prevented(): boolean } {
  const state = { prevented: false };
  const event: ContextMenuKeyEvent = {
    key,
    shiftKey,
    preventDefault: () => {
      state.prevented = true;
    },
  };
  return { event, prevented: () => state.prevented };
}

function stubRect(
  element: HTMLElement,
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: left,
      y: top,
      top,
      left,
      bottom: top + height,
      right: left + width,
      width,
      height,
      toJSON: () => ({}),
    }),
  });
}

function anchor(): HTMLElement {
  const element = document.createElement("div");
  document.body.appendChild(element);
  stubRect(element, 10, 20, 100, 40);
  return element;
}

describe("isContextMenuKey", () => {
  const TABLE: Array<[string, boolean, boolean]> = [
    ["F10", false, false],
    ["f10", true, false],
    ["F10", true, true],
    ["ContextMenu", false, true],
    ["ContextMenu", true, true],
    ["Enter", false, false],
    ["", false, false],
  ];

  it.each(TABLE)("key %s shift %s -> %s", (key, shiftKey, expected) => {
    expect(isContextMenuKey({ key, shiftKey })).toBe(expected);
  });
});

describe("openContextMenuFromKey", () => {
  it("dispatches a contextmenu at the anchor and opens the menu", () => {
    const target = anchor();
    const received: MouseEvent[] = [];
    target.addEventListener("contextmenu", (event) => {
      received.push(event as MouseEvent);
    });
    const open = vi.fn();
    const { event, prevented } = keyEvent("F10", true);

    expect(openContextMenuFromKey(event, { anchor: target, hasActions: true, open })).toBe(true);
    expect(prevented()).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].clientX).toBe(60);
    expect(received[0].clientY).toBe(40);
    expect(received[0].bubbles).toBe(true);
    expect(received[0].cancelable).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    target.remove();
  });

  it("does nothing for another key or an empty action list", () => {
    const target = anchor();
    const open = vi.fn();

    const otherKey = keyEvent("Enter");
    expect(openContextMenuFromKey(otherKey.event, { anchor: target, hasActions: true, open })).toBe(
      false,
    );
    expect(otherKey.prevented()).toBe(false);

    const empty = keyEvent("ContextMenu");
    expect(openContextMenuFromKey(empty.event, { anchor: target, hasActions: false, open })).toBe(
      false,
    );
    expect(empty.prevented()).toBe(false);
    expect(open).not.toHaveBeenCalled();
    target.remove();
  });

  it("opens the controlled state even with no anchor element", () => {
    const open = vi.fn();
    const { event } = keyEvent("ContextMenu");
    expect(openContextMenuFromKey(event, { anchor: null, hasActions: true, open })).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("falls back to the focused descendant when the anchor has no box", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    stubRect(target, 0, 0, 0, 0);
    const focused = document.createElement("button");
    target.appendChild(focused);
    stubRect(focused, 200, 120, 400, 300);
    focused.focus();
    const received: MouseEvent[] = [];
    target.addEventListener("contextmenu", (event) => {
      received.push(event as MouseEvent);
    });
    const open = vi.fn();
    const { event, prevented } = keyEvent("F10", true);

    expect(openContextMenuFromKey(event, { anchor: target, hasActions: true, open })).toBe(true);
    expect(prevented()).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].clientX).toBe(400);
    expect(received[0].clientY).toBe(270);
    expect(open).toHaveBeenCalledTimes(1);
    target.remove();
  });

  it("keeps the anchor point when no focused descendant has a box", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    stubRect(target, 10, 20, 0, 0);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    stubRect(outside, 0, 0, 100, 100);
    outside.focus();
    const received: MouseEvent[] = [];
    target.addEventListener("contextmenu", (event) => {
      received.push(event as MouseEvent);
    });
    const open = vi.fn();
    const { event } = keyEvent("ContextMenu");

    expect(openContextMenuFromKey(event, { anchor: target, hasActions: true, open })).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].clientX).toBe(10);
    expect(received[0].clientY).toBe(20);
    target.remove();
    outside.remove();
  });
});
