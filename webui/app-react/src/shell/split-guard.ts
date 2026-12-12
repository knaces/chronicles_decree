// Pure resize guard (ui-foundation.md 7.4). No React, no store: SplitWorkspace
// runs every proposed pane size through `guardSizes` before it is rendered or
// persisted, so no code path can paint a rail below 56 or a center below 560.

import {
  CENTER_MIN,
  CLASS_DEFAULTS,
  RAIL_BOUNDS,
  RAIL_COLLAPSED,
  SPLITTER_CHROME,
  clampRailSize,
} from "./responsive";
import type { RailSide, ShellClass } from "./responsive";
import { resolveRailSizes } from "./layout-state";
import type { ClassLayout, LayoutRow } from "./layout-state";

export interface RailSizes {
  left: number;
  right: number;
}

export interface GuardContext {
  containerWidth: number;
  shellClass: ShellClass;
  /** The side the user is dragging; undefined means no side is privileged. */
  side?: RailSide;
  lastExpanded?: Partial<RailSizes>;
}

export interface GuardResult {
  left: number;
  right: number;
  lastExpanded: Partial<RailSizes>;
  collapsed: Record<RailSide, boolean>;
  warning?: string;
}

function clampToBounds(side: RailSide, size: number): number {
  const bounds = RAIL_BOUNDS[side];
  if (!Number.isFinite(size) || size <= 0) return bounds.min;
  return Math.min(bounds.max, Math.max(bounds.min, size));
}

/** Center pane width once both rails and the two handle slots are removed. */
export function centerWidth(left: number, right: number, containerWidth: number): number {
  return containerWidth - left - right - SPLITTER_CHROME;
}

/**
 * One Splitter pane size as pixels. `"260px"` -> 260, `260` -> 260,
 * `"40%"` -> round(containerWidth * 0.4), `"1.5rem"` -> 24, junk -> fallback.
 */
export function toPixels(size: unknown, containerWidth: number, fallback: number): number {
  if (typeof size === "number") return Number.isFinite(size) ? size : fallback;
  if (typeof size !== "string") return fallback;
  const text = size.trim();
  if (text === "") return fallback;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|%|rem)?$/i.exec(text);
  if (!match) return fallback;
  const value = Number.parseFloat(match[1]);
  const unit = match[2]?.toLowerCase();
  if (!unit || unit === "px") return value;
  if (unit === "rem") return value * 16;
  if (!Number.isFinite(containerWidth)) return fallback;
  return Math.round((containerWidth * value) / 100);
}

/**
 * Clamp/snap both rails, then protect the center. Never throws and never
 * returns a rail below `RAIL_COLLAPSED`; `warning` only appears when even two
 * collapsed rails cannot leave 560px of center (a defensive branch: the
 * `overlay` class unmounts the Splitter below 960).
 */
export function guardSizes(proposed: RailSizes, ctx: GuardContext): GuardResult {
  const defaults = CLASS_DEFAULTS[ctx.shellClass];
  const lastExpanded: Partial<RailSizes> = { ...ctx.lastExpanded };

  // The class default is the only fallback that knows the class; a non-finite
  // or non-positive proposal is a broken measurement, not a user width.
  const measured = (side: RailSide): number => {
    const raw = proposed[side];
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
    return defaults[side];
  };

  const settle = (side: RailSide): number => {
    const raw = measured(side);
    const clamped = clampRailSize(side, raw);
    if (clamped.collapsed && lastExpanded[side] === undefined) {
      lastExpanded[side] = clampToBounds(side, raw);
    }
    return clamped.size;
  };

  let left = settle("left");
  let right = settle("right");

  const collapse = (side: RailSide): void => {
    if (lastExpanded[side] === undefined) {
      lastExpanded[side] = clampToBounds(side, measured(side));
    }
    if (side === "left") left = RAIL_COLLAPSED;
    else right = RAIL_COLLAPSED;
  };

  if (centerWidth(left, right, ctx.containerWidth) < CENTER_MIN) {
    // The dragged side gives way first; with no side, the wider rail does
    // (ties collapse the right rail).
    collapse(ctx.side ?? (left > right ? "left" : "right"));
    if (centerWidth(left, right, ctx.containerWidth) < CENTER_MIN) {
      collapse(left === RAIL_COLLAPSED ? "right" : "left");
      return {
        left,
        right,
        lastExpanded,
        collapsed: { left: left === RAIL_COLLAPSED, right: right === RAIL_COLLAPSED },
        warning: `center-guard:${centerWidth(left, right, ctx.containerWidth)}`,
      };
    }
  }

  return {
    left,
    right,
    lastExpanded,
    collapsed: { left: left === RAIL_COLLAPSED, right: right === RAIL_COLLAPSED },
  };
}

export interface DragFinalizeInput {
  /** The live pane sizes at drag end (`toPixels` output, left/right only). */
  sizes: RailSizes;
  containerWidth: number;
  /** The class the drag started in; the one every in-drag write used. */
  startClass: ShellClass;
  /** The class the shell is in now (the class a resize can switch to). */
  liveClass: ShellClass;
  /** The layout row as stored, for the live class' baseline. */
  stored: LayoutRow | undefined;
}

export interface DragFinalize {
  /** The class the patch belongs to; always the live class. */
  class: ShellClass;
  patch: ClassLayout;
}

/**
 * The class a drag latches to: the start class while the pointer is down, so a
 * breakpoint crossing mid-drag cannot move the panes under the pointer or land
 * a write on the class the shell just left.
 */
export function latchShellClass(
  startClass: ShellClass,
  liveClass: ShellClass,
  dragging: boolean,
): ShellClass {
  return dragging ? startClass : liveClass;
}

/**
 * The one write a resize end may emit after a class switch. When the class did
 * not change the patch is empty (the in-drag writes already covered it). When
 * it did, the live class' stored sizes are the baseline: only a rail/lastExpanded
 * value the user actually produced (clamped under the live class) is returned,
 * so a breakpoint crossing never rewrites a size to its own default.
 */
export function finalizeDrag(input: DragFinalizeInput): DragFinalize {
  const { sizes, containerWidth, startClass, liveClass, stored } = input;
  if (startClass === liveClass) return { class: liveClass, patch: {} };

  const baseline = resolveRailSizes(stored, liveClass);
  const guarded = guardSizes(sizes, {
    containerWidth,
    shellClass: liveClass,
    lastExpanded: baseline.lastExpanded,
  });

  const patch: ClassLayout = {};
  if (guarded.left !== baseline.left) patch.left = guarded.left;
  if (guarded.right !== baseline.right) patch.right = guarded.right;
  const lastExpanded: Partial<RailSizes> = {};
  for (const side of ["left", "right"] as const) {
    const value = guarded.lastExpanded[side];
    if (value !== undefined && value !== baseline.lastExpanded[side]) lastExpanded[side] = value;
  }
  if (Object.keys(lastExpanded).length > 0) patch.lastExpanded = lastExpanded;

  return { class: liveClass, patch };
}
