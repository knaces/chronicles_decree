// Composer textarea autosize (ui-composer-jobs.md C-2, P2-16).
// Content height is the model: the textarea grows from one row to
// `AUTOSIZE_MAX_ROWS`, capped at 30dvh, and scrolls internally past the cap.
// That internal scroll is the only `overflow-y` in the composer slice.
//
// The clamp is a pure function so the geometry is testable without layout;
// `useAutosize` only measures and writes `height`. It never animates and it
// never persists a height (the retired `layout.promptHeight` splitter is gone).

import { useLayoutEffect } from "react";
import type { RefObject } from "react";

export const AUTOSIZE_MIN_ROWS = 1;
export const AUTOSIZE_MAX_ROWS = 8;
export const AUTOSIZE_MAX_VIEWPORT_RATIO = 0.3;

/** Token-only fallback cap; the hook writes the measured value on mount. */
export const AUTOSIZE_MAX_HEIGHT_CSS =
  "min(30dvh, calc(8 * var(--ui-font-chat) * 1.5 + 2 * var(--ui-space-2)))";

const FALLBACK_FONT_SIZE = 16;

export interface AutosizeMeasure {
  scrollHeight: number;
  lineHeight: number;
  fontSize: number;
  paddingTop: number;
  paddingBottom: number;
  /** Window inner height; `0` disables the 30dvh cap (unmeasurable host). */
  viewportHeight: number;
}

export interface AutosizeOptions {
  minRows?: number;
  maxRows?: number;
  viewportHeight?: number;
}

function positive(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Clamped pixel height: `1..8` rows, then `min(30dvh, 8 rows + padding)`.
 * `scrollHeight` already includes the padding, so it is only clamped.
 */
export function autosizeHeight(
  measure: AutosizeMeasure,
  options: AutosizeOptions = {},
): number {
  const minRows = Math.max(1, Math.trunc(options.minRows ?? AUTOSIZE_MIN_ROWS));
  const maxRows = Math.max(minRows, Math.trunc(options.maxRows ?? AUTOSIZE_MAX_ROWS));
  const lineHeight =
    positive(measure.lineHeight) ||
    positive(measure.fontSize) * 1.5 ||
    FALLBACK_FONT_SIZE * 1.5;
  const padding = positive(measure.paddingTop) + positive(measure.paddingBottom);
  const min = lineHeight * minRows + padding;
  const viewport = positive(options.viewportHeight ?? measure.viewportHeight);
  const cap = viewport > 0 ? viewport * AUTOSIZE_MAX_VIEWPORT_RATIO : Number.POSITIVE_INFINITY;
  const max = Math.max(min, Math.min(cap, lineHeight * maxRows + padding));
  const content = positive(measure.scrollHeight);
  if (content === 0) return Math.round(min);
  return Math.round(Math.min(max, Math.max(min, content)));
}

function readMeasure(element: HTMLTextAreaElement, viewportHeight: number): AutosizeMeasure {
  const style = typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
  const px = (value: string | undefined): number => {
    const parsed = Number.parseFloat(value ?? "");
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return {
    scrollHeight: element.scrollHeight,
    // `line-height: normal` parses as NaN; `autosizeHeight` falls back to the
    // font size, so the clamp still holds before the theme resolves.
    lineHeight: px(style?.lineHeight),
    fontSize: px(style?.fontSize),
    paddingTop: px(style?.paddingTop),
    paddingBottom: px(style?.paddingBottom),
    viewportHeight,
  };
}

/** Writes the clamped height after input, draft restore, and window resize. */
export function useAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: AutosizeOptions = {},
): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const apply = (): void => {
      const viewport =
        positive(options.viewportHeight ?? 0) ||
        (typeof window !== "undefined" ? positive(window.innerHeight) : 0);
      const height = autosizeHeight(readMeasure(element, viewport), options);
      element.style.height = `${height}px`;
    };
    apply();
    if (typeof window === "undefined") return undefined;
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, [value, ref, options.minRows, options.maxRows, options.viewportHeight]);
}
