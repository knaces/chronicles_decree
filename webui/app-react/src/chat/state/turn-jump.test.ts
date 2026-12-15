// The one-shot turn-jump target (ui-remaining-surfaces.md 13 P5.3b, D-B). A
// target is a single slot: the stream drains it once for the chat it names, a
// target for another chat survives, and the newest write wins.

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTurnJump,
  requestTurnJump,
  subscribeTurnJump,
  takeTurnJump,
} from "./turn-jump";

beforeEach(() => {
  clearTurnJump();
});

describe("turn jump target", () => {
  it("delivers one target exactly once", () => {
    requestTurnJump(4, "turn:9");
    expect(takeTurnJump(4)).toBe("turn:9");
    expect(takeTurnJump(4)).toBeNull();
  });

  it("retains a target for another chat", () => {
    requestTurnJump(4, "turn:9");
    expect(takeTurnJump(5)).toBeNull();
    expect(takeTurnJump(4)).toBe("turn:9");
  });

  it("lets the latest request win", () => {
    requestTurnJump(4, "turn:9");
    requestTurnJump(4, "turn:11");
    expect(takeTurnJump(4)).toBe("turn:11");
  });

  it("notifies subscribers on every request, not on take", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTurnJump(listener);
    requestTurnJump(4, "turn:9");
    takeTurnJump(4);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    requestTurnJump(4, "turn:11");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("drops an unclaimed target on clear", () => {
    requestTurnJump(4, "turn:9");
    clearTurnJump();
    expect(takeTurnJump(4)).toBeNull();
  });
});
