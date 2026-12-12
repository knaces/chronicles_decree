import { describe, expect, it } from "vitest";
import {
  CASCADE_STEP,
  MAX_FRACTION,
  MAX_WINDOWS,
  MIN_SIZE,
  MIN_VISIBLE,
  cascadeGeometry,
  clampGeometry,
  defaultGeometry,
  geometryValue,
  readGeometry,
} from "./window-geometry";
import type { Geometry } from "./window-geometry";

const BOUNDS_960 = { width: 960, height: 800 };
const BOUNDS_1280 = { width: 1280, height: 900 };
const BOUNDS_1920 = { width: 1920, height: 1080 };

describe("defaultGeometry", () => {
  it("uses the default size formula and the cascade origin", () => {
    expect(defaultGeometry(BOUNDS_960, 0)).toEqual({
      x: 16,
      y: 16,
      width: 360,
      height: 400,
      collapsed: false,
    });
    expect(defaultGeometry(BOUNDS_1280, 0)).toEqual({
      x: 16,
      y: 16,
      width: 435,
      height: 450,
      collapsed: false,
    });
    expect(defaultGeometry(BOUNDS_1920, 0)).toEqual({
      x: 16,
      y: 16,
      width: 560,
      height: 540,
      collapsed: false,
    });
  });

  it("staggers by index when no previous window exists", () => {
    const second = defaultGeometry(BOUNDS_1280, 1);
    expect(second.x).toBe(16 + CASCADE_STEP);
    expect(second.y).toBe(16 + CASCADE_STEP);
  });

  it("exposes the window limit and size floors", () => {
    expect(MAX_WINDOWS).toBe(5);
    expect(MIN_VISIBLE).toBe(64);
    expect(MIN_SIZE).toEqual({ width: 320, height: 240 });
    expect(MAX_FRACTION).toEqual({ width: 0.92, height: 0.88 });
  });
});

describe("cascadeGeometry", () => {
  it("offsets from the previous geometry and keeps its size and collapsed flag", () => {
    const previous: Geometry = { x: 100, y: 100, width: 400, height: 300, collapsed: true };
    expect(cascadeGeometry(previous, BOUNDS_1280, 3)).toEqual({
      x: 116,
      y: 116,
      width: 400,
      height: 300,
      collapsed: true,
    });
  });

  it("falls back to the origin for a null previous window", () => {
    expect(cascadeGeometry(null, BOUNDS_1280, 0)).toEqual({
      x: 16,
      y: 16,
      width: 435,
      height: 450,
      collapsed: false,
    });
  });
});

describe("readGeometry", () => {
  it("reads a complete geometry and defaults a missing collapsed flag", () => {
    expect(readGeometry({ x: 1, y: 2, width: 300, height: 200 })).toEqual({
      x: 1,
      y: 2,
      width: 300,
      height: 200,
      collapsed: false,
    });
    expect(readGeometry({ x: 1, y: 2, width: 300, height: 200, collapsed: true })).toEqual({
      x: 1,
      y: 2,
      width: 300,
      height: 200,
      collapsed: true,
    });
  });

  it("returns null for junk and for the never-written default", () => {
    expect(readGeometry(null)).toBeNull();
    expect(readGeometry(undefined)).toBeNull();
    expect(readGeometry("nope")).toBeNull();
    expect(readGeometry({ x: "1", y: 2, width: 3, height: 4 })).toBeNull();
    expect(readGeometry({ x: Number.NaN, y: 2, width: 3, height: 4 })).toBeNull();
    expect(readGeometry({ x: null, y: null, width: null, height: null, collapsed: false })).toBeNull();
  });
});

describe("clampGeometry", () => {
  it("clamps size to the fraction of the container", () => {
    const clamped = clampGeometry(
      { x: 0, y: 0, width: 9999, height: 9999, collapsed: false },
      BOUNDS_960,
    );
    expect(clamped.width).toBe(Math.floor(MAX_FRACTION.width * 960));
    expect(clamped.height).toBe(Math.floor(MAX_FRACTION.height * 800));
  });

  it("keeps at least MIN_VISIBLE px inside on each edge", () => {
    const right = clampGeometry(
      { x: 5000, y: 0, width: 360, height: 300, collapsed: false },
      BOUNDS_960,
    );
    expect(right.x).toBe(960 - MIN_VISIBLE);
    expect(right.x + right.width).toBeGreaterThan(960 - MIN_VISIBLE);

    const bottom = clampGeometry(
      { x: 0, y: 5000, width: 360, height: 300, collapsed: false },
      BOUNDS_960,
    );
    expect(bottom.y).toBe(800 - MIN_VISIBLE);
  });

  it("moves an unusable box to the cascade origin capped into bounds", () => {
    const tiny = clampGeometry(
      { x: 999, y: 999, width: 360, height: 300, collapsed: false },
      { width: 50, height: 50 },
    );
    expect(tiny.x).toBe(4);
    expect(tiny.y).toBe(6);
    expect(tiny.width).toBeGreaterThan(0);
    expect(tiny.height).toBeGreaterThan(0);
  });

  it("is deterministic and non-negative for zero and small containers", () => {
    for (const bounds of [
      { width: 0, height: 0 },
      { width: 1, height: 1 },
      { width: 40, height: 30 },
    ]) {
      const clamped = clampGeometry(
        { x: -100, y: -100, width: 800, height: 600, collapsed: false },
        bounds,
      );
      expect(Number.isFinite(clamped.x)).toBe(true);
      expect(Number.isFinite(clamped.y)).toBe(true);
      expect(clamped.width).toBeGreaterThan(0);
      expect(clamped.height).toBeGreaterThan(0);
      expect(clamped.x).toBeGreaterThanOrEqual(0);
      expect(clamped.y).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("geometryValue", () => {
  it("serializes a geometry and nulls an absent one", () => {
    expect(geometryValue({ x: 1, y: 2, width: 3, height: 4, collapsed: true })).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      collapsed: true,
    });
    expect(geometryValue(null)).toEqual({
      x: null,
      y: null,
      width: null,
      height: null,
      collapsed: false,
    });
  });
});
