// Pure window geometry math (ui-foundation.md 11, F-11). No React, no store,
// no bound reading: the caller supplies the container rectangle and this module
// returns finite, integer, clamped values. `windows/<surfaceKey>` rows store
// exactly the `geometryValue` shape below.
//
// Every position is clamped so at least MIN_VISIBLE px of the box stays inside
// the container; a geometry that would fall below that is moved to the cascade
// origin, which is the only deterministic answer for an offscreen window. Size
// is clamped to [MIN_SIZE, MAX_FRACTION * container], so a tiny container still
// yields a positive, finite box rather than a negative width.

export interface Geometry {
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
}

export interface WindowBounds {
  width: number;
  height: number;
}

/** Maximum in-app windows before `open` reports "limit". */
export const MAX_WINDOWS = 5;

/** Minimum px of the box that must remain visible inside the container. */
export const MIN_VISIBLE = 64;

export const MIN_SIZE = { width: 320, height: 240 } as const;

/** 92vw / 88dvh expressed as a fraction of the measured container. */
export const MAX_FRACTION = { width: 0.92, height: 0.88 } as const;

export const CASCADE_STEP = 16;

const CASCADE_ORIGIN = { x: 16, y: 16 } as const;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLimit(value: number): number {
  return isFiniteNumber(value) && value > 0 ? Math.round(value) : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** The wire value: numbers, or nulls when the row has never been written. */
export function geometryValue(geometry: Geometry | null): {
  x: number | null;
  y: number | null;
  width: number | null;
  height: number | null;
  collapsed: boolean;
} {
  if (!geometry) return { x: null, y: null, width: null, height: null, collapsed: false };
  return {
    x: geometry.x,
    y: geometry.y,
    width: geometry.width,
    height: geometry.height,
    collapsed: geometry.collapsed,
  };
}

/**
 * Total read of a stored geometry. Any missing or non-finite x/y/width/height
 * is junk and returns null; `collapsed` defaults to false. Never throws.
 */
export function readGeometry(value: unknown): Geometry | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) {
    return null;
  }
  return { x, y, width, height, collapsed: value.collapsed === true };
}

function clampDimension(value: number, min: number, max: number): number {
  const limit = Math.max(1, Math.floor(max));
  const rounded = isFiniteNumber(value) ? Math.round(value) : Math.round(min);
  const floor = Math.min(Math.round(min), limit);
  return clamp(rounded, floor, limit);
}

function position(value: number, size: number, limit: number, origin: number): number {
  const wanted = isFiniteNumber(value) ? Math.round(value) : origin;
  const min = MIN_VISIBLE - size;
  const max = limit - MIN_VISIBLE;
  if (min <= max) return clamp(wanted, min, max);
  // The container is smaller than the visible requirement: pin inside it.
  return clamp(wanted, 0, Math.max(0, limit - size));
}

function originPosition(size: number, limit: number, origin: number): number {
  return clamp(origin, 0, Math.max(0, limit - size));
}

function visibleSpan(start: number, size: number, limit: number): number {
  return Math.max(0, Math.min(start + size, limit) - Math.max(start, 0));
}

/**
 * Size is clamped to [MIN_SIZE, fraction * container]; position is clamped so
 * at least MIN_VISIBLE px stays inside, or moved to the cascade origin when the
 * clamped position still cannot show that much. Deterministic for any bounds.
 */
export function clampGeometry(geometry: Geometry, bounds: WindowBounds): Geometry {
  const limitW = normalizeLimit(bounds.width);
  const limitH = normalizeLimit(bounds.height);
  const width = clampDimension(geometry.width, MIN_SIZE.width, MAX_FRACTION.width * limitW);
  const height = clampDimension(geometry.height, MIN_SIZE.height, MAX_FRACTION.height * limitH);
  let x = position(geometry.x, width, limitW, CASCADE_ORIGIN.x);
  let y = position(geometry.y, height, limitH, CASCADE_ORIGIN.y);
  if (visibleSpan(x, width, limitW) < MIN_VISIBLE) x = originPosition(width, limitW, CASCADE_ORIGIN.x);
  if (visibleSpan(y, height, limitH) < MIN_VISIBLE) y = originPosition(height, limitH, CASCADE_ORIGIN.y);
  return { x, y, width, height, collapsed: geometry.collapsed };
}

function defaultSize(bounds: WindowBounds): { width: number; height: number } {
  const width = bundleClamp(Math.round(0.34 * normalizeLimit(bounds.width)), 360, 560);
  const height = bundleClamp(Math.round(0.5 * normalizeLimit(bounds.height)), 320, 640);
  return { width, height };
}

function bundleClamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.round(value), min), max);
}

/**
 * The next cascade geometry: the previous window plus CASCADE_STEP, or the
 * cascade origin (offset by `index`) when there is no previous window. The
 * default size is used when `previous` has no usable size.
 */
export function cascadeGeometry(
  previous: Geometry | null,
  bounds: WindowBounds,
  index: number,
): Geometry {
  const size = previous ?? { ...defaultSize(bounds), collapsed: false };
  const baseIndex = Number.isFinite(index) && index > 0 ? Math.floor(index) : 0;
  const origin = previous
    ? { x: previous.x + CASCADE_STEP, y: previous.y + CASCADE_STEP }
    : { x: CASCADE_ORIGIN.x + baseIndex * CASCADE_STEP, y: CASCADE_ORIGIN.y + baseIndex * CASCADE_STEP };
  return clampGeometry(
    {
      x: origin.x,
      y: origin.y,
      width: size.width,
      height: size.height,
      collapsed: previous ? previous.collapsed : false,
    },
    bounds,
  );
}

/**
 * A fresh window: the default size formula, then the cascade position for
 * `index`. This is the null-previous path of `cascadeGeometry`, kept as a
 * named entry point so callers do not pass a null sentinel themselves.
 */
export function defaultGeometry(bounds: WindowBounds, index: number): Geometry {
  return cascadeGeometry(null, bounds, index);
}
