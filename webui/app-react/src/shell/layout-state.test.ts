import { afterEach, describe, expect, it, vi } from "vitest";
import type { RowState, RowStore } from "../host/ui-state-row";
import {
  LAYOUT_WRITE_DEBOUNCE_MS,
  bindLayoutLifecycle,
  createLayoutWriter,
  resolveRailSizes,
} from "./layout-state";
import type { LayoutRow } from "./layout-state";

/**
 * Minimal RowStore fake: `patch` merges at the top level (the layout row is
 * one level deep), `flush` records that the transport was awaited. The shared
 * `src/test/rows.ts` fixture does not exist in this change set.
 */
function fakeRowStore(initial?: unknown) {
  let value = initial;
  const patches: Record<string, unknown>[] = [];
  const flushes: number[] = [];

  const read = (): RowState => ({
    value,
    revision: 0,
    schemaVersion: 1,
    pending: false,
    status: "idle",
  });

  const store: RowStore = {
    address: { namespace: "layout", key: "shell", scope: "ui" },
    getState: read,
    subscribe: () => () => {},
    rehydrate: () => {},
    applyRemote: () => {},
    set: (next) => {
      value = next;
    },
    patch: (patchValue) => {
      patches.push(patchValue);
      const base =
        typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
      value = { ...base, ...patchValue };
    },
    flush: async () => {
      flushes.push(1);
    },
    destroy: () => {},
  };

  return { store, patches, flushes };
}

describe("resolveRailSizes", () => {
  it("falls back to class defaults for a missing row", () => {
    expect(resolveRailSizes(undefined, "xl")).toEqual({
      left: 300,
      right: 340,
      collapsed: { left: false, right: false },
      lastExpanded: {},
    });
  });

  it("falls back to class defaults for an empty row", () => {
    expect(resolveRailSizes({}, "wide")).toEqual({
      left: 260,
      right: 300,
      collapsed: { left: false, right: false },
      lastExpanded: {},
    });
  });

  it("applies a per-class override", () => {
    const result = resolveRailSizes({ wide: { left: 320, right: 280 } }, "wide");
    expect(result.left).toBe(320);
    expect(result.right).toBe(280);
  });

  it("keeps a stored 56 collapsed", () => {
    const result = resolveRailSizes({ laptop: { right: 56 } }, "laptop");
    expect(result.right).toBe(56);
    expect(result.collapsed).toEqual({ left: false, right: true });
  });

  it("clamps a stored oversized rail", () => {
    expect(resolveRailSizes({ xl: { left: 500 } }, "xl").left).toBe(420);
  });

  it("passes lastExpanded through", () => {
    const result = resolveRailSizes(
      { wide: { left: 260, lastExpanded: { left: 300 } } },
      "wide",
    );
    expect(result.lastExpanded).toEqual({ left: 300 });
  });

  it("never lets another class's override expand a class default collapse", () => {
    const result = resolveRailSizes({ wide: { right: 300 } }, "laptop");
    expect(result.right).toBe(56);
    expect(result.collapsed.right).toBe(true);
  });

  it("treats a junk row as class defaults", () => {
    expect(resolveRailSizes("junk" as unknown as LayoutRow, "laptop")).toEqual({
      left: 260,
      right: 56,
      collapsed: { left: false, right: true },
      lastExpanded: {},
    });
  });
});

describe("createLayoutWriter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes nothing before the debounce and one patch after", async () => {
    vi.useFakeTimers();
    const { store, patches, flushes } = fakeRowStore(undefined);
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    expect(patches).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(LAYOUT_WRITE_DEBOUNCE_MS - 1);
    expect(patches).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(patches).toEqual([{ wide: { left: 300 } }]);
    expect(flushes).toHaveLength(1);
    writer.dispose();
  });

  it("merges two applies on one class into one patch", async () => {
    vi.useFakeTimers();
    const { store, patches } = fakeRowStore(undefined);
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    writer.apply("wide", { right: 320 });
    await vi.advanceTimersByTimeAsync(LAYOUT_WRITE_DEBOUNCE_MS);

    expect(patches).toEqual([{ wide: { left: 300, right: 320 } }]);
    writer.dispose();
  });

  it("merges a second class in the same window into the same patch", async () => {
    vi.useFakeTimers();
    const { store, patches } = fakeRowStore(undefined);
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    writer.apply("laptop", { right: 56 });
    await vi.advanceTimersByTimeAsync(LAYOUT_WRITE_DEBOUNCE_MS);

    expect(patches).toHaveLength(1);
    expect(patches[0]).toEqual({ wide: { left: 300 }, laptop: { right: 56 } });
    writer.dispose();
  });

  it("skips a class whose merged value already equals the row", async () => {
    vi.useFakeTimers();
    const { store, patches, flushes } = fakeRowStore({ wide: { left: 300 } });
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    await vi.advanceTimersByTimeAsync(LAYOUT_WRITE_DEBOUNCE_MS);

    expect(patches).toHaveLength(0);
    expect(flushes).toHaveLength(0);
    writer.dispose();
  });

  it("writes only the changed class when the other is already current", async () => {
    vi.useFakeTimers();
    const { store, patches } = fakeRowStore({ wide: { left: 300 } });
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    writer.apply("wide", { right: 320 });
    await vi.advanceTimersByTimeAsync(LAYOUT_WRITE_DEBOUNCE_MS);

    expect(patches).toEqual([{ wide: { left: 300, right: 320 } }]);
    writer.dispose();
  });

  it("flush() writes immediately and awaits the store flush", async () => {
    const { store, patches, flushes } = fakeRowStore(undefined);
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    await writer.flush();

    expect(patches).toEqual([{ wide: { left: 300 } }]);
    expect(flushes).toHaveLength(1);
    writer.dispose();
  });

  it("flush() resolves immediately when nothing is pending", async () => {
    const { store, patches, flushes } = fakeRowStore(undefined);
    const writer = createLayoutWriter({ store });

    await writer.flush();
    expect(patches).toHaveLength(0);
    expect(flushes).toHaveLength(0);
    writer.dispose();
  });

  it("pending() returns a clone and is cleared after flush", async () => {
    const { store } = fakeRowStore(undefined);
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    const before = writer.pending();
    expect(before).toEqual({ wide: { left: 300 } });

    if (before?.wide) before.wide.left = 999;
    expect(writer.pending()).toEqual({ wide: { left: 300 } });

    await writer.flush();
    expect(writer.pending()).toBeUndefined();
    writer.dispose();
  });

  it("dispose() cancels the armed timer", async () => {
    vi.useFakeTimers();
    const { store, patches } = fakeRowStore(undefined);
    const writer = createLayoutWriter({ store });

    writer.apply("wide", { left: 300 });
    writer.dispose();
    await vi.advanceTimersByTimeAsync(LAYOUT_WRITE_DEBOUNCE_MS);

    expect(patches).toHaveLength(0);
  });
});

function fakeWindow() {
  const listeners = new Map<string, Set<EventListener>>();
  const target = {
    addEventListener(type: string, listener: EventListener) {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
  } as unknown as Pick<Window, "addEventListener" | "removeEventListener">;

  return {
    target,
    fire(type: string) {
      for (const listener of listeners.get(type) ?? []) listener(new Event(type));
    },
    count(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

describe("bindLayoutLifecycle", () => {
  it("flushes once per pagehide/popstate and unbinds idempotently", () => {
    const fake = fakeWindow();
    const flush = vi.fn(async () => {});
    const unbind = bindLayoutLifecycle({ flush }, { win: fake.target });

    expect(fake.count("pagehide")).toBe(1);
    expect(fake.count("popstate")).toBe(1);

    fake.fire("pagehide");
    expect(flush).toHaveBeenCalledTimes(1);
    fake.fire("popstate");
    expect(flush).toHaveBeenCalledTimes(2);

    unbind();
    unbind();
    expect(fake.count("pagehide")).toBe(0);
    expect(fake.count("popstate")).toBe(0);

    fake.fire("pagehide");
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("returns a no-op unbind when there is no window", () => {
    const flush = vi.fn(async () => {});
    const unbind = bindLayoutLifecycle({ flush });

    expect(typeof unbind).toBe("function");
    expect(() => unbind()).not.toThrow();
    expect(flush).not.toHaveBeenCalled();
  });
});
