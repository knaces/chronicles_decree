// `--ui-dock-offset` writer (ui-composer-jobs.md C-1, P2-12).
// The composer is the only writer: it measures its own height with one
// ResizeObserver and publishes it on the shell root so the job dock can sit
// above it. Runtime only, never persisted; unmount resets to `0px` so a
// composer-less surface leaves the dock at its own margin.

import { useEffect } from "react";
import type { RefObject } from "react";

export const DOCK_OFFSET_VAR = "--ui-dock-offset";

export function dockOffsetValue(height: number): string {
  const safe = Number.isFinite(height) && height > 0 ? Math.round(height) : 0;
  return `${safe}px`;
}

export interface DockOffsetOptions {
  /** Injected for tests; defaults to the global document. */
  document?: Document;
  /** Injected observer factory; defaults to `ResizeObserver`. */
  createObserver?: (callback: ResizeObserverCallback) => ResizeObserver;
}

export function useDockOffset(
  ref: RefObject<HTMLElement | null>,
  options: DockOffsetOptions = {},
): void {
  useEffect(() => {
    const doc = options.document ?? (typeof document === "undefined" ? undefined : document);
    const root = doc?.documentElement;
    if (!root) return undefined;

    const write = (height: number): void => {
      root.style.setProperty(DOCK_OFFSET_VAR, dockOffsetValue(height));
    };
    const element = ref.current;
    const makeObserver = options.createObserver ?? ((callback) => new ResizeObserver(callback));

    let observer: ResizeObserver | undefined;
    if (element) {
      write(element.getBoundingClientRect().height);
      if (typeof ResizeObserver === "function" || options.createObserver) {
        observer = makeObserver((entries) => {
          const entry = entries[0];
          if (!entry) return;
          write(entry.contentRect.height);
        });
        observer.observe(element);
      }
    }

    return () => {
      observer?.disconnect();
      root.style.setProperty(DOCK_OFFSET_VAR, dockOffsetValue(0));
    };
  }, [ref, options.document, options.createObserver]);
}
