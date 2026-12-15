// Collapsed media groups (ui-remaining-surfaces.md 13 P5.3b row 6, D-C). Session
// memory only: one map, one listener set, per-chat isolation, and a snapshot
// identity that changes exactly when that chat changed.

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  collapsedTurns,
  isCollapsed,
  resetCollapsed,
  subscribeCollapsed,
  toggleGroup,
} from "./media-collapse";

beforeEach(() => {
  resetCollapsed();
});

describe("media-collapse", () => {
  it("toggles one group on and off", () => {
    expect(isCollapsed(1, 30)).toBe(false);
    toggleGroup(1, 30);
    expect(isCollapsed(1, 30)).toBe(true);
    toggleGroup(1, 30);
    expect(isCollapsed(1, 30)).toBe(false);
  });

  it("isolates chats from each other", () => {
    toggleGroup(1, 30);
    toggleGroup(2, 40);

    expect([...collapsedTurns(1)]).toEqual([30]);
    expect([...collapsedTurns(2)]).toEqual([40]);

    toggleGroup(1, 31);
    expect(collapsedTurns(2).has(31)).toBe(false);
  });

  it("keeps one snapshot identity per chat until that chat is toggled", () => {
    toggleGroup(1, 30);
    const first = collapsedTurns(1);
    const untouched = collapsedTurns(2);

    expect(collapsedTurns(1)).toBe(first);
    expect(collapsedTurns(2)).toBe(untouched);

    toggleGroup(1, 31);
    expect(collapsedTurns(1)).not.toBe(first);
    // A different chat's snapshot is still the same reference.
    expect(collapsedTurns(2)).toBe(untouched);
  });

  it("notifies one listener per toggle and stops after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCollapsed(listener);

    toggleGroup(1, 30);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    toggleGroup(1, 31);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("resets every chat", () => {
    toggleGroup(1, 30);
    resetCollapsed();
    expect(collapsedTurns(1).size).toBe(0);
    expect(isCollapsed(1, 30)).toBe(false);
  });
});
