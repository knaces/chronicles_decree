// Memory-only stream UI store (ui-chat-stream.md 7): no persist middleware, no
// localStorage key, no server row.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStreamUi } from "./stream-ui";
import type { StreamUiState } from "./stream-ui";

interface StorageProbe {
  getItem: ReturnType<typeof vi.fn>;
  setItem: ReturnType<typeof vi.fn>;
  removeItem: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  key: ReturnType<typeof vi.fn>;
  length: number;
}

let storage: StorageProbe;

beforeEach(() => {
  storage = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    key: vi.fn(() => null),
    length: 0,
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
});

describe("createStreamUi", () => {
  it("toggles reasoning per row id", () => {
    const store = createStreamUi();
    store.toggleReasoning(7);
    expect(store.getState().reasoning).toEqual({ 7: true });
    store.toggleReasoning(9);
    expect(store.getState().reasoning).toEqual({ 7: true, 9: true });
    store.toggleReasoning(7);
    expect(store.getState().reasoning).toEqual({ 7: false, 9: true });
  });

  it("toggles media independently of reasoning", () => {
    const store = createStreamUi();
    store.toggleMedia(3);
    store.toggleReasoning(3);
    expect(store.getState().media).toEqual({ 3: true });
    expect(store.getState().reasoning).toEqual({ 3: true });
    store.toggleMedia(3);
    expect(store.getState().media).toEqual({ 3: false });
  });

  it("tracks the focused row", () => {
    const store = createStreamUi();
    store.setFocusedRow(12);
    expect(store.getState().focusedRow).toBe(12);
    store.setFocusedRow(null);
    expect(store.getState().focusedRow).toBeNull();
  });

  it("sets and clears the pending scroll target", () => {
    const store = createStreamUi();
    const target = { turnKey: "turn:4", highlightUntil: 1500 };
    store.setPendingScroll(target);
    expect(store.getState().pendingScroll).toEqual(target);
    store.clearPendingScroll();
    expect(store.getState().pendingScroll).toBeNull();
  });

  it("notifies subscribers on every transition", () => {
    const store = createStreamUi();
    const seen: StreamUiState[] = [];
    const unsubscribe = store.subscribe((state) => seen.push(state));
    store.toggleReasoning(1);
    store.setFocusedRow(2);
    unsubscribe();
    store.toggleMedia(3);
    expect(seen).toHaveLength(2);
    expect(seen[0].reasoning).toEqual({ 1: true });
    expect(seen[1].focusedRow).toBe(2);
  });

  it("has no persist API and writes no storage key", () => {
    const store = createStreamUi();
    store.toggleReasoning(1);
    store.toggleMedia(1);
    store.setFocusedRow(1);
    store.setPendingScroll({ turnKey: "turn:1", highlightUntil: 1500 });
    store.clearPendingScroll();

    expect(Object.keys(store).sort()).toEqual([
      "clearPendingScroll",
      "getState",
      "setFocusedRow",
      "setPendingScroll",
      "setState",
      "subscribe",
      "toggleMedia",
      "toggleReasoning",
    ]);
    expect("persist" in store).toBe(false);
    expect(store.getState()).not.toHaveProperty("persist");
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  });
});
