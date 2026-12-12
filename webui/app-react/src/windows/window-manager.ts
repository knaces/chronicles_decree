// The single writer for `windows/registry` and the runtime window geometry
// cache (ui-foundation.md 11, ui-state-store.md 6/12, F-11).
//
// Registry shape: `{ open: string[], host: Record<string, "window"|"popout"> }`.
// `open` names every surface currently hosted by an in-app window or handed to a
// popout; `host[key]` records which. Dock/expand remove the key from both. The
// row is written on open/close/host change only, never on focus: z-order is
// runtime-only state owned by `Window.Group`.
//
// Geometry lives in one row per surface (`windows/<surfaceKey>`) and is cached
// only in the runtime map below, seeded from `GeometryPort.load`. `setGeometry`
// persists only at a drag/resize end and skips deep-equal writes, so a drag does
// not 409 a concurrent host change (ui-state-store.md 12). Each registry write
// is one patch naming only the keys that changed.
//
// Host transfer never clones a tab: dock/expand delegate to `TabRegistry.move`
// and popout delegates to the P1 popout registry; the child document is never
// read. A dirty tab may refuse the move, in which case the registry is left
// intact.
//
// A popout child reports its own close over `HostSync` (`POPOUT_CLOSED`). The
// record survives a master-side close request until the child confirms; when
// the child disappears on its own, the key is re-hosted in-app at the kind it
// had before the popout. Origin kinds are runtime-only, so a reload falls back
// to "window" and no row shape changes.

import { deepEqual } from "../host/ui-state-client";
import type { Row, UIStateClient } from "../host/ui-state-client";
import { createRowStore } from "../host/ui-state-row";
import type { RowStore } from "../host/ui-state-row";
import { defaultsFor } from "../host/ui-state-catalog";
import { popoutKey } from "../host/popouts";
import type { PopoutRegistry, PopoutResult, PopoutTarget } from "../host/popouts";
import type { HostSync } from "../host/sync";
import type { TabRegistry } from "../shell/tabs/registry";
import {
  MAX_WINDOWS,
  clampGeometry,
  cascadeGeometry,
  geometryValue,
  readGeometry,
} from "./window-geometry";
import type { Geometry, WindowBounds } from "./window-geometry";

export type WindowHostKind = "window" | "popout";

export interface WindowsRow {
  open: string[];
  host: Record<string, WindowHostKind>;
}

export type OpenResult = "opened" | "focused" | "limit";

export interface GeometryPort {
  get(key: string): Geometry | undefined;
  load(key: string): Promise<void>;
  save(key: string, geometry: Geometry): void;
  /** Releases the sync subscription; absent on the inert port. */
  dispose?(): void;
}

export interface WindowManagerDeps {
  registry: RowStore;
  tabs: Pick<TabRegistry, "open" | "move" | "close" | "snapshot">;
  geometry: GeometryPort;
  popouts?: Pick<PopoutRegistry, "open" | "focus" | "requestClose" | "isOpen" | "prune">;
  popoutTarget?: (key: string) => PopoutTarget;
  bounds: () => WindowBounds;
  /** `POPOUT_CLOSED` from a child; the channel already drops own/foreign ui. */
  sync?: Pick<HostSync, "subscribe">;
}

export interface WindowManager {
  subscribe(listener: () => void): () => void;
  snapshot(): WindowsRow;
  open(key: string, opts?: { tabId?: string }): OpenResult;
  close(key: string, opts?: { force?: boolean }): Promise<void>;
  dock(key: string, side: "left" | "right"): Promise<void>;
  expand(key: string): Promise<void>;
  popout(key: string): "opened" | "focused" | "rejected";
  focusPopout(key: string): void;
  restore(records: Array<{ key: string; tabId?: string }>): void;
  geometryOf(key: string): Geometry | undefined;
  setGeometry(key: string, next: Geometry, opts?: { persist?: boolean }): void;
  boundsChanged(): void;
  focus(key: string): void;
  closeAll(): void;
  /** Releases the popout and geometry subscriptions; idempotent. */
  dispose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Total read of `windows/registry`. The legacy `{ open: {} }` shape (an object
 * instead of an array) is the empty registry, not a crash. Duplicate and empty
 * keys are dropped, and a host entry only survives when its key is in `open`.
 */
export function readWindows(value: unknown): WindowsRow {
  if (!isRecord(value)) return { open: [], host: {} };
  const open: string[] = [];
  if (Array.isArray(value.open)) {
    for (const item of value.open) {
      if (typeof item === "string" && item.length > 0 && !open.includes(item)) open.push(item);
    }
  }
  const host: Record<string, WindowHostKind> = {};
  if (isRecord(value.host)) {
    for (const [key, kind] of Object.entries(value.host)) {
      if ((kind === "window" || kind === "popout") && open.includes(key)) host[key] = kind;
    }
  }
  return { open, host };
}

const WINDOWS_NAMESPACE = "windows";
const WINDOWS_SCOPE = "ui";

/**
 * Lazy per-surface geometry rows. The store is created on first `load` and
 * inserted into the caller's `rows` map under the same `<ns>/<key>@<scope>`
 * address grammar `host-boot.ts` uses (`windows/<surfaceKey>@ui`), so selectors
 * elsewhere find it. Reads always go through `store.getState().value`; there is
 * no second cache.
 */
export function createGeometryPort(deps: {
  uiId: string;
  client: Pick<UIStateClient, "get">;
  rows: Map<string, RowStore>;
  sync: Pick<HostSync, "subscribe">;
  defaults?: (key: string) => unknown;
}): GeometryPort {
  const stores = new Map<string, RowStore>();
  const hydrated = new Set<string>();
  const resolveDefault = deps.defaults ?? ((key: string) => defaultsFor(WINDOWS_NAMESPACE, key));

  // Mirrors host-boot.ts rowKey(): `<namespace>/<key>@<scope>`.
  function addressOf(key: string): string {
    return `${WINDOWS_NAMESPACE}/${key}@${WINDOWS_SCOPE}`;
  }

  function ensure(key: string): RowStore {
    let store = stores.get(key);
    if (!store) {
      store = createRowStore<unknown>({
        uiId: deps.uiId,
        namespace: WINDOWS_NAMESPACE,
        key,
        scope: WINDOWS_SCOPE,
        client: deps.client as UIStateClient,
      });
      stores.set(key, store);
      deps.rows.set(addressOf(key), store);
    }
    return store;
  }

  const unsubscribe = deps.sync.subscribe((message) => {
    if (message.type !== "UI_STATE_CHANGED") return;
    if (message.namespace !== WINDOWS_NAMESPACE || message.scope !== WINDOWS_SCOPE) return;
    const store = stores.get(message.key);
    if (!store) return;
    void deps.client
      .get(WINDOWS_NAMESPACE, message.key, WINDOWS_SCOPE)
      .then((row: Row | undefined) => {
        if (!store.getState().pending) store.applyRemote(row);
      })
      .catch((err) => console.warn(`windows: geometry re-read failed for ${message.key}`, err));
  });

  let disposed = false;

  return {
    get(key) {
      const store = stores.get(key);
      const raw = store?.getState().value;
      const stored = readGeometry(raw);
      if (stored) return stored;
      return readGeometry(resolveDefault(key)) ?? undefined;
    },
    async load(key) {
      const store = ensure(key);
      if (!hydrated.has(key)) {
        hydrated.add(key);
        store.rehydrate();
      }
      try {
        const row = await deps.client.get(WINDOWS_NAMESPACE, key, WINDOWS_SCOPE);
        if (!store.getState().pending) store.applyRemote(row);
      } catch (err) {
        console.warn(`windows: geometry load failed for ${key}`, err);
      }
    },
    save(key, geometry) {
      ensure(key).set(geometryValue(geometry));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
    },
  };
}

/**
 * The registry + geometry facade. `open` owns the open set, host transfer owns
 * only `host`, and geometry owns only the surface row.
 */
export function createWindowManager(deps: WindowManagerDeps): WindowManager {
  const runtime = new Map<string, Geometry>();
  const tabIds = new Map<string, string>();
  // Kind each key held before its popout handoff, and the keys whose child
  // already accepted a master close request. Both are runtime-only.
  const popoutOrigin = new Map<string, WindowHostKind>();
  const closing = new Set<string>();
  const listeners = new Set<() => void>();
  let cachedSnapshot: WindowsRow | null = null;

  function current(): WindowsRow {
    return readWindows(deps.registry.getState().value);
  }

  function notify(): void {
    cachedSnapshot = null;
    for (const listener of [...listeners]) listener();
  }

  deps.registry.subscribe(() => notify());

  function snapshot(): WindowsRow {
    if (cachedSnapshot) return cachedSnapshot;
    const row = current();
    cachedSnapshot = { open: [...row.open], host: { ...row.host } };
    return cachedSnapshot;
  }

  async function loadGeometry(key: string): Promise<void> {
    await deps.geometry.load(key);
    const loaded = deps.geometry.get(key);
    if (!loaded) return;
    const clamped = clampGeometry(loaded, deps.bounds());
    if (!deepEqual(runtime.get(key), clamped)) {
      runtime.set(key, clamped);
      notify();
    }
  }

  function targetFor(key: string): PopoutTarget {
    return deps.popoutTarget?.(key) ?? { kind: key };
  }

  function tabIdFor(key: string): string {
    return tabIds.get(key) ?? key;
  }

  function popoutId(key: string): string {
    return popoutKey(targetFor(key));
  }

  function defaultFor(key: string): Geometry {
    const row = current();
    const index = Math.max(0, row.open.indexOf(key));
    let previous: Geometry | null = null;
    for (let i = index - 1; i >= 0; i -= 1) {
      const candidate = runtime.get(row.open[i]) ?? deps.geometry.get(row.open[i]);
      if (candidate) {
        previous = candidate;
        break;
      }
    }
    return cascadeGeometry(previous, deps.bounds(), index);
  }

  function removeKey(key: string, row: WindowsRow): void {
    const open = row.open.filter((entry) => entry !== key);
    const host = { ...row.host };
    delete host[key];
    // One patch: open and host both changed for this key.
    deps.registry.patch({ open, host });
    runtime.delete(key);
    tabIds.delete(key);
    popoutOrigin.delete(key);
    closing.delete(key);
    notify();
  }

  /**
   * The child document closed a popout. A key we asked to close is gone; a key
   * the user closed from the child is re-hosted in-app at the kind it had
   * before the handoff. Either way the tab is never re-created and z-order is
   * never written.
   */
  function handlePopoutClosed(key: string): void {
    const row = current();
    if (!row.open.includes(key)) return;
    if (closing.has(key)) {
      removeKey(key, row);
      return;
    }
    if (row.host[key] !== "popout") return;
    const restored: WindowHostKind = popoutOrigin.get(key) ?? "window";
    deps.registry.patch({ host: { ...row.host, [key]: restored } });
    deps.tabs.open(tabIdFor(key), restored);
    focusKey(key);
    deps.popouts?.prune();
  }

  let focusedKey: string | null = null;

  function focusKey(key: string): void {
    // Z-order belongs to Window.Group; this only records the latest programmatic
    // focus and never touches `windows/registry`.
    if (focusedKey === key) return;
    focusedKey = key;
    notify();
  }

  function restore(records: Array<{ key: string; tabId?: string }>): void {
    const row = current();
    const open = [...row.open];
    const host = { ...row.host };
    let changed = false;
    for (const record of records) {
      if (record.key.length === 0) continue;
      if (open.includes(record.key)) {
        void loadGeometry(record.key);
        continue;
      }
      if (open.length >= MAX_WINDOWS) break;
      const tabId = record.tabId ?? record.key;
      tabIds.set(record.key, tabId);
      deps.tabs.open(tabId, "window");
      open.push(record.key);
      host[record.key] = "window";
      changed = true;
      void loadGeometry(record.key);
    }
    if (changed) deps.registry.patch({ open, host });
    notify();
  }

  // Seed runtime geometry for already-open windows so a reloaded UI restores
  // the stored rectangle before the first drag.
  for (const key of snapshot().open) void loadGeometry(key);

  // One subscription; the channel already drops own echoes and foreign ui ids,
  // so only `POPOUT_CLOSED` matters here.
  let unsubscribeSync: (() => void) | null =
    deps.sync?.subscribe((message) => {
      if (message.type !== "POPOUT_CLOSED") return;
      handlePopoutClosed(message.key);
    }) ?? null;
  let disposed = false;

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot,
    open(key, opts) {
      const row = current();
      if (row.open.includes(key)) {
        focusKey(key);
        return "focused";
      }
      if (row.open.length >= MAX_WINDOWS) return "limit";
      const tabId = opts?.tabId ?? key;
      tabIds.set(key, tabId);
      deps.tabs.open(tabId, "window");
      // One patch: a new window changes both the open set and the host map.
      deps.registry.patch({
        open: [...row.open, key],
        host: { ...row.host, [key]: "window" },
      });
      void loadGeometry(key);
      focusKey(key);
      return "opened";
    },
    async close(key, opts) {
      const row = current();
      if (!row.open.includes(key)) return;
      if (row.host[key] === "popout") {
        // Master-initiated close asks the child; it never calls win.close().
        // The record survives until `POPOUT_CLOSED` confirms the child is gone.
        closing.add(key);
        deps.popouts?.requestClose(popoutId(key));
        return;
      }
      const tabId = tabIdFor(key);
      if (deps.tabs.snapshot().hosts[tabId] !== undefined) {
        await deps.tabs.close(tabId, opts);
        const after = current();
        if (!after.open.includes(key)) return;
        // A dirty tab refuses the close; keep the window record intact.
        if (deps.tabs.snapshot().hosts[tabId] !== undefined) return;
        removeKey(key, after);
        return;
      }
      removeKey(key, row);
    },
    async dock(key, side) {
      const row = current();
      if (!row.open.includes(key)) return;
      const tabId = tabIdFor(key);
      await deps.tabs.move(tabId, side);
      if (deps.tabs.snapshot().hosts[tabId] !== side) return;
      const after = current();
      if (after.open.includes(key)) removeKey(key, after);
    },
    async expand(key) {
      const row = current();
      if (!row.open.includes(key)) return;
      const tabId = tabIdFor(key);
      await deps.tabs.move(tabId, "page");
      if (deps.tabs.snapshot().hosts[tabId] !== "page") return;
      const after = current();
      if (after.open.includes(key)) removeKey(key, after);
    },
    popout(key) {
      const row = current();
      if (!row.open.includes(key)) return "rejected";
      const target = targetFor(key);
      const id = popoutKey(target);
      if (row.host[key] === "popout" && deps.popouts?.isOpen(id)) return "focused";
      const result: PopoutResult = deps.popouts?.open(target) ?? "rejected";
      if (result === "rejected") return "rejected";
      popoutOrigin.set(key, row.host[key] ?? "window");
      const host = { ...row.host, [key]: "popout" as const };
      if (!deepEqual(row.host, host)) deps.registry.patch({ host });
      notify();
      return result === "opened" ? "opened" : "focused";
    },
    focusPopout(key) {
      deps.popouts?.focus(popoutId(key));
    },
    restore,
    geometryOf(key) {
      const cached = runtime.get(key) ?? deps.geometry.get(key);
      return cached ? clampGeometry(cached, deps.bounds()) : defaultFor(key);
    },
    setGeometry(key, next, opts) {
      const clamped = clampGeometry(next, deps.bounds());
      if (!deepEqual(runtime.get(key), clamped)) {
        runtime.set(key, clamped);
        notify();
      }
      if (!opts?.persist) return;
      const stored = deps.geometry.get(key);
      if (stored && deepEqual(stored, clamped)) return;
      deps.geometry.save(key, clamped);
    },
    boundsChanged() {
      const bounds = deps.bounds();
      let changed = false;
      for (const key of snapshot().open) {
        const existing = runtime.get(key) ?? deps.geometry.get(key);
        if (!existing) continue;
        const clamped = clampGeometry(existing, bounds);
        if (!deepEqual(existing, clamped)) {
          runtime.set(key, clamped);
          changed = true;
        }
      }
      if (changed) notify();
    },
    focus(key) {
      focusKey(key);
    },
    closeAll() {
      const row = current();
      if (row.open.length === 0) return;
      runtime.clear();
      tabIds.clear();
      popoutOrigin.clear();
      closing.clear();
      deps.registry.patch({ open: [], host: {} });
      notify();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeSync?.();
      unsubscribeSync = null;
      deps.geometry.dispose?.();
    },
  };
}
