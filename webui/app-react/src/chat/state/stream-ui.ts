// Memory-only chat stream UI state (ui-chat-stream.md 7). No persist, no
// localStorage key, no server row, no fetch: per-row expansion, focus, and the
// pending scroll target live for the life of one stream mount. The zustand
// store is created here and never rehydrated; `ChatStream` owns one instance
// per mount and A2 cards consume it through the selector hook.

import { useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

export interface PendingScroll {
  turnKey: string;
  highlightUntil: number;
}

export interface StreamUiState {
  /** Row id -> reasoning expanded. */
  reasoning: Record<string, boolean>;
  /** Row id -> media expanded. */
  media: Record<string, boolean>;
  focusedRow: number | null;
  pendingScroll: PendingScroll | null;
}

export interface StreamUiStore {
  getState(): StreamUiState;
  setState(next: Partial<StreamUiState>): void;
  subscribe(listener: (state: StreamUiState) => void): () => void;
  toggleReasoning(rowId: number): void;
  toggleMedia(rowId: number): void;
  setFocusedRow(rowId: number | null): void;
  setPendingScroll(target: PendingScroll): void;
  clearPendingScroll(): void;
}

function initialState(): StreamUiState {
  return { reasoning: {}, media: {}, focusedRow: null, pendingScroll: null };
}

function toggled(
  current: Record<string, boolean>,
  rowId: number,
): Record<string, boolean> {
  return { ...current, [rowId]: current[rowId] !== true };
}

export function createStreamUi(): StreamUiStore {
  const store: StoreApi<StreamUiState> = createStore<StreamUiState>()(() =>
    initialState(),
  );

  return {
    getState: () => store.getState(),
    setState: (next) => store.setState(next),
    subscribe: (listener) => store.subscribe((state) => listener(state)),
    toggleReasoning: (rowId) =>
      store.setState((state) => ({ reasoning: toggled(state.reasoning, rowId) })),
    toggleMedia: (rowId) =>
      store.setState((state) => ({ media: toggled(state.media, rowId) })),
    setFocusedRow: (rowId) => store.setState({ focusedRow: rowId }),
    setPendingScroll: (target) => store.setState({ pendingScroll: target }),
    clearPendingScroll: () => store.setState({ pendingScroll: null }),
  };
}

/**
 * Reactive read; selectors must return a stable value (a primitive or a map
 * reference), mirroring `state/rows.ts`.
 */
export function useStreamUiValue<T>(
  store: StreamUiStore,
  selector: (state: StreamUiState) => T,
): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}
