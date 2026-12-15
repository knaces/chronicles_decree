import { describe, expect, it } from "vitest";
import { AUTOSIZE_MAX_ROWS, AUTOSIZE_MAX_VIEWPORT_RATIO, autosizeHeight } from "./use-autosize";
import type { AutosizeMeasure } from "./use-autosize";

function measure(overrides: Partial<AutosizeMeasure> = {}): AutosizeMeasure {
  return {
    scrollHeight: 0,
    lineHeight: 20,
    fontSize: 16,
    paddingTop: 8,
    paddingBottom: 8,
    viewportHeight: 1000,
    ...overrides,
  };
}

describe("autosizeHeight", () => {
  it("clamps to one row when the content is smaller", () => {
    // 20 * 1 + 16 = 36
    expect(autosizeHeight(measure({ scrollHeight: 12 }))).toBe(36);
    expect(autosizeHeight(measure({ scrollHeight: 0 }))).toBe(36);
  });

  it("follows the content between the clamps", () => {
    expect(autosizeHeight(measure({ scrollHeight: 76 }))).toBe(76);
  });

  it("clamps at eight rows", () => {
    // 20 * 8 + 16 = 176
    expect(autosizeHeight(measure({ scrollHeight: 900 }))).toBe(176);
    expect(AUTOSIZE_MAX_ROWS).toBe(8);
  });

  it("caps at 30 percent of the viewport when that is smaller", () => {
    const height = autosizeHeight(measure({ scrollHeight: 900, viewportHeight: 300 }));
    expect(height).toBe(300 * AUTOSIZE_MAX_VIEWPORT_RATIO);
  });

  it("falls back to the font size when line-height is unmeasurable", () => {
    // 16 * 1.5 = 24; one row + padding = 40
    expect(autosizeHeight(measure({ lineHeight: 0, fontSize: 16, scrollHeight: 1 }))).toBe(40);
  });
});
