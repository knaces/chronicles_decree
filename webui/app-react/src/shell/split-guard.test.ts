import { describe, expect, it } from "vitest";
import {
  CENTER_MIN,
  CLASS_DEFAULTS,
  RAIL_BOUNDS,
  RAIL_COLLAPSED,
  SPLITTER_CHROME,
  clampRailSize,
  shellClassForWidth,
} from "./responsive";
import { centerWidth, finalizeDrag, guardSizes, latchShellClass, toPixels } from "./split-guard";

describe("shell ladder constants", () => {
  it("locks the guard arithmetic the plan names", () => {
    expect(RAIL_COLLAPSED).toBe(56);
    expect(CENTER_MIN).toBe(560);
    expect(SPLITTER_CHROME).toBe(16);
    expect(RAIL_BOUNDS).toEqual({ left: { min: 220, max: 420 }, right: { min: 260, max: 480 } });
  });
});

describe("shellClassForWidth", () => {
  it.each([
    [959, "overlay"],
    [960, "compact"],
    [1079, "compact"],
    [1080, "laptop"],
    [1199, "laptop"],
    [1200, "wide"],
    [1439, "wide"],
    [1440, "xl"],
  ] as const)("maps %i to %s", (width, expected) => {
    expect(shellClassForWidth(width)).toBe(expected);
  });

  it("falls back to overlay for junk widths", () => {
    expect(shellClassForWidth(Number.NaN)).toBe("overlay");
    expect(shellClassForWidth(Number.POSITIVE_INFINITY)).toBe("overlay");
    expect(shellClassForWidth(-1)).toBe("overlay");
  });
});

describe("guardSizes class table", () => {
  it.each([
    { width: 960, cls: "compact", center: 832 },
    { width: 1024, cls: "compact", center: 896 },
    { width: 1080, cls: "laptop", center: 748 },
    { width: 1280, cls: "wide", center: 704 },
    { width: 1440, cls: "xl", center: 784 },
    { width: 1920, cls: "xl", center: 1264 },
  ] as const)("resolves $cls defaults at $width", ({ width, cls, center }) => {
    const shellClass = shellClassForWidth(width);
    expect(shellClass).toBe(cls);

    const result = guardSizes(CLASS_DEFAULTS[cls], { containerWidth: width, shellClass });

    expect({ left: result.left, right: result.right }).toEqual(CLASS_DEFAULTS[cls]);
    expect(centerWidth(result.left, result.right, width)).toBe(center);
    expect(result.warning).toBeUndefined();
  });
});

describe("guardSizes clamping", () => {
  const xl = { containerWidth: 1920, shellClass: "xl" } as const;

  it("clamps a rail above its maximum", () => {
    expect(guardSizes({ left: 500, right: 340 }, xl).left).toBe(420);
    expect(guardSizes({ left: 300, right: 600 }, xl).right).toBe(480);
  });

  it("clamps a rail below its expanded minimum without collapsing it", () => {
    const result = guardSizes({ left: 300, right: 200 }, xl);
    expect(result.right).toBe(260);
    expect(result.collapsed.right).toBe(false);
  });

  it("snaps a dragged rail under 160 to the collapsed width", () => {
    const result = guardSizes({ left: 150, right: 340 }, xl);
    expect(result.left).toBe(RAIL_COLLAPSED);
    expect(result.collapsed.left).toBe(true);
    expect(result.lastExpanded.left).toBe(220);
  });

  it("records the right rail's expanded minimum on a snap", () => {
    const result = guardSizes({ left: 300, right: 159 }, xl);
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(result.lastExpanded.right).toBe(260);
  });

  it("never overwrites a supplied lastExpanded", () => {
    const result = guardSizes(
      { left: 150, right: 340 },
      { ...xl, lastExpanded: { left: 300 } },
    );
    expect(result.left).toBe(RAIL_COLLAPSED);
    expect(result.lastExpanded.left).toBe(300);
  });

  it("never returns a rail below 56", () => {
    const result = guardSizes({ left: 10, right: 10 }, xl);
    expect(result.left).toBe(RAIL_COLLAPSED);
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(result.collapsed).toEqual({ left: true, right: true });
  });
});

describe("guardSizes collapse and restore", () => {
  const xl = { containerWidth: 1920, shellClass: "xl" } as const;

  it("expands back to lastExpanded after a snap", () => {
    const collapsed = guardSizes({ left: 150, right: 340 }, xl);
    expect(collapsed.left).toBe(RAIL_COLLAPSED);
    expect(collapsed.lastExpanded.left).toBe(220);

    const restored = guardSizes(
      { left: collapsed.lastExpanded.left ?? 0, right: 340 },
      xl,
    );
    expect(restored.left).toBe(220);
    expect(restored.collapsed.left).toBe(false);
  });

  it("keeps a collapsed default class collapsed", () => {
    const result = guardSizes(CLASS_DEFAULTS.laptop, { containerWidth: 1080, shellClass: "laptop" });
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(result.collapsed.right).toBe(true);
  });
});

describe("guardSizes center guard", () => {
  it("collapses the dragged side at 1080", () => {
    const result = guardSizes(
      { left: 420, right: 480 },
      { containerWidth: 1080, shellClass: "laptop", side: "right" },
    );
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(result.left).toBe(420);
    expect(centerWidth(result.left, result.right, 1080)).toBe(588);
    expect(result.collapsed).toEqual({ left: false, right: true });
  });

  it("collapses the dragged left rail at 960", () => {
    const result = guardSizes(
      { left: 420, right: 56 },
      { containerWidth: 960, shellClass: "compact", side: "left" },
    );
    expect(result.left).toBe(RAIL_COLLAPSED);
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(centerWidth(result.left, result.right, 960)).toBe(832);
  });

  it("collapses the wider rail when no side is dragged", () => {
    const result = guardSizes(
      { left: 420, right: 480 },
      { containerWidth: 1080, shellClass: "laptop" },
    );
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(result.left).toBe(420);
  });

  it("breaks a tie by collapsing the right rail", () => {
    const result = guardSizes(
      { left: 300, right: 300 },
      { containerWidth: 1080, shellClass: "laptop" },
    );
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(result.left).toBe(300);
    expect(centerWidth(result.left, result.right, 1080)).toBe(708);
  });

  it("collapses both rails and warns when 560 is unreachable", () => {
    const result = guardSizes(
      { left: RAIL_COLLAPSED, right: RAIL_COLLAPSED },
      { containerWidth: 600, shellClass: "overlay" },
    );
    expect(result.left).toBe(RAIL_COLLAPSED);
    expect(result.right).toBe(RAIL_COLLAPSED);
    expect(result.warning).toBe("center-guard:472");
    expect(result.collapsed).toEqual({ left: true, right: true });
  });
});

describe("toPixels", () => {
  it("converts every size form the Splitter emits", () => {
    expect(toPixels("260px", 1000, 0)).toBe(260);
    expect(toPixels(260, 1000, 0)).toBe(260);
    expect(toPixels("40%", 1000, 0)).toBe(400);
    expect(toPixels("40%", 960, 0)).toBe(384);
    expect(toPixels("1.5rem", 1000, 0)).toBe(24);
  });

  it("returns the fallback for junk", () => {
    expect(toPixels("abc", 1000, 42)).toBe(42);
    expect(toPixels("260abc", 1000, 42)).toBe(42);
    expect(toPixels("", 1000, 42)).toBe(42);
    expect(toPixels("  ", 1000, 42)).toBe(42);
    expect(toPixels(Number.NaN, 1000, 42)).toBe(42);
    expect(toPixels(null, 1000, 42)).toBe(42);
    expect(toPixels(undefined, 1000, 42)).toBe(42);
    expect(toPixels({}, 1000, 42)).toBe(42);
    expect(toPixels("40%", Number.NaN, 42)).toBe(42);
  });
});

describe("clampRailSize", () => {
  it.each([
    ["left", 56, 56, true],
    ["left", 159, 56, true],
    ["left", 160, 220, false],
    ["left", 220, 220, false],
    ["left", 420, 420, false],
    ["left", 480, 420, false],
    ["right", 56, 56, true],
    ["right", 159, 56, true],
    ["right", 160, 260, false],
    ["right", 220, 260, false],
    ["right", 420, 420, false],
    ["right", 480, 480, false],
  ] as const)("clampRailSize(%s, %i)", (side, size, expected, collapsed) => {
    expect(clampRailSize(side, size)).toEqual({ size: expected, collapsed });
  });
});

describe("latchShellClass", () => {
  it("keeps the start class while the pointer is down", () => {
    expect(latchShellClass("wide", "xl", true)).toBe("wide");
    expect(latchShellClass("laptop", "compact", true)).toBe("laptop");
    expect(latchShellClass("xl", "xl", true)).toBe("xl");
  });

  it("follows the live class once the drag ends", () => {
    expect(latchShellClass("wide", "xl", false)).toBe("xl");
    expect(latchShellClass("wide", "wide", false)).toBe("wide");
  });
});

describe("finalizeDrag", () => {
  it("emits an empty patch when the drag never changed class", () => {
    const result = finalizeDrag({
      sizes: { left: 350, right: 360 },
      containerWidth: 1280,
      startClass: "wide",
      liveClass: "wide",
      stored: undefined,
    });
    expect(result).toEqual({ class: "wide", patch: {} });
  });

  it("re-clamps under the live class and names only the produced rails", () => {
    const result = finalizeDrag({
      sizes: { left: 350, right: 360 },
      containerWidth: 1440,
      startClass: "wide",
      liveClass: "xl",
      stored: undefined,
    });
    expect(result.class).toBe("xl");
    expect(result.patch).toEqual({ left: 350, right: 360 });
  });

  it("returns no patch when the clamped rails are the live class defaults", () => {
    const result = finalizeDrag({
      sizes: { left: 300, right: 340 },
      containerWidth: 1440,
      startClass: "wide",
      liveClass: "xl",
      stored: undefined,
    });
    expect(result.class).toBe("xl");
    expect(result.patch).toEqual({});
  });

  it("diffs against the stored live-class override, not its defaults", () => {
    const stored = { xl: { left: 310, right: 340 } };
    const result = finalizeDrag({
      sizes: { left: 310, right: 340 },
      containerWidth: 1440,
      startClass: "wide",
      liveClass: "xl",
      stored,
    });
    expect(result.patch).toEqual({});
    expect(stored).toEqual({ xl: { left: 310, right: 340 } });
  });

  it("still lets the center guard win under the live class", () => {
    const result = finalizeDrag({
      sizes: { left: 420, right: 480 },
      containerWidth: 1440,
      startClass: "wide",
      liveClass: "xl",
      stored: undefined,
    });
    // 1440 - 420 - 480 - 16 = 524 < 560, so the wider right rail collapses.
    expect(result.patch).toEqual({
      left: 420,
      right: RAIL_COLLAPSED,
      lastExpanded: { right: 480 },
    });
  });

  it("carries only the lastExpanded values a clamp produced", () => {
    const stored = { xl: { lastExpanded: { right: 260 } } };
    const result = finalizeDrag({
      sizes: { left: 100, right: 340 },
      containerWidth: 1440,
      startClass: "wide",
      liveClass: "xl",
      stored,
    });
    expect(result.patch).toEqual({ left: RAIL_COLLAPSED, lastExpanded: { left: 220 } });
  });

  it("omits a lastExpanded value the stored row already holds", () => {
    const stored = { xl: { left: RAIL_COLLAPSED, lastExpanded: { left: 220 } } };
    const result = finalizeDrag({
      sizes: { left: 100, right: 340 },
      containerWidth: 1440,
      startClass: "wide",
      liveClass: "xl",
      stored,
    });
    expect(result.patch).toEqual({});
  });

  it("never writes another class' override", () => {
    const stored = { wide: { left: 320, right: 300 } };
    const result = finalizeDrag({
      sizes: { left: 300, right: 340 },
      containerWidth: 1440,
      startClass: "wide",
      liveClass: "xl",
      stored,
    });
    expect(result.class).toBe("xl");
    expect(result.patch).toEqual({});
  });
});
