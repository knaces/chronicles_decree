// Live-tail border (ui-foundation.md 12, F-12). ONLY the current-tail module
// may import this file; history and sealed tail groups never do, so historical
// turns never animate. `BorderAnimate` is used here and nowhere else.
//
// `pending` -> beam, `streaming` -> draw at the stage ratio, `failed`/`final`
// -> children rendered unwrapped (the border is never mounted). Reduced motion
// (the prop, else the media query) forces `animate={false}` while
// `respectReducedMotion` stays true. The ring is absolutely positioned over the
// existing card box, so it adds no layout height.

import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { BorderAnimate } from "@gfazioli/mantine-border-animate";

export type LiveTailState = "pending" | "streaming" | "failed" | "final";

export interface LiveTailProgress {
  steps: number;
  done: number;
}

export interface LiveTailBorderProps {
  state: LiveTailState;
  progress?: LiveTailProgress;
  radius?: string | number;
  reducedMotion?: boolean;
  children?: ReactNode;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** `steps <= 0` is 0; streaming never reports a full ring (cap 0.99). */
export function liveTailProgress(progress?: LiveTailProgress): number {
  if (!progress || progress.steps <= 0) return 0;
  const ratio = progress.done / progress.steps;
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(Math.max(ratio, 0), 0.99);
}

function systemPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

export function LiveTailBorder({
  state,
  progress,
  radius,
  reducedMotion,
  children,
}: LiveTailBorderProps): ReactElement {
  const [systemReduced, setSystemReduced] = useState(systemPrefersReducedMotion);

  useEffect(() => {
    if (reducedMotion !== undefined) return;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const handler = (event: MediaQueryListEvent) => setSystemReduced(event.matches);
    query.addEventListener?.("change", handler);
    return () => query.removeEventListener?.("change", handler);
  }, [reducedMotion]);

  if (state === "failed" || state === "final") return <>{children}</>;

  const reduced = reducedMotion ?? systemReduced;
  const common = {
    animate: !reduced,
    respectReducedMotion: true,
    offset: -1,
    borderWidth: 2,
    radius,
  } as const;

  if (state === "pending") {
    return (
      <BorderAnimate variant="beam" {...common}>
        {children}
      </BorderAnimate>
    );
  }

  return (
    <BorderAnimate variant="draw" progress={liveTailProgress(progress)} {...common}>
      {children}
    </BorderAnimate>
  );
}
