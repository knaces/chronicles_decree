// Stream scroll pin controller (ui-chat-stream.md 6.2). One scroll owner: this
// module is the only writer of `scrollTop` in the stream subtree and never
// calls the imperative scroll-into-view API. Growth is rAF-coalesced,
// automatic scrolling is suppressed under reduced motion, and user gestures
// unpin before the threshold is crossed.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  RefObject,
  TouchEvent as ReactTouchEvent,
  UIEvent,
  WheelEvent as ReactWheelEvent,
} from "react";
import { STREAM_PIN_THRESHOLD } from "./project-stream";
import type { SealedVirtualizerHandle } from "./virtualizer";

const HIGHLIGHT_MS = 1500;

export type ScrollBehavior = "auto" | "smooth";

export interface PrependAnchor {
  rowId: number | null;
  offset: number;
}

export type RestoreResult = "restored" | "refreshed" | "missing";

export interface StreamScrollHandlers {
  onScroll(event: UIEvent<HTMLDivElement>): void;
  onWheelCapture(event: ReactWheelEvent<HTMLDivElement>): void;
  onTouchStartCapture(event: ReactTouchEvent<HTMLDivElement>): void;
  onKeyDownCapture(event: ReactKeyboardEvent<HTMLDivElement>): void;
}

export interface StreamScrollOptions {
  pendingTurns: number;
  reducedMotion?: boolean;
  virtualizer?: SealedVirtualizerHandle | null;
  /** Host loader for an unloaded target; `true` means a repaint is coming. */
  onRequestTurn?: (turnKey: string) => boolean | void;
  onNotice?: (message: "Turn not loaded" | "History refreshed") => void;
}

export interface StreamScroll {
  scrollRef: RefObject<HTMLDivElement | null>;
  isPinned: boolean;
  highlightTurnKey: string | null;
  scrollToLatest(opts?: { behavior?: ScrollBehavior }): void;
  send(): void;
  preserveOnSelection(): void;
  handleGrowth(): void;
  handleShrink(): void;
  scrollToTurn(turnKey: string): void;
  capturePrependAnchor(): PrependAnchor | null;
  restorePrependAnchor(anchor: PrependAnchor): RestoreResult;
  scrollHandlers: StreamScrollHandlers;
}

const UNPIN_KEYS = new Set(["PageUp", "ArrowUp", "Home"]);

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function distanceFromBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight;
}

function turnSelector(turnKey: string): string {
  return `[data-stream-turn="${turnKey}"]`;
}

export function useStreamScroll(options: StreamScrollOptions): StreamScroll {
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const [isPinned, setIsPinned] = useState(true);
  const [highlightTurnKey, setHighlightTurnKey] = useState<string | null>(null);
  const frameRef = useRef<number | null>(null);
  // A smooth scroll we started ourselves never unpins mid-animation.
  const programmaticRef = useRef(false);
  const touchStartRef = useRef<number | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // An accepted load request: center this turn once its page commits.
  const pendingTurnRef = useRef<string | null>(null);
  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  });

  const applyPinned = useCallback((next: boolean) => {
    if (pinnedRef.current === next) return;
    pinnedRef.current = next;
    setIsPinned(next);
  }, []);

  const scrollToLatest = useCallback(
    (opts?: { behavior?: ScrollBehavior }) => {
      const element = scrollRef.current;
      if (!element) return;
      const behavior: ScrollBehavior =
        reducedMotion || opts?.behavior !== "smooth" ? "auto" : "smooth";
      programmaticRef.current = behavior === "smooth";
      applyPinned(true);
      if (behavior === "smooth" && typeof element.scrollTo === "function") {
        element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
        return;
      }
      element.scrollTop = element.scrollHeight;
    },
    [applyPinned, reducedMotion],
  );

  const send = useCallback(() => {
    scrollToLatest({ behavior: "smooth" });
  }, [scrollToLatest]);

  const preserveOnSelection = useCallback(() => {
    // Selection and regenerate keep the pin and never scroll (6.2).
  }, []);

  /** Center a mounted turn; `false` when it is not mounted (virtualized out or unloaded). */
  const centerOnTurn = useCallback((turnKey: string): boolean => {
    const virtualizer = optionsRef.current.virtualizer;
    const index = virtualizer?.indexForTurnKey(turnKey);
    if (virtualizer && index !== undefined) {
      virtualizer.scrollToIndex(index, { align: "center" });
      virtualizer.measure();
      return true;
    }

    const element = scrollRef.current;
    const node = element?.querySelector<HTMLElement>(turnSelector(turnKey));
    if (!element || !node) return false;
    programmaticRef.current = false;
    element.scrollTop = Math.max(
      0,
      node.offsetTop - (element.clientHeight - node.offsetHeight) / 2,
    );
    return true;
  }, []);

  const handleGrowth = useCallback(() => {
    // A requested turn centers as soon as its page commits (6.2); the growth
    // that loaded it must not also drag the viewport back to the bottom.
    if (pendingTurnRef.current !== null) {
      if (centerOnTurn(pendingTurnRef.current)) {
        pendingTurnRef.current = null;
        return;
      }
    }
    if (!pinnedRef.current || reducedMotion) return;
    if (frameRef.current !== null) return;
    if (typeof requestAnimationFrame !== "function") {
      const element = scrollRef.current;
      if (element) element.scrollTop = element.scrollHeight;
      return;
    }
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const element = scrollRef.current;
      if (!element || !pinnedRef.current) return;
      element.scrollTop = element.scrollHeight;
    });
  }, [centerOnTurn, reducedMotion]);

  const handleShrink = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (!pinnedRef.current) return;
    programmaticRef.current = false;
    element.scrollTop = element.scrollHeight;
  }, []);

  const scrollToTurn = useCallback(
    (turnKey: string) => {
      applyPinned(false);
      if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
      setHighlightTurnKey(turnKey);
      highlightTimer.current = setTimeout(() => {
        highlightTimer.current = null;
        setHighlightTurnKey(null);
      }, HIGHLIGHT_MS);

      pendingTurnRef.current = null;
      if (centerOnTurn(turnKey)) return;

      // Load pages first (6.2): a host that accepts the request repaints the
      // target itself, so the notice is only for a target nothing can load.
      const request = optionsRef.current.onRequestTurn;
      if (request && request(turnKey) === true) {
        // Accepted: `handleGrowth` centers the row as soon as the pages commit.
        pendingTurnRef.current = turnKey;
        return;
      }
      optionsRef.current.onNotice?.("Turn not loaded");
    },
    [applyPinned, centerOnTurn],
  );

  const capturePrependAnchor = useCallback((): PrependAnchor | null => {
    const element = scrollRef.current;
    if (!element) return null;
    for (const row of element.querySelectorAll<HTMLElement>("[data-stream-row]")) {
      if (row.offsetTop + row.offsetHeight <= element.scrollTop) continue;
      const id = Number(row.dataset.streamRow);
      return {
        rowId: Number.isFinite(id) ? id : null,
        offset: element.scrollTop - row.offsetTop,
      };
    }
    return { rowId: null, offset: 0 };
  }, []);

  const restorePrependAnchor = useCallback(
    (anchor: PrependAnchor): RestoreResult => {
      const element = scrollRef.current;
      if (!element) return "missing";
      if (anchor.rowId !== null) {
        const row = element.querySelector<HTMLElement>(
          `[data-stream-row="${anchor.rowId}"]`,
        );
        if (row) {
          element.scrollTop = Math.max(0, row.offsetTop - anchor.offset);
          return "restored";
        }
      }
      element.scrollTop = element.scrollHeight - element.clientHeight;
      optionsRef.current.onNotice?.("History refreshed");
      return "refreshed";
    },
    [],
  );

  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const atBottom = distanceFromBottom(element) <= STREAM_PIN_THRESHOLD;
    if (programmaticRef.current) {
      if (atBottom) programmaticRef.current = false;
      return;
    }
    applyPinned(atBottom);
  }, [applyPinned]);

  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (event.deltaY >= 0) return;
      programmaticRef.current = false;
      applyPinned(false);
    },
    [applyPinned],
  );

  const handleTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      touchStartRef.current = event.touches[0]?.clientY ?? null;
    },
    [],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!UNPIN_KEYS.has(event.key)) return;
      programmaticRef.current = false;
      applyPinned(false);
    },
    [applyPinned],
  );

  const scrollHandlers = useMemo<StreamScrollHandlers>(
    () => ({
      onScroll: handleScroll,
      onWheelCapture: handleWheel,
      onTouchStartCapture: handleTouchStart,
      onKeyDownCapture: handleKeyDown,
    }),
    [handleScroll, handleWheel, handleTouchStart, handleKeyDown],
  );

  // An upward drag unpins before the threshold test can pass; the passive
  // touchmove listener is owned here so unmount always removes it.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onTouchMove = (event: TouchEvent): void => {
      const start = touchStartRef.current;
      if (start === null) return;
      const current = event.touches[0]?.clientY;
      if (current === undefined || current >= start) return;
      programmaticRef.current = false;
      applyPinned(false);
    };
    const clearTouch = (): void => {
      touchStartRef.current = null;
    };
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("touchend", clearTouch, { passive: true });
    element.addEventListener("touchcancel", clearTouch, { passive: true });
    return () => {
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("touchend", clearTouch);
      element.removeEventListener("touchcancel", clearTouch);
    };
  }, [applyPinned]);

  // Initial mount (and therefore chat switch / branch, which remount) pins.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    programmaticRef.current = false;
    element.scrollTop = element.scrollHeight;
    applyPinned(true);
  }, [applyPinned]);

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
      pendingTurnRef.current = null;
    };
  }, []);

  return useMemo<StreamScroll>(
    () => ({
      scrollRef,
      isPinned,
      highlightTurnKey,
      scrollToLatest,
      send,
      preserveOnSelection,
      handleGrowth,
      handleShrink,
      scrollToTurn,
      capturePrependAnchor,
      restorePrependAnchor,
      scrollHandlers,
    }),
    [
      isPinned,
      highlightTurnKey,
      scrollToLatest,
      send,
      preserveOnSelection,
      handleGrowth,
      handleShrink,
      scrollToTurn,
      capturePrependAnchor,
      restorePrependAnchor,
      scrollHandlers,
    ],
  );
}
