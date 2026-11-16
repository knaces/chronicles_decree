import { describe, expect, it } from "vitest";
import { rowOffsets, rowRange, visibleRange } from "./virtual";

describe("fixed-row visibleRange", () => {
  it("returns the visible window with overscan", () => {
    expect(visibleRange(0, 400, 50, 1000, 2)).toEqual({ start: 0, end: 12 });
  });

  it("windows mid-list and clamps the end", () => {
    expect(visibleRange(500, 300, 50, 1000, 2)).toEqual({ start: 8, end: 18 });
    expect(visibleRange(49_000, 300, 50, 100, 2)).toEqual({ start: 90, end: 100 });
  });
});

describe("variable-row layout", () => {
  it("builds prefix offsets from measured sizes", () => {
    const { offsets, total } = rowOffsets([100, 40, 60]);
    expect(offsets).toEqual([0, 100, 140]);
    expect(total).toBe(200);
  });

  it("returns visible rows plus overscan for measured heights", () => {
    const { offsets, total } = rowOffsets([100, 100, 100, 100, 100, 100]);
    const range = rowRange(offsets, [100, 100, 100, 100, 100, 100], total, 120, 180, 1);
    expect(range.start).toBe(0);
    expect(range.end).toBe(5);
  });

  it("handles empty and zero-height viewports", () => {
    expect(rowRange([], [], 0, 0, 400, 2)).toEqual({ start: 0, end: 0 });
    expect(rowRange([0, 10], [10, 10], 20, 0, 0, 2)).toEqual({ start: 0, end: 0 });
  });
});
