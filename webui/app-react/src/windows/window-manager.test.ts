import { describe, expect, it, vi } from "vitest";
import type { RowState, RowStore } from "../host/ui-state-row";
import type { UIStateClient } from "../host/ui-state-client";
import { defaultsFor, WINDOW_GEOMETRY_DEFAULT } from "../host/ui-state-catalog";
import type { TabHost, TabRegistry, TabRegistrySnapshot } from "../shell/tabs/registry";
import type { PopoutResult, PopoutTarget } from "../host/popouts";
import type { HostMessage, HostSync } from "../host/sync";
import { clearTab, setTab } from "../surfaces/instance-tab";
import { popoutTargetFor } from "../surfaces/instances";
import { createGeometryPort, createWindowManager, readWindows } from "./window-manager";
import type { GeometryPort, WindowManagerDeps } from "./window-manager";
import { windowActions } from "./window-actions";
import type { Geometry } from "./window-geometry";

// The manager resolves every key's kind through `src/surfaces`, whose seeded table
// (`surfaces/index.ts`) now ships `party` (rail-left) and `media` (rail-right) with
// their real sizes and transfers. This file adds no def of its own: the table under
// test is the one production reads.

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

function makeManager(
  opts: {
    initial?: unknown;
    bounds?: () => { width: number; height: number };
    popouts?: ReturnType<typeof fakePopouts>;
    tabsHosts?: Record<string, TabHost>;
    sync?: ReturnType<typeof fakeSync>["sync"];
    onLimit?: (key: string) => void;
    popoutTarget?: (key: string) => PopoutTarget | undefined;
  } = {},
) {
  const registry = memoryRegistry(opts.initial ?? { open: [], host: {} });
  const geometry = new FakeGeometry();
  const tabs = fakeTabs(opts.tabsHosts);
  const deps: WindowManagerDeps = {
    registry,
    tabs: tabs.tabs,
    geometry,
    bounds: opts.bounds ?? (() => BOUNDS),
    popouts: opts.popouts?.registry,
    popoutTarget: opts.popoutTarget,
    sync: opts.sync,
    onLimit: opts.onLimit,
  };
  const manager = createWindowManager(deps);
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
    expect(manager.open("party:alpha")).toBe("opened");
    expect(registry.writes).toEqual([{ open: ["party:alpha"], host: { "party:alpha": "window" } }]);
    expect(tabs.calls).toEqual(["open:party:alpha:window"]);
    expect(manager.snapshot()).toEqual({
      open: ["party:alpha"],
      host: { "party:alpha": "window" },
    });
  });

  it("focuses an already-open key without a second tab or write", () => {
    const { registry, tabs, manager } = makeManager();
    manager.open("party:alpha");
    expect(manager.open("party:alpha")).toBe("focused");
    expect(registry.writes).toHaveLength(1);
    expect(tabs.calls.filter((call) => call.startsWith("open:"))).toHaveLength(1);
  });

  it("returns limit at five windows, writes nothing, and reports the refused key", () => {
    const onLimit = vi.fn();
    const { registry, manager } = makeManager({ onLimit });
    for (const key of ["a", "b", "c", "d", "e"]) expect(manager.open(`party:${key}`)).toBe("opened");
    expect(registry.writes).toHaveLength(5);
    expect(manager.open("party:f")).toBe("limit");
    expect(onLimit).toHaveBeenCalledTimes(1);
    expect(onLimit).toHaveBeenCalledWith("party:f");
    expect(registry.writes).toHaveLength(5);
    expect(manager.snapshot().open).toHaveLength(5);
  });

  it("refuses a key whose surface kind is not registered", () => {
    const { registry, tabs, manager } = makeManager();
    expect(manager.open("ghost:one")).toBe("unknown");
    expect(registry.writes).toEqual([]);
    expect(tabs.calls).toEqual([]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
  });

  it("closes a window through the tab registry", async () => {
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
      tabsHosts: { "party:alpha": "window" },
    });
    await manager.close("party:alpha");
    expect(tabs.calls).toEqual(["close:party:alpha"]);
    expect(registry.writes).toEqual([{ open: [], host: {} }]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
  });

  it("leaves the record when a dirty tab refuses the close", async () => {
    const registry = memoryRegistry({ open: ["party:alpha"], host: { "party:alpha": "window" } });
    const tabs = fakeTabs({ "party:alpha": "window" });
    tabs.tabs.close = async () => {};
    const manager = createWindowManager({
      registry,
      tabs: tabs.tabs,
      geometry: new FakeGeometry(),
      bounds: () => BOUNDS,
    });
    await manager.close("party:alpha");
    expect(registry.writes).toEqual([]);
    expect(manager.snapshot().open).toEqual(["party:alpha"]);
  });

  it("docks and expands through TabRegistry.move and removes the record", async () => {
    for (const [method, host] of [
      ["dock", "left"],
      ["expand", "page"],
    ] as const) {
      const { registry, tabs, manager } = makeManager({
        initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
      });
      if (method === "dock") await manager.dock("party:alpha", "left");
      else await manager.expand("party:alpha");
      expect(tabs.calls).toEqual([`move:party:alpha:${host}`]);
      expect(registry.writes).toEqual([{ open: [], host: {} }]);
    }
  });

  it("hands off to the popout registry and patches only host", () => {
    const popouts = fakePopouts("opened");
    const { registry, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
      popouts,
    });
    expect(manager.popout("party:alpha")).toBe("opened");
    expect(popouts.calls).toEqual(["open:party:alpha"]);
    expect(registry.writes).toEqual([{ host: { "party:alpha": "popout" } }]);
  });

  it("reports a rejected popout without writing", () => {
    const popouts = fakePopouts("rejected");
    const { registry, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
      popouts,
    });
    expect(manager.popout("party:alpha")).toBe("rejected");
    expect(registry.writes).toEqual([]);
  });

  it("opens nothing when the key's def declines to project a popout target", () => {
    const popouts = fakePopouts("opened");
    const { registry, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
      popouts,
      // A `route: false` / non-poppable kind answers with no target.
      popoutTarget: () => undefined,
    });
    expect(manager.popout("party:alpha")).toBe("rejected");
    expect(popouts.calls).toEqual([]);
    expect(registry.writes).toEqual([]);
  });

  it("never writes z-order on focus", () => {
    const { registry, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
    });
    manager.focus("party:alpha");
    expect(registry.writes).toEqual([]);
  });

  it("persists only on request and skips deep-equal writes", () => {
    const { geometry, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
    });
    const next: Geometry = { x: 100, y: 80, width: 500, height: 400, collapsed: false };
    manager.setGeometry("party:alpha", next, { persist: false });
    expect(geometry.saves).toEqual([]);
    manager.setGeometry("party:alpha", next, { persist: true });
    expect(geometry.saves).toHaveLength(1);
    manager.setGeometry("party:alpha", next, { persist: true });
    expect(geometry.saves).toHaveLength(1);
  });

  it("never persists the geometry of a transient key", () => {
    const { geometry, registry, manager } = makeManager();
    expect(manager.open("guided:one")).toBe("opened");
    manager.setGeometry("guided:one", { x: 40, y: 40, width: 500, height: 400, collapsed: false }, {
      persist: true,
    });
    expect(geometry.saves).toEqual([]);
    expect(registry.writes).toEqual([]);
  });

  it("re-clamps every open window when bounds shrink", () => {
    let bounds = { width: 1280, height: 900 };
    const { manager } = makeManager({ bounds: () => bounds });
    manager.open("party:alpha");
    manager.setGeometry("party:alpha", { x: 1000, y: 100, width: 500, height: 400, collapsed: false });
    bounds = { width: 400, height: 300 };
    manager.boundsChanged();
    const clamped = manager.geometryOf("party:alpha");
    expect(clamped?.x).toBeLessThanOrEqual(400 - 64);
    expect(clamped?.y).toBeLessThanOrEqual(300 - 64);
  });

  it("clears the open set on closeAll", () => {
    const { registry, manager } = makeManager();
    manager.open("party:alpha");
    manager.closeAll();
    expect(registry.writes.at(-1)).toEqual({ open: [], host: {} });
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
  });
});

describe("window manager surface defaults", () => {
  it("applies the def defaultSize when no geometry is stored", () => {
    const { geometry, manager } = makeManager();
    manager.open("party:alpha");
    expect(geometry.values.has("party:alpha")).toBe(false);
    expect(manager.geometryOf("party:alpha")).toEqual({
      x: 16,
      y: 16,
      width: 420,
      height: 640,
      collapsed: false,
    });
  });

  it("applies the def defaultSize on restore and keeps the cascade offset", () => {
    const { manager } = makeManager({
      initial: {
        open: ["party:alpha", "party:beta"],
        host: { "party:alpha": "window", "party:beta": "window" },
      },
    });
    manager.restore([{ key: "party:alpha" }, { key: "party:beta" }]);
    expect(manager.geometryOf("party:alpha")).toEqual({
      x: 16,
      y: 16,
      width: 420,
      height: 640,
      collapsed: false,
    });
    const second = manager.geometryOf("party:beta");
    expect(second?.x).toBe(32);
    expect(second?.y).toBe(32);
    expect(second?.width).toBe(420);
  });

  it("lets a stored rectangle win over the def defaultSize", () => {
    const { geometry, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
    });
    geometry.values.set("party:alpha", { x: 200, y: 120, width: 420, height: 360, collapsed: false });
    expect(manager.geometryOf("party:alpha")).toEqual({
      x: 200,
      y: 120,
      width: 420,
      height: 360,
      collapsed: false,
    });
  });
});

describe("window manager transient keys", () => {
  it("notifies subscribers when a transient key is closed and reopened", async () => {
    const { manager } = makeManager();
    let notifications = 0;
    manager.subscribe(() => {
      notifications += 1;
    });

    expect(manager.open("guided:one")).toBe("opened");
    expect(manager.snapshot().open).toEqual(["guided:one"]);
    const beforeClose = notifications;
    await manager.close("guided:one");
    expect(manager.snapshot().open).toEqual([]);
    const afterClose = notifications;
    expect(afterClose).toBeGreaterThan(beforeClose);

    expect(manager.open("guided:one")).toBe("opened");
    expect(notifications).toBeGreaterThan(afterClose);
    expect(manager.snapshot()).toEqual({
      open: ["guided:one"],
      host: { "guided:one": "window" },
    });
  });

  it("appears in the snapshot but never in the row, on open and on close", async () => {
    const { registry, tabs, manager } = makeManager();
    expect(manager.open("guided:one")).toBe("opened");
    expect(tabs.calls).toEqual(["open:guided:one:window"]);
    expect(manager.snapshot()).toEqual({ open: ["guided:one"], host: { "guided:one": "window" } });
    expect(registry.getState().value).toEqual({ open: [], host: {} });

    await manager.close("guided:one");
    expect(tabs.calls).toEqual(["open:guided:one:window", "close:guided:one"]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
    expect(registry.writes).toEqual([]);
  });

  it("merges after the persisted order and counts against the cap", () => {
    const { manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
    });
    manager.open("guided:one");
    expect(manager.snapshot().open).toEqual(["party:alpha", "guided:one"]);
    for (const key of ["b", "c", "d"]) manager.open(`party:${key}`);
    expect(manager.snapshot().open).toHaveLength(5);
    expect(manager.open("party:e")).toBe("limit");
  });

  it("drops a transient key from the runtime set on dock", async () => {
    const { registry, tabs, manager } = makeManager();
    manager.open("guided:one");
    await manager.dock("guided:one", "right");
    expect(tabs.calls).toEqual(["open:guided:one:window", "move:guided:one:right"]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
    expect(registry.writes).toEqual([]);
  });

  it("clears transient keys on closeAll without a row write", () => {
    const { registry, manager } = makeManager();
    manager.open("guided:one");
    manager.closeAll();
    expect(registry.writes).toEqual([]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });
  });
});

describe("window manager prune", () => {
  it("drops an unregistered persisted key once, in one patch", () => {
    const { registry, manager } = makeManager({
      initial: {
        open: ["ghost", "party:alpha"],
        host: { ghost: "window", "party:alpha": "window" },
      },
    });
    expect(registry.writes).toEqual([
      { open: ["party:alpha"], host: { "party:alpha": "window" } },
    ]);
    expect(manager.snapshot()).toEqual({
      open: ["party:alpha"],
      host: { "party:alpha": "window" },
    });
  });

  it("writes nothing when the row is already clean", () => {
    const { registry } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
    });
    expect(registry.writes).toEqual([]);
  });
});

describe("window manager restore", () => {
  it("re-opens a persisted key's tab and is idempotent", () => {
    const { registry, tabs, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
    });
    manager.restore([{ key: "party:alpha" }, { key: "party:beta" }]);
    expect(tabs.calls).toEqual(["open:party:alpha:window", "open:party:beta:window"]);
    // The row is the input: restore never writes it.
    expect(registry.writes).toEqual([]);

    manager.restore([{ key: "party:alpha" }, { key: "party:beta" }]);
    expect(tabs.calls).toHaveLength(2);
  });

  it("skips hosted, transient, and unregistered keys", () => {
    const { tabs, manager } = makeManager({ tabsHosts: { "party:alpha": "window" } });
    manager.restore([{ key: "party:alpha" }, { key: "guided:one" }, { key: "ghost" }]);
    expect(tabs.calls).toEqual([]);
  });

  it("moves a rail-hosted restored key to the window host instead of duplicating it", async () => {
    const { tabs, manager } = makeManager({
      initial: { open: ["party:alpha"], host: { "party:alpha": "window" } },
      tabsHosts: { "party:alpha": "left" },
    });
    manager.restore([{ key: "party:alpha" }]);
    await Promise.resolve();
    expect(tabs.calls).toEqual(["move:party:alpha:window"]);
    expect(tabs.hosts.get("party:alpha")).toBe("window");
  });

  it("caps the restored tabs at MAX_WINDOWS", () => {
    const { tabs, manager } = makeManager();
    manager.restore(
      ["a", "b", "c", "d", "e", "f", "g"].map((suffix) => ({ key: `party:${suffix}` })),
    );
    expect(tabs.calls.filter((call) => call.startsWith("open:"))).toHaveLength(5);
  });
});

describe("window geometry port", () => {
  const REMOTE: Geometry = { x: 120, y: 90, width: 420, height: 320, collapsed: false };

  function geometrySetup(opts: { defaults?: (key: string, scope: string) => unknown } = {}) {
    const rows = new Map<string, RowStore>();
    const sync = fakeSync();
    const get = vi.fn(async (namespace: string, key: string, scope: string) => ({
      namespace,
      key,
      scope,
      revision: 2,
      schemaVersion: 1,
      updatedAt: 0,
      bytes: 0,
      value: REMOTE,
    }));
    const queue = vi.fn();
    const client = {
      get,
      queue,
      flush: vi.fn(async () => {}),
    } as unknown as Pick<UIStateClient, "get">;
    const port = createGeometryPort({
      uiId: "ui",
      client,
      rows,
      sync: sync.sync,
      defaults: opts.defaults,
    });
    return { rows, port, get, queue, sync };
  }

  it("addresses history@chat:1 as row key history at scope chat:1", async () => {
    const { rows, port, get } = geometrySetup();
    await port.load("history@chat:1");

    expect(get).toHaveBeenCalledWith("windows", "history", "chat:1");
    const store = rows.get("windows/history@chat:1");
    expect(store).toBeDefined();
    expect(store?.address).toEqual({ namespace: "windows", key: "history", scope: "chat:1" });
    expect(port.get("history@chat:1")).toEqual(REMOTE);
  });

  it("writes distinct turn rows and the global ui row", () => {
    const { rows, port, queue } = geometrySetup();
    const geometry: Geometry = { x: 1, y: 2, width: 320, height: 240, collapsed: false };
    port.save("turn-detail@chat:1#turn:7", geometry);
    port.save("turn-detail@chat:1#turn:8", { ...geometry, x: 9 });
    port.save("settings@global", geometry);

    const turn7 = rows.get("windows/turn-detail.turn.7@chat:1");
    const turn8 = rows.get("windows/turn-detail.turn.8@chat:1");
    expect(turn7).toBeDefined();
    expect(turn8).toBeDefined();
    expect(turn7).not.toBe(turn8);
    expect(turn7?.address).toEqual({
      namespace: "windows",
      key: "turn-detail.turn.7",
      scope: "chat:1",
    });
    expect(rows.get("windows/settings@ui")?.address).toEqual({
      namespace: "windows",
      key: "settings",
      scope: "ui",
    });
    expect(queue.mock.calls.map((call) => call[0])).toContainEqual({
      namespace: "windows",
      key: "turn-detail.turn.7",
      scope: "chat:1",
    });
  });

  it("re-reads only on UI_STATE_CHANGED naming the stored key and scope", async () => {
    const { port, get, sync } = geometrySetup();
    await port.load("history@chat:1");
    get.mockClear();

    const changed = (key: string, scope: string): HostMessage => ({
      type: "UI_STATE_CHANGED",
      uiId: "ui",
      namespace: "windows",
      key,
      scope,
      revision: 3,
      sourceId: "child",
    });
    sync.emit(changed("history", "ui"));
    sync.emit(changed("history@chat:1", "ui"));
    sync.emit(changed("history", "chat:2"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(get).not.toHaveBeenCalled();

    sync.emit(changed("history", "chat:1"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("windows", "history", "chat:1");
  });

  it("passes the stored key and scope to defaultsFor", () => {
    const defaults = vi.fn(() => ({
      x: 5,
      y: 6,
      width: 360,
      height: 300,
      collapsed: false,
    }));
    const { port } = geometrySetup({ defaults });
    expect(port.get("history@chat:1")).toEqual({
      x: 5,
      y: 6,
      width: 360,
      height: 300,
      collapsed: false,
    });
    expect(defaults).toHaveBeenCalledWith("history", "chat:1");
    expect(defaultsFor("windows", "history", "chat:1")).toEqual(WINDOW_GEOMETRY_DEFAULT);
  });
});

describe("windowActions", () => {
  it("yields Close only when the def declares no transfers", () => {
    const { manager } = makeManager();
    const ids = windowActions(manager, "guided:one").map((action) => action.id);
    expect(ids).toEqual(["window.close"]);
    // An empty list has no `"page"` token, so expand-to-page is not offered.
    expect(ids).not.toContain("window.expand");
  });

  it("emits exactly the declared transfers, rail token then popout then close", () => {
    const { manager } = makeManager();
    // Table row `party`: rail-left host, left dock + popout, never expand.
    expect(windowActions(manager, "party:alpha").map((action) => action.id)).toEqual([
      "window.dockLeft",
      "window.popout",
      "window.close",
    ]);
    // Table row `media`: rail-right host, right dock + popout.
    expect(windowActions(manager, "media:alpha").map((action) => action.id)).toEqual([
      "window.dockRight",
      "window.popout",
      "window.close",
    ]);
  });

  it("offers expand-to-page only where the table declares the page host", () => {
    const { manager } = makeManager();
    expect(windowActions(manager, "settings:any").map((action) => action.id)).toEqual([
      "window.expand",
      "window.popout",
      "window.close",
    ]);
    // A window-native reader: popout is the only transfer.
    expect(windowActions(manager, "history:one").map((action) => action.id)).toEqual([
      "window.popout",
      "window.close",
    ]);
  });
});

describe("window manager popout restore", () => {
  it("resolves the child-typed popout key, restores host, re-hosts the tab, and notifies focus", () => {
    const popouts = fakePopouts("opened");
    const sync = fakeSync();
    const key = "party@chat:1";
    const { registry, tabs, manager } = makeManager({
      initial: { open: [key], host: { [key]: "window" } },
      popouts,
      sync: sync.sync,
      popoutTarget: popoutTargetFor,
    });
    let notifications = 0;
    manager.subscribe(() => {
      notifications += 1;
    });

    manager.focus(key);
    expect(manager.popout(key)).toBe("opened");
    expect(popouts.calls).toEqual(["open:party"]);
    expect(registry.writes).toEqual([{ host: { [key]: "popout" } }]);

    const beforeClose = notifications;
    // The child emits its own popout key (`party:1`), not the registry key.
    sync.emit(popoutClosed("party:1"));
    expect(registry.writes).toEqual([
      { host: { [key]: "popout" } },
      { host: { [key]: "window" } },
    ]);
    expect(registry.writes.every((write) => !("open" in write))).toBe(true);
    expect(tabs.calls).toEqual([`open:${key}:window`]);
    expect(manager.snapshot()).toEqual({
      open: [key],
      host: { [key]: "window" },
    });
    expect(popouts.calls).toEqual(["open:party", "prune"]);
    expect(notifications).toBeGreaterThan(beforeClose);
  });

  it("falls back to a window host when no origin was recorded", () => {
    const sync = fakeSync();
    const key = "party@chat:1";
    const { registry, tabs, manager } = makeManager({
      initial: { open: [key], host: { [key]: "popout" } },
      sync: sync.sync,
      popoutTarget: popoutTargetFor,
    });

    sync.emit(popoutClosed("party:1"));
    expect(registry.writes).toEqual([{ host: { [key]: "window" } }]);
    expect(tabs.calls).toEqual([`open:${key}:window`]);
    expect(manager.snapshot()).toEqual({
      open: [key],
      host: { [key]: "window" },
    });
  });

  it("matches turn and tab-bearing popout keys to their open instance key", () => {
    const sync = fakeSync();
    const turn7 = "turn-detail@chat:1#turn:7";
    const turn8 = "turn-detail@chat:1#turn:8";
    const settingsKey = "chat-settings@chat:1";
    setTab(settingsKey, "regex");
    try {
      const { manager } = makeManager({
        initial: {
          open: [turn7, turn8, settingsKey],
          host: { [turn7]: "popout", [turn8]: "popout", [settingsKey]: "popout" },
        },
        sync: sync.sync,
        popoutTarget: popoutTargetFor,
      });

      sync.emit(popoutClosed("turn-detail:1:turn7"));
      expect(manager.snapshot().host[turn7]).toBe("window");
      expect(manager.snapshot().host[turn8]).toBe("popout");

      // The child's active tab can differ from the master's `?tab=`; the
      // kind+chat+turn identity still resolves the one open chat-settings key.
      sync.emit(popoutClosed("chat-settings:1:party"));
      expect(manager.snapshot().host[settingsKey]).toBe("window");
    } finally {
      clearTab(settingsKey);
    }
  });

  it("accepts a direct open instance key from a legacy child report", () => {
    const sync = fakeSync();
    const key = "settings@global";
    const { manager } = makeManager({
      initial: { open: [key], host: { [key]: "popout" } },
      sync: sync.sync,
      popoutTarget: popoutTargetFor,
    });

    sync.emit(popoutClosed(key));
    expect(manager.snapshot().host[key]).toBe("window");
  });

  it("ignores unknown keys and message types other than POPOUT_CLOSED", () => {
    const popouts = fakePopouts("opened");
    const sync = fakeSync();
    const key = "party@chat:1";
    const { registry, tabs, manager } = makeManager({
      initial: { open: [key], host: { [key]: "popout" } },
      popouts,
      sync: sync.sync,
      popoutTarget: popoutTargetFor,
    });

    sync.emit({ type: "POPOUT_OPENED", uiId: "ui", key: "party:1", sourceId: "child" });
    sync.emit({ type: "POPOUT_CLOSE_REQUEST", uiId: "ui", key: "party:1", sourceId: "child" });
    sync.emit({
      type: "UI_STATE_CHANGED",
      uiId: "ui",
      namespace: "windows",
      key: "party:1",
      scope: "ui",
      revision: 2,
      sourceId: "child",
    });
    sync.emit(popoutClosed("ghost"));
    sync.emit(popoutClosed("party:2"));

    expect(registry.writes).toEqual([]);
    expect(tabs.calls).toEqual([]);
    expect(manager.snapshot()).toEqual({
      open: [key],
      host: { [key]: "popout" },
    });
  });

  it("keeps the record on a master close request and removes it when the child confirms", async () => {
    const popouts = fakePopouts("opened");
    const sync = fakeSync();
    const key = "history@chat:1";
    const { registry, tabs, manager } = makeManager({
      initial: { open: [key], host: { [key]: "popout" } },
      popouts,
      sync: sync.sync,
      popoutTarget: popoutTargetFor,
    });

    await manager.close(key);
    expect(popouts.calls).toEqual(["close:history:1"]);
    // The child owns its close: nothing is removed until it reports back.
    expect(registry.writes).toEqual([]);
    expect(tabs.calls).toEqual([]);
    expect(manager.snapshot()).toEqual({
      open: [key],
      host: { [key]: "popout" },
    });

    sync.emit(popoutClosed("history:1"));
    expect(registry.writes).toEqual([{ open: [], host: {} }]);
    expect(manager.snapshot()).toEqual({ open: [], host: {} });

    // A late duplicate report for the removed key stays inert.
    sync.emit(popoutClosed("history:1"));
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
