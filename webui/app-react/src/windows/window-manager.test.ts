import { describe, expect, it, vi } from "vitest";
import type { RowState, RowStore } from "../host/ui-state-row";
import type { TabHost, TabRegistry, TabRegistrySnapshot } from "../shell/tabs/registry";
import type { PopoutResult, PopoutTarget } from "../host/popouts";
import type { HostMessage, HostSync } from "../host/sync";
import { createWindowManager, readWindows } from "./window-manager";
import type { GeometryPort } from "./window-manager";
import type { Geometry } from "./window-geometry";

interface RegistryDouble extends RowStore {
  writes: Array<Record<string, unknown>>;
}

function memoryRegistry(initial: unknown): RegistryDouble {
  let state: RowState = {
    value: initial,
    revision: 0,
    schemaVersion: 1,
    pending: false,
    status: "idle",
  };
  const writes: Array<Record<string, unknown>> = [];
  const listeners = new Set<(next: RowState) => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener(state);
  };
  const store = {
    address: { namespace: "windows", key: "registry", scope: "ui" },
    getState: () => state,
    subscribe: (listener: (next: RowState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    rehydrate: () => {},
    applyRemote: (row: { value?: unknown; revision?: number } | undefined) => {
      state = { ...state, value: row?.value, revision: row?.revision ?? 0 };
      emit();
    },
    set: (next: unknown) => {
      state = { ...state, value: next };
      emit();
    },
    patch: (patch: Record<string, unknown>) => {
      writes.push(patch);
      const value = typeof state.value === "object" && state.value !== null ? state.value : {};
      state = { ...state, value: { ...value, ...patch } };
      emit();
    },
    flush: async () => {},
    destroy: () => {},
  };
  return Object.assign(store, { writes }) as unknown as RegistryDouble;
}

class FakeGeometry implements GeometryPort {
  readonly values = new Map<string, Geometry>();
  readonly loads: string[] = [];
  readonly saves: Array<{ key: string; geometry: Geometry }> = [];
  disposed = 0;

  get(key: string): Geometry | undefined {
    return this.values.get(key);
  }

  async load(key: string): Promise<void> {
    this.loads.push(key);
  }

  save(key: string, geometry: Geometry): void {
    this.saves.push({ key, geometry });
    this.values.set(key, geometry);
  }

  dispose(): void {
    this.disposed += 1;
  }
}

function fakeTabs(initialHosts: Record<string, TabHost> = {}) {
  const hosts = new Map<string, TabHost>(Object.entries(initialHosts));
  const calls: string[] = [];
  const snapshot = (): TabRegistrySnapshot => ({
    rails: {
      left: { order: [], active: null, pinned: [] },
      right: { order: [], active: null, pinned: [] },
    },
    hosts: Object.fromEntries(hosts),
    visited: [],
  });
  const tabs = {
    register: () => () => {},
    defs: () => [],
    def: () => undefined,
    snapshot,
    subscribe: () => () => {},
    open: (id: string, host?: TabHost) => {
      calls.push(`open:${id}:${host ?? ""}`);
      if (!hosts.has(id)) hosts.set(id, host ?? "window");
    },
    activate: () => {},
    close: async (id: string) => {
      calls.push(`close:${id}`);
      hosts.delete(id);
    },
    move: async (id: string, host: TabHost) => {
      calls.push(`move:${id}:${host}`);
      hosts.set(id, host);
    },
    isOpen: (id: string) => hosts.has(id),
    hasVisited: () => true,
  } as unknown as TabRegistry;
  return { tabs, hosts, calls };
}

function fakePopouts(result: PopoutResult) {
  const calls: string[] = [];
  const registry = {
    open: (target: PopoutTarget) => {
      calls.push(`open:${target.kind}`);
      return result;
    },
    focus: (key: string) => {
      calls.push(`focus:${key}`);
      return true;
    },
    requestClose: (key: string) => {
      calls.push(`close:${key}`);
    },
    isOpen: () => true,
    prune: () => {
      calls.push("prune");
      return [];
    },
  };
  return { registry, calls };
}

/** Records every `HostSync.subscribe` handler so a test can emit a message. */
function fakeSync() {
  const handlers: Array<(message: HostMessage) => void> = [];
  const unsubscribe = vi.fn();
  const sync: Pick<HostSync, "subscribe"> = {
    subscribe: (handler: (message: HostMessage) => void) => {
      handlers.push(handler);
      return unsubscribe;
    },
  };
  return {
    sync,
    unsubscribe,
    emit(message: HostMessage): void {
      for (const handler of [...handlers]) handler(message);
    },
  };
}

function popoutClosed(key: string): HostMessage {
  return { type: "POPOUT_CLOSED", uiId: "ui", key, sourceId: "child" };
}

const BOUNDS = { width: 1280, height: 900 };

function makeManager(opts: {
  initial?: unknown;
  bounds?: () => { width: number; height: number };
  popouts?: ReturnType<typeof fakePopouts>;
  tabsHosts?: Record<string, TabHost>;
  sync?: ReturnType<typeof fakeSync>["sync"];
} = {}) {
  const registry = memoryRegistry(opts.initial ?? { open: [], host: {} });
  const geometry = new FakeGeometry();
  const tabs = fakeTabs(opts.tabsHosts);
  const manager = createWindowManager({
    registry,
    tabs: tabs.tabs,
    geometry,
    bounds: opts.bounds ?? (() => BOUNDS),
    popouts: opts.popouts?.registry,
    sync: opts.sync,
  });
  return { registry, geometry, tabs, manager };
}

describe("readWindows", () => {
  it("tolerates the legacy object shape and dedupes keys", () => {
    expect(readWindows({ open: {} })).toEqual({ open: [], host: {} });
    expect(readWindows(null)).toEqual({ open: [], host: {} });
    expect(readWindows({ open: ["a", "a", "", 3], host: { a: "window", b: "popout" } })).toEqual({
      open: ["a"],
      host: { a: "window" },
    });
  });

  it("drops unknown host kinds", () => {
    expect(readWindows({ open: ["a"], host: { a: "nope" } })).toEqual({ open: ["a"], host: {} });
  });
});

describe("window manager", () => {
  it("opens one window with one patch naming open and host", () => {
    const { registry, tabs, manager } = makeManager();
    expect(manager.open("alpha")).toBe("opened");
    expect(registry.writes).toEqual([{ open: ["alpha"], host: { alpha: "window" } }]);
    expect(tabs.calls).toEqual(["open:alpha:window"]);
    expect(manager.snapshot()).toEqual({ open: ["alpha"], host: { alpha: "window" } });
  });

  it("focuses an already-open key without a second tab or write", () => {
    const { registry, tabs, manager } = makeManager();
    manager.open("alpha");
    expect(manager.open("alpha")).toBe("focused");
    expect(registry.writes).toHaveLength(1);
    expect(tabs.calls.filter((call) => call.startsWith("open:"))).toHaveLength(1);
  });

  it("returns limit at five windows and writes nothing", () => {
    const { registry, manager } = makeManager();
    for (const key of ["a", "b", "c", "d", "e"]) expect(manager.open(key)).toBe("opened");
    expect(registry.writes).toHaveLength(5);
    expect(manager.open("f")).toBe("limit");
    expect(registry.writes).toHaveLength(5);
    expect(manager.snapshot().open).toHaveLength(5);
  });

  it("closes a window through the tab registry", async () => {
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "window" } },
      tabsHosts: { alpha: "window" },
    });
    await manager.close("alpha");
    expect(tabs.calls).toEqual(["close:alpha"]);
    expect(registry.writes).toEqual([{ open: [], host: {} }]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
  });

  it("leaves the record when a dirty tab refuses the close", async () => {
    const registry = memoryRegistry({ open: ["alpha"], host: { alpha: "window" } });
    const tabs = fakeTabs({ alpha: "window" });
    tabs.tabs.close = async () => {};
    const manager = createWindowManager({
      registry,
      tabs: tabs.tabs,
      geometry: new FakeGeometry(),
      bounds: () => BOUNDS,
    });
    await manager.close("alpha");
    expect(registry.writes).toEqual([]);
    expect(manager.snapshot().open).toEqual(["alpha"]);
  });

  it("docks and expands through TabRegistry.move and removes the record", async () => {
    for (const [method, host] of [
      ["dock", "left"],
      ["expand", "page"],
    ] as const) {
      const { registry, tabs, manager } = makeManager({
        initial: { open: ["alpha"], host: { alpha: "window" } },
      });
      if (method === "dock") await manager.dock("alpha", "left");
      else await manager.expand("alpha");
      expect(tabs.calls).toEqual([`move:alpha:${host}`]);
      expect(registry.writes).toEqual([{ open: [], host: {} }]);
    }
  });

  it("hands off to the popout registry and patches only host", () => {
    const popouts = fakePopouts("opened");
    const { registry, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "window" } },
      popouts,
    });
    expect(manager.popout("alpha")).toBe("opened");
    expect(popouts.calls).toEqual(["open:alpha"]);
    expect(registry.writes).toEqual([{ host: { alpha: "popout" } }]);
  });

  it("reports a rejected popout without writing", () => {
    const popouts = fakePopouts("rejected");
    const { registry, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "window" } },
      popouts,
    });
    expect(manager.popout("alpha")).toBe("rejected");
    expect(registry.writes).toEqual([]);
  });

  it("restores persisted windows in one patch without duplicating", () => {
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "window" } },
    });
    manager.restore([{ key: "alpha" }, { key: "beta" }]);
    expect(registry.writes).toEqual([{ open: ["alpha", "beta"], host: { alpha: "window", beta: "window" } }]);
    expect(tabs.calls.filter((call) => call.startsWith("open:"))).toEqual(["open:beta:window"]);
  });

  it("never writes z-order on focus", () => {
    const { registry, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "window" } },
    });
    manager.focus("alpha");
    expect(registry.writes).toEqual([]);
  });

  it("resolves a cascaded default when no geometry was stored", () => {
    const { manager } = makeManager();
    manager.restore([{ key: "alpha" }, { key: "beta" }]);
    const first = manager.geometryOf("alpha");
    const second = manager.geometryOf("beta");
    expect(first).toEqual({ x: 16, y: 16, width: 435, height: 450, collapsed: false });
    expect(second?.x).toBe(32);
    expect(second?.y).toBe(32);
  });

  it("persists only on request and skips deep-equal writes", () => {
    const { geometry, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "window" } },
    });
    const next: Geometry = { x: 100, y: 80, width: 500, height: 400, collapsed: false };
    manager.setGeometry("alpha", next, { persist: false });
    expect(geometry.saves).toEqual([]);
    manager.setGeometry("alpha", next, { persist: true });
    expect(geometry.saves).toHaveLength(1);
    manager.setGeometry("alpha", next, { persist: true });
    expect(geometry.saves).toHaveLength(1);
  });

  it("re-clamps every open window when bounds shrink", () => {
    let bounds = { width: 1280, height: 900 };
    const { manager } = makeManager({ bounds: () => bounds });
    manager.open("alpha");
    manager.setGeometry("alpha", { x: 1000, y: 100, width: 500, height: 400, collapsed: false });
    bounds = { width: 400, height: 300 };
    manager.boundsChanged();
    const clamped = manager.geometryOf("alpha");
    expect(clamped?.x).toBeLessThanOrEqual(400 - 64);
    expect(clamped?.y).toBeLessThanOrEqual(300 - 64);
  });

  it("clears the open set on closeAll", () => {
    const { registry, manager } = makeManager();
    manager.open("alpha");
    manager.closeAll();
    expect(registry.writes.at(-1)).toEqual({ open: [], host: {} });
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
  });
});

describe("window manager popout restore", () => {
  it("records the origin, patches only host, and re-hosts the tab in place", () => {
    const popouts = fakePopouts("opened");
    const sync = fakeSync();
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "window" } },
      popouts,
      sync: sync.sync,
    });

    expect(manager.popout("alpha")).toBe("opened");
    expect(registry.writes).toEqual([{ host: { alpha: "popout" } }]);

    // The child closes itself: the key returns to the kind it had before.
    sync.emit(popoutClosed("alpha"));
    expect(registry.writes).toEqual([
      { host: { alpha: "popout" } },
      { host: { alpha: "window" } },
    ]);
    expect(registry.writes.every((write) => !("open" in write))).toBe(true);
    expect(tabs.calls).toEqual(["open:alpha:window"]);
    expect(manager.snapshot()).toEqual({ open: ["alpha"], host: { alpha: "window" } });
    expect(popouts.calls).toEqual(["open:alpha", "prune"]);
  });

  it("falls back to a window host when no origin was recorded", () => {
    const sync = fakeSync();
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "popout" } },
      sync: sync.sync,
    });

    sync.emit(popoutClosed("alpha"));
    expect(registry.writes).toEqual([{ host: { alpha: "window" } }]);
    expect(tabs.calls).toEqual(["open:alpha:window"]);
    expect(manager.snapshot()).toEqual({ open: ["alpha"], host: { alpha: "window" } });
  });

  it("ignores unknown keys and message types other than POPOUT_CLOSED", () => {
    const popouts = fakePopouts("opened");
    const sync = fakeSync();
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "popout" } },
      popouts,
      sync: sync.sync,
    });

    sync.emit({ type: "POPOUT_OPENED", uiId: "ui", key: "alpha", sourceId: "child" });
    sync.emit({ type: "POPOUT_CLOSE_REQUEST", uiId: "ui", key: "alpha", sourceId: "child" });
    sync.emit({
      type: "UI_STATE_CHANGED",
      uiId: "ui",
      namespace: "windows",
      key: "alpha",
      scope: "ui",
      revision: 2,
      sourceId: "child",
    });
    sync.emit(popoutClosed("ghost"));

    expect(registry.writes).toEqual([]);
    expect(tabs.calls).toEqual([]);
    expect(manager.snapshot()).toEqual({ open: ["alpha"], host: { alpha: "popout" } });
  });

  it("keeps the record on a master close request and removes it when the child confirms", async () => {
    const popouts = fakePopouts("opened");
    const sync = fakeSync();
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["alpha"], host: { alpha: "popout" } },
      popouts,
      sync: sync.sync,
    });

    await manager.close("alpha");
    expect(popouts.calls).toEqual(["close:alpha"]);
    // The child owns its close: nothing is removed until it reports back.
    expect(registry.writes).toEqual([]);
    expect(tabs.calls).toEqual([]);
    expect(manager.snapshot()).toEqual({ open: ["alpha"], host: { alpha: "popout" } });

    sync.emit(popoutClosed("alpha"));
    expect(registry.writes).toEqual([{ open: [], host: {} }]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });

    // A late duplicate report for the removed key stays inert.
    sync.emit(popoutClosed("alpha"));
    expect(registry.writes).toHaveLength(1);
  });

  it("unsubscribes from sync once and disposes the geometry port", () => {
    const sync = fakeSync();
    const { geometry, manager } = makeManager({ sync: sync.sync });

    manager.dispose();
    manager.dispose();
    expect(sync.unsubscribe).toHaveBeenCalledTimes(1);
    expect(geometry.disposed).toBe(1);
  });

  it("disposes without a sync dependency", () => {
    const { manager } = makeManager();
    expect(() => {
      manager.dispose();
      manager.dispose();
    }).not.toThrow();
  });
});
