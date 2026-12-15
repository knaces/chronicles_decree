// Guided split body (ui-collections-guided.md 9.1, 9.6). The window body is a
// container-query context, not a viewport media query: the floating window can
// be narrower than the screen, so the measured *body* width picks the layout.
//
// `guidedLayoutFor` is pure so the three thresholds are testable without
// layout; `useContainerWidth` is the one measurement seam (ResizeObserver in
// the app, an explicit `initialWidth` in happy-dom tests). A zero measurement is
// ignored, so the first paint keeps the caller's width instead of flipping to
// the stacked branch.

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactElement, ReactNode, RefObject } from "react";
import { Button } from "@mantine/core";

export type GuidedLayout = "wide" | "narrow" | "stacked";

/**
 * The body layout for a measured width: >=1100 two wide panes, 760-1099 two
 * narrow panes, <760 one stacked column (plan 9.1).
 */
export function guidedLayoutFor(width: number): GuidedLayout {
  if (width >= 1100) return "wide";
  if (width >= 760) return "narrow";
  return "stacked";
}

/**
 * Tracks one element's inline width; `initialWidth` is the test seam and the
 * first-paint value, and an observer that reports 0 never overrides it.
 */
export function useContainerWidth(
  ref: RefObject<HTMLElement | null>,
  initialWidth = 0,
): number {
  const [width, setWidth] = useState(initialWidth);

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    if (typeof ResizeObserver !== "function") {
      const measured = element.clientWidth;
      if (measured > 0) setWidth(measured);
      return undefined;
    }
    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width ?? element.clientWidth;
      if (measured > 0) setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}

/** Wide: inputs clamp to 34% with a 320px floor (plan 9.1). */
const WIDE_COLUMNS = "minmax(320px, 34%) minmax(0, 1fr)";

/** Narrow: inputs clamp to min(420px, 36%) with a 300px floor (plan 9.1). */
const NARROW_COLUMNS = "minmax(300px, min(420px, 36%)) minmax(0, 1fr)";

const BODY_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: WIDE_COLUMNS,
  gap: "var(--ui-space-3)",
  minWidth: 0,
  minHeight: 0,
  flex: "1 1 auto",
  overflow: "hidden",
};

// Two panes own their own scroll on a two-pane body.
const PANE_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  minWidth: 0,
  minHeight: 0,
  overflowY: "auto",
};

// One column: the outer body is the only scroll owner and the panes never
// scroll independently (plan 9.1).
const STACK_BODY_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr)",
  gap: "var(--ui-space-2)",
  minWidth: 0,
  minHeight: 0,
  flex: "1 1 auto",
  overflowY: "auto",
};

const STACK_PANE_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  minWidth: 0,
  overflow: "visible",
};

export interface GuidedSplitProps {
  layout: GuidedLayout;
  inputs: ReactNode;
  requests: ReactNode;
  /** The current step's request count; drives `View requests (N)`. */
  requestCount: number;
}

/**
 * The window body: two panes at >=760 and one column below, with a
 * `View requests (N)` jump to the log in the stacked branch.
 */
export function GuidedSplit({
  layout,
  inputs,
  requests,
  requestCount,
}: GuidedSplitProps): ReactElement {
  const logRef = useRef<HTMLDivElement | null>(null);

  if (layout === "stacked") {
    return (
      <div data-guided-layout="stacked" style={STACK_BODY_STYLE}>
        <div data-guided-pane="inputs" style={STACK_PANE_STYLE}>
          {inputs}
        </div>
        {requestCount > 0 ? (
          <Button
            variant="default"
            size="compact-sm"
            data-guided-jump
            onClick={() => {
              const target = logRef.current;
              if (target !== null && typeof target.scrollIntoView === "function") {
                target.scrollIntoView({ block: "start" });
              }
            }}
          >
            {`View requests (${requestCount})`}
          </Button>
        ) : null}
        <div data-guided-pane="requests" ref={logRef} style={STACK_PANE_STYLE}>
          {requests}
        </div>
      </div>
    );
  }

  return (
    <div
      data-guided-layout={layout}
      style={{
        ...BODY_STYLE,
        gridTemplateColumns: layout === "wide" ? WIDE_COLUMNS : NARROW_COLUMNS,
      }}
    >
      <div data-guided-pane="inputs" style={PANE_STYLE}>
        {inputs}
      </div>
      <div data-guided-pane="requests" ref={logRef} style={PANE_STYLE}>
        {requests}
      </div>
    </div>
  );
}
