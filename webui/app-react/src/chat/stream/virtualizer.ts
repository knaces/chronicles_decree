// Sealed-turn virtualizer (ui-chat-stream.md 6.3). The only virtualizer in the
// app: it is disabled below the threshold and passed the sealed item array
// unchanged, so its identity (memoized on the projection) can anchor
// measurements. The hot region below the list is never virtualized. Items only
// have to carry a stable `key`, so the history index reuses this hook instead of
// adding a second virtualizer (ui-remaining-surfaces.md 13 P5.4a D-4a-6).

import { useMemo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";

export const SEALED_OVERSCAN = 6;
/** Fallback row estimate until `measureElement` reports a real height. */
export const SEALED_ESTIMATE_SIZE = 96;

export interface SealedVirtualizerHandle {
  virtualizer: Virtualizer<HTMLElement, Element>;
  virtualItems: VirtualItem[];
  measure(): void;
  scrollToIndex(index: number, opts?: { align: "center" }): void;
  indexForTurnKey(key: string): number | undefined;
}

export function useSealedVirtualizer(opts: {
  enabled: boolean;
  items: readonly { key: string }[];
  getScrollElement(): HTMLElement | null;
  estimateSize?: number;
}): SealedVirtualizerHandle | null {
  const { enabled, items, getScrollElement } = opts;
  const estimate = opts.estimateSize ?? SEALED_ESTIMATE_SIZE;

  // Derived only when the item array identity changes; never per render.
  const keyIndex = useMemo(() => {
    const index = new Map<string, number>();
    items.forEach((item, position) => index.set(item.key, position));
    return index;
  }, [items]);

  const virtualizer = useVirtualizer<HTMLElement, Element>({
    count: enabled ? items.length : 0,
    getScrollElement,
    estimateSize: () => estimate,
    overscan: SEALED_OVERSCAN,
    getItemKey: (index) => items[index]?.key ?? index,
    enabled,
  });

  return useMemo<SealedVirtualizerHandle | null>(() => {
    if (!enabled) return null;
    return {
      virtualizer,
      // A getter keeps the window fresh while the handle stays stable.
      get virtualItems() {
        return virtualizer.getVirtualItems();
      },
      measure() {
        virtualizer.measure();
      },
      scrollToIndex(index, scrollOpts) {
        virtualizer.scrollToIndex(index, scrollOpts);
      },
      indexForTurnKey(key) {
        return keyIndex.get(key);
      },
    };
  }, [enabled, virtualizer, keyIndex]);
}
