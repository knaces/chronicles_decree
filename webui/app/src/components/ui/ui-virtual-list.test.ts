import { describe, expect, it } from "vitest";
import { visibleRange } from "../../state/virtual";

describe("visibleRange", () => {
  it("returns the visible window with overscan", () => {
    expect(visibleRange(0, 400, 50, 1000, 2)).toEqual({ start: 0, end: 12 });
  });

  it("windows mid-list and clamps the end", () => {
    expect(visibleRange(500, 300, 50, 1000, 2)).toEqual({ start: 8, end: 18 });
    expect(visibleRange(49_000, 300, 50, 100, 2)).toEqual({ start: 90, end: 100 });
  });

  it("handles empty lists and zero row heights", () => {
    expect(visibleRange(0, 400, 50, 0)).toEqual({ start: 0, end: 0 });
    expect(visibleRange(0, 400, 0, 10)).toEqual({ start: 0, end: 0 });
  });
});
