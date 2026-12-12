// Responsive shell ladder and rail geometry (ui-foundation.md 7.1, 7.3).
//
// One ResizeObserver on the shell root drives the class; no CSS media query
// decides a size. The class only supplies defaults: a stored per-class
// override wins, and a class change clamps (never expands) a collapsed rail.

import { useEffect, useState } from "react";
import type { RefObject } from "react";

export type ShellClass = "xl" | "wide" | "laptop" | "compact" | "overlay";

export const SHELL_CLASSES: readonly ShellClass[] = [
  "xl",
  "wide",
  "laptop",
  "compact",
  "overlay",
];

/** Lower bound of each class, widest first. */
export const SHELL_BREAKPOINTS = {
  xl: 1440,
  wide: 1200,
  laptop: 1080,
  compact: 960,
} as const;

export type RailSide = "left" | "right";

/** Collapsed rail width; a normal controlled size, never Splitter `collapse`. */
export const RAIL_COLLAPSED = 56;

/** Minimum center width while any Splitter is mounted. */
export const CENTER_MIN = 560;

/** Two 8px handle slots; the constant in the guard arithmetic. */
export const SPLITTER_CHROME = 16;

export const RAIL_BOUNDS: Record<RailSide, { min: number; max: number }> = {
  left: { min: 220, max: 420 },
  right: { min: 260, max: 480 },
};

export const CLASS_DEFAULTS: Record<ShellClass, { left: number; right: number }> = {
  xl: { left: 300, right: 340 },
  wide: { left: 260, right: 300 },
  laptop: { left: 260, right: 56 },
  compact: { left: 56, right: 56 },
  overlay: { left: 56, right: 56 },
};

export function shellClassForWidth(width: number): ShellClass {
  if (!Number.isFinite(width) || width < 0) return "overlay";
  if (width >= SHELL_BREAKPOINTS.xl) return "xl";
  if (width >= SHELL_BREAKPOINTS.wide) return "wide";
  if (width >= SHELL_BREAKPOINTS.laptop) return "laptop";
  if (width >= SHELL_BREAKPOINTS.compact) return "compact";
  return "overlay";
}

/** Positive, finite measurement or `undefined` (an unmeasurable element). */
function measure(element: HTMLElement | null): number | undefined {
  if (element && Number.isFinite(element.clientWidth) && element.clientWidth > 0) {
    return element.clientWidth;
  }
  if (typeof window !== "undefined" && Number.isFinite(window.innerWidth) && window.innerWidth > 0) {
    return window.innerWidth;
  }
  return undefined;
}

export interface ShellMetrics {
  shellClass: ShellClass;
  width: number;
}

/**
 * The shell's one measurement: class and raw container width from a single
 * ResizeObserver, so the ladder and `SplitWorkspace` can never disagree. The
 * initial value reads the element (else the viewport, else 1440, per `measure`)
 * before the observer attaches; observer widths that are non-finite or zero
 * are ignored (a hidden pane measures 0). Every applied class is mirrored to
 * `documentElement[data-shell-class]` for the `ui-base` rules.
 */
export function useShellMetrics(ref: RefObject<HTMLElement | null>): ShellMetrics {
  const [width, setWidth] = useState(() => measure(ref.current) ?? 1440);

  useEffect(() => {
    const element = ref.current;
    const apply = (next: number) => {
      if (!Number.isFinite(next) || next <= 0) return;
      setWidth(next);
    };
    if (element) apply(element.clientWidth);

    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      apply(entry.contentRect.width);
    });
    if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  const shellClass = shellClassForWidth(width);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.shellClass = shellClass;
    }
  }, [shellClass]);

  return { shellClass, width };
}

/** Class-only projection; one measurement path (`useShellMetrics`). */
export function useShellClass(ref: RefObject<HTMLElement | null>): ShellClass {
  return useShellMetrics(ref).shellClass;
}

/**
 * Clamp one rail width to its bounds. `56` (and anything under 160) is the
 * collapsed size; junk input falls back to the smallest expanded width, since
 * this function is class-agnostic (the class defaults are applied by
 * `resolveRailSizes`/`guardSizes`, which know the class).
 */
export function clampRailSize(side: RailSide, size: number): { size: number; collapsed: boolean } {
  const bounds = RAIL_BOUNDS[side];
  if (!Number.isFinite(size) || size <= 0) return { size: bounds.min, collapsed: false };
  if (size === RAIL_COLLAPSED) return { size: RAIL_COLLAPSED, collapsed: true };
  if (size < 160) return { size: RAIL_COLLAPSED, collapsed: true };
  return { size: Math.min(bounds.max, Math.max(bounds.min, size)), collapsed: false };
}
