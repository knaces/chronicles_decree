// Guided launch seam (ui-integration-remediation R3.1): one document host, one
// transient key per host+kind, and a request retained by that key.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { RowState, RowStore } from "../host/ui-state-row";
import type { TabDef, TabHost, TabRegistry, TabRegistrySnapshot } from "../shell/tabs/registry";
import { flush } from "../test/wait-for";
import { createWindowManager } from "../windows/window-manager";
import type { GeometryPort } from "../windows/window-manager";
import { bindDocumentWindows } from "../windows/document-windows";
import {
  closeGuided,
  guidedLauncherAvailable,
  guidedRequestFor,
  guidedTabId,
  openGuided,
  subscribeGuidedRequests,
} from "./open";
import type { GuidedOpenRequest } from "./open";

const REQUEST: GuidedOpenRequest = {
  hostSurfaceId: "library:universes",
  hostEntityKey: "Ashfall",
  kind: "scenario",
};
const KEY = "guided:scenario:Ashfall";

const NO_GEOMETRY: GeometryPort = {
  get: () => undefined,
  load: async () => {},
  save: () => {},
};

/** A `windows/registry` row the manager can patch; `value` is what persists. */
function memoryRegistry(): RowStore & { writes: Array<Record<string, unknown>> } {
  let state: RowState = {
    value: { open: [], host: {} },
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
    applyRemote: () => {},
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
  return Object.assign(store, { writes }) as unknown as RowStore & {
    writes: Array<Record<string, unknown>>;
  };
}

function fakeTabs() {
  const hosts = new Map<string, TabHost>();
  const definitions = new Map<string, TabDef>();
  const snapshot = (): TabRegistrySnapshot => ({
    rails: {
      left: { order: [], active: null, pinned: [] },
      right: { order: [], active: null, pinned: [] },
    },
    hosts: Object.fromEntries(hosts),
    visited: [],
  });
  const tabs = {
    register: (def: TabDef) => {
      definitions.set(def.id, def);
      return () => {
        definitions.delete(def.id);
      };
    },
    defs: () => [...definitions.values()],
    def: (id: string) => definitions.get(id),
    snapshot,
    subscribe: () => () => {},
    open: (id: string, host?: TabHost) => {
      hosts.set(id, host ?? "window");
    },
    activate: () => {},
    close: async (id: string) => {
      hosts.delete(id);
    },
    move: async (id: string, host: TabHost) => {
      hosts.set(id, host);
    },
    isOpen: (id: string) => hosts.has(id),
    hasVisited: () => false,
  } as unknown as TabRegistry;
  return { tabs, definitions };
}

function documentHost() {
  const registry = memoryRegistry();
  const tabs = fakeTabs();
  const manager = createWindowManager({
    registry,
    tabs: tabs.tabs,
    geometry: NO_GEOMETRY,
    bounds: () => ({ width: 1280, height: 800 }),
  });
  return { registry, tabs, manager };
}

const disposers: Array<() => void> = [];

function bind(): ReturnType<typeof documentHost> {
  const host = documentHost();
  const unbind = bindDocumentWindows({ manager: host.manager, tabs: host.tabs.tabs });
  disposers.push(unbind);
  return host;
}

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.restoreAllMocks();
});

describe("guided launch seam", () => {
  it("reports unavailable and refuses to open with no published port", () => {
    expect(guidedLauncherAvailable()).toBe(false);
    expect(openGuided(REQUEST)).toBe(false);
    expect(guidedRequestFor(KEY)).toBeUndefined();
  });

  it("opens one transient key through the document port and focuses a second call", () => {
    const host = bind();
    expect(guidedLauncherAvailable()).toBe(true);
    expect(guidedTabId(REQUEST)).toBe(KEY);

    expect(openGuided(REQUEST)).toBe(true);
    expect(host.manager.snapshot().open).toEqual([KEY]);
    expect(guidedRequestFor(KEY)).toEqual(REQUEST);
    expect(host.tabs.definitions.has(KEY)).toBe(true);

    expect(openGuided(REQUEST)).toBe(true);
    expect(host.manager.snapshot().open).toEqual([KEY]);
    expect(host.tabs.definitions.size).toBe(1);
  });

  it("never writes a transient key to the persisted open set", () => {
    const host = bind();
    openGuided(REQUEST);
    expect(host.registry.getState().value).toEqual({ open: [], host: {} });
    expect(host.registry.writes).toEqual([]);
  });

  it("closes through the manager and drops the request with the key", async () => {
    const host = bind();
    openGuided(REQUEST);

    const seen: number[] = [];
    const unsubscribe = subscribeGuidedRequests(() => seen.push(1));
    closeGuided(KEY);
    await flush(4);
    unsubscribe();

    expect(host.manager.snapshot().open).toEqual([]);
    expect(guidedRequestFor(KEY)).toBeUndefined();
    expect(host.tabs.definitions.size).toBe(0);
    expect(seen.length).toBeGreaterThan(0);
  });

  it("clears its own bind only", () => {
    const first = bind();
    const disposeFirst = disposers.pop()!;
    const second = bind();

    disposeFirst();
    expect(guidedLauncherAvailable()).toBe(true);
    expect(openGuided(REQUEST)).toBe(true);
    expect(first.manager.snapshot().open).toEqual([]);
    expect(second.manager.snapshot().open).toEqual([KEY]);
  });
});
