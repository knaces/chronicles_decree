// The one split workspace (ui-foundation.md 7.1, 7.4; Phase 2 U-1 fallback).
//
// Controlled all-px `sizes` [left, center, right]: `Splitter` 9.9.1 has no
// per-pane `size` and no `defaultSizes`, so the centre is
// `containerWidth - left - right - 16` recomputed on every container change.
// Rails are normal controlled sizes; `collapsible` and `collapse` are never
// used (C-03) and 56px is the pane `min`. Handles keep Mantine's behavior and
// add only `aria-label`: the ESM spreads custom handle props before the hook's
// (`...handleOthers, ...handleProps`) and the hook never sets `aria-label`, so
// the label survives; role/tabIndex/keyboard stay the hook's.
//
// A drag latches the shell class it started in (`onResizeStart`), so a
// breakpoint crossing mid-drag keeps both the rendered sizes and every write on
// that class. `onResizeEnd` then emits at most one `finalizeDrag` patch for the
// live class, naming only values the user produced.
//
// Under `overlay` no Splitter is rendered at all (drawers own the rails), so the
// 560 center guard is arithmetically unreachable. No CSS file, no !important,
// no second splitter.

import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Splitter } from "@mantine/core";
import type { SplitterPaneSize } from "@mantine/hooks";
import { CENTER_MIN, RAIL_BOUNDS, RAIL_COLLAPSED } from "./responsive";
import type { RailSide, ShellClass } from "./responsive";
import {
  centerWidth,
  finalizeDrag,
  guardSizes,
  latchShellClass,
  toPixels,
} from "./split-guard";
import { resolveRailSizes } from "./layout-state";
import type { ClassLayout, LayoutRow } from "./layout-state";

export interface SplitWorkspaceProps {
  shellClass: ShellClass;
  containerWidth: number;
  row: LayoutRow | undefined;
  /** Writes under `cls`: the latched drag class, or the live class on an end. */
  onResize(cls: ShellClass, side: RailSide, patch: ClassLayout): void;
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
  leftLabel?: string;
  rightLabel?: string;
}

const ROOT_STYLE = { flex: 1, minHeight: 0, minWidth: 0, display: "flex" } as const;

export function SplitWorkspace(props: SplitWorkspaceProps): ReactElement {
  const { shellClass, containerWidth, row, onResize } = props;
  // The class the pointer went down in; `null` means no drag is active.
  const [dragClass, setDragClass] = useState<ShellClass | null>(null);

  useEffect(() => {
    // A drag cannot outlive the Splitter: `overlay` unmounts it, so a pointer
    // still latched afterwards would guard and write the wrong class.
    if (shellClass === "overlay") setDragClass(null);
  }, [shellClass]);

  const dragging = dragClass !== null;
  const activeClass = latchShellClass(dragClass ?? shellClass, shellClass, dragging);
  const resolved = resolveRailSizes(row, activeClass);
  const left = resolved.left;
  const right = resolved.right;
  const centerPx = Math.max(0, centerWidth(left, right, containerWidth));

  if (shellClass === "overlay") {
    return (
      <div data-ui-surface="split-workspace" data-shell-overlay="true" style={ROOT_STYLE}>
        {props.center}
      </div>
    );
  }

  const handle = (next: SplitterPaneSize[]): void => {
    const nextLeft = toPixels(next[0], containerWidth, left);
    const nextRight = toPixels(next[2], containerWidth, right);
    const deltaLeft = Math.abs(nextLeft - left);
    const deltaRight = Math.abs(nextRight - right);
    if (deltaLeft === 0 && deltaRight === 0) return;
    // The side that moved most is the dragged one (redistribution can move the
    // neighbor a little); ties go left.
    const side: RailSide = deltaLeft >= deltaRight ? "left" : "right";
    const guarded = guardSizes(
      { left: nextLeft, right: nextRight },
      { containerWidth, shellClass: activeClass, side, lastExpanded: resolved.lastExpanded },
    );
    const patch: ClassLayout = {};
    if (guarded.left !== left) patch.left = guarded.left;
    if (guarded.right !== right) patch.right = guarded.right;
    if (Object.keys(guarded.lastExpanded).length > 0) patch.lastExpanded = guarded.lastExpanded;
    if (Object.keys(patch).length === 0) return;
    onResize(activeClass, side, patch);
  };

  const dragStart = (): void => {
    setDragClass(shellClass);
  };

  const dragEnd = (handleIndex: number, sizes: SplitterPaneSize[]): void => {
    const started = dragClass;
    setDragClass(null);
    if (started === null) return;
    const ended = finalizeDrag({
      sizes: {
        left: toPixels(sizes[0], containerWidth, left),
        right: toPixels(sizes[2], containerWidth, right),
      },
      containerWidth,
      startClass: started,
      liveClass: shellClass,
      stored: row,
    });
    if (Object.keys(ended.patch).length === 0) return;
    // Handle 0 sits between the left rail and the center, 1 between the
    // center and the right rail.
    onResize(ended.class, handleIndex === 1 ? "right" : "left", ended.patch);
  };

  return (
    <div
      data-ui-surface="split-workspace"
      data-split-left={left}
      data-split-right={right}
      data-split-center={centerPx}
      style={ROOT_STYLE}
    >
      <Splitter
        sizes={[`${left}px`, `${centerPx}px`, `${right}px`]}
        lineSize={1}
        withHandle={false}
        resetOnDoubleClick
        onSizeChange={handle}
        onResizeStart={dragStart}
        onResizeEnd={dragEnd}
        style={{ flex: 1, minWidth: 0, minHeight: 0 }}
        getHandleProps={(index) =>
          index === 0
            ? { "aria-label": props.leftLabel ?? "Resize left rail" }
            : { "aria-label": props.rightLabel ?? "Resize right rail" }
        }
      >
        <Splitter.Pane
          defaultSize={`${left}px`}
          min={`${RAIL_COLLAPSED}px`}
          max={`${RAIL_BOUNDS.left.max}px`}
        >
          {props.left}
        </Splitter.Pane>
        <Splitter.Pane defaultSize="100%" min={`${CENTER_MIN}px`}>
          {props.center}
        </Splitter.Pane>
        <Splitter.Pane
          defaultSize={`${right}px`}
          min={`${RAIL_COLLAPSED}px`}
          max={`${RAIL_BOUNDS.right.max}px`}
        >
          {props.right}
        </Splitter.Pane>
      </Splitter>
    </div>
  );
}
