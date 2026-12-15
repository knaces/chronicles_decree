// Guided-origin change marks (ui-collections-guided.md 5.4, 6.1). A guided
// insert marks the host draft paths it wrote; `ChangeMarker` renders the variant
// shade for a marked path. The mark is deliberately not part of the draft: the
// baseline is the only dirty source, so a host Save or Discard moves the baseline
// and the caller clears the marks (`clearGuided`).
//
// Session-only: no persistence and no server row. Module-level, keyed by surface
// id, like `guided/store.ts`.

import { useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";

type MarksState = Record<string, ReadonlySet<string>>;

const EMPTY: ReadonlySet<string> = new Set<string>();

const marks = createStore<MarksState>()(() => ({}));

function subscribe(listener: () => void): () => void {
  return marks.subscribe(() => listener());
}

/** Adds guided-origin marks to `surfaceId`; repeated calls union, never reset. */
export function markGuided(surfaceId: string, paths: readonly string[]): void {
  if (paths.length === 0) return;
  marks.setState((state) => {
    const current = state[surfaceId] ?? EMPTY;
    let next: Set<string> | null = null;
    for (const path of paths) {
      if (current.has(path)) continue;
      next ??= new Set(current);
      next.add(path);
    }
    if (!next) return state;
    return { ...state, [surfaceId]: next };
  });
}

/** Drops every guided-origin mark of one surface (a host Save or Discard). */
export function clearGuided(surfaceId: string): void {
  marks.setState((state) => {
    if (!(surfaceId in state)) return state;
    const next = { ...state };
    delete next[surfaceId];
    return next;
    // `replace` is required: a merge would keep the removed surface key.
  }, true);
}

/** The marked paths of one surface; an unmarked surface is an empty set. */
export function guidedMarks(surfaceId: string): ReadonlySet<string> {
  return marks.getState()[surfaceId] ?? EMPTY;
}

/** Reactive single-path read for the field marker. */
export function useGuidedMark(surfaceId: string, path: string): boolean {
  return useSyncExternalStore(subscribe, () =>
    marks.getState()[surfaceId]?.has(path) === true,
  );
}
