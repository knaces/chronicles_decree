// The single writer for `windows/registry` and the runtime window geometry
// cache (ui-foundation.md 11, ui-state-store.md 6/12, F-11).
//
// Registry shape: `{ open: string[], host: Record<string, "window"|"popout"> }`.
// `open` names every persisted surface currently hosted by an in-app window or
// handed to a popout; `host[key]` records which. Dock/expand remove the key from
// both. The row is written on open/close/host change only, never on focus:
// z-order is runtime-only state owned by `Window.Group`.
//
// Surface kinds come from `src/surfaces`: `surfaceKindOf(key)` decides whether a
// key is a window at all, and the def supplies `defaultSize`, `minSize`,
// `transient`, and `transfers`. A transient key (`transient: true`) is never
// written to the row and never restored: it lives in the runtime `transientOpen`
// set and the snapshot merges that set after the row's order. A persisted key
// whose kind is no longer registered is pruned once at construction, in one
// patch, and named in a debug note.
//
// Geometry lives in one row per surface address (`windows/<address.key>` at
// `<address.scope>`), cached only in the runtime map below, seeded from
// `GeometryPort.load`. The instance key is projected into the server row
// grammar by `window-geometry.ts` `geometryAddressFor` (chat-scoped instances
// keep `key=<kind>, scope=chat:<id>`; turns add `.turn.<n>`; global uses `ui`).
// A key with no stored rectangle defaults to its def's `defaultSize` at the
// cascade position; `open`, `geometryOf`, and `restore` all share that one path.
// `setGeometry` persists only at a drag/resize end, skips deep-equal writes, and
// never writes a transient key's rectangle, so a drag does not 409 a concurrent
// host change (ui-state-store.md 12). Each registry write is one patch naming
// only the keys that changed.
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
import { assertCanLeave } from "../shell/tabs/dirty-guard";
import type { TabRegistry } from "../shell/tabs/registry";
import "../surfaces";
import { surfaceKindOf } from "../surfaces";
import {
  MAX_WINDOWS,
  clampGeometry,
  cascadeGeometry,
  geometryAddressFor,
  geometryValue,
  readGeometry,
} from "./window-geometry";
import type { Geometry, GeometryAddress, WindowBounds } from "./window-geometry";
import { surfaceDefFor } from "./window-surface";

export type WindowHostKind = "window" | "popout";

export interface WindowsRow {
  open: string[];
  host: Record<string, WindowHostKind>;
}

/** `"unknown"` is a key whose kind is not registered: nothing was written. */
export type OpenResult = "opened" | "focused" | "limit" | "unknown";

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
  /**
   * The key's popout projection; `undefined` means the key has none (a `route:
   * false` or non-poppable kind), and the manager then falls back to the raw key.
   */
  popoutTarget?: (key: string) => PopoutTarget | undefined;

  bounds: () => WindowBounds;
  /** `POPOUT_CLOSED` from a child; the channel already drops own/foreign ui. */
  sync?: Pick<HostSync, "subscribe">;
  /** Called with the refused key after `open` reports "limit". */
  onLimit?: (key: string) => void;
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
  /** Re-opens the tabs of persisted keys after a reload; never writes the row. */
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

interface GeometryEntry {
  address: GeometryAddress;
  store: RowStore;
}

function addressId(address: GeometryAddress): string {
  return `${address.key}@${address.scope}`;
}

/**
 * Lazy per-surface geometry rows. The store is created on first `load`/`save`
 * and inserted into the caller's `rows` map under `host-boot.ts`'s address
 * grammar (`windows/<address.key>@<address.scope>`, e.g.
 * `windows/history@chat:1`), so selectors and `UI_STATE_CHANGED` re-reads find
 * the same row. `GeometryPort`'s parameter stays the window/instance key; the
 * row address derives from `geometryAddressFor`. Reads always go through
 * `store.getState().value`; there is no second cache.
 */
export function createGeometryPort(deps: {
  uiId: string;
  client: Pick<UIStateClient, "get">;
  rows: Map<string, RowStore>;
  sync: Pick<HostSync, "subscribe">;
  defaults?: (key: string, scope: string) => unknown;
}): GeometryPort {
  const stores = new Map<string, GeometryEntry>();
  const hydrated = new Set<string>();
  const resolveDefault =
    deps.defaults ??
    ((key: string, scope: string) => defaultsFor(WINDOWS_NAMESPACE, key, scope));

  function entryFor(key: string): GeometryEntry | undefined {
    return stores.get(addressId(geometryAddressFor(key)));
  }

  function ensure(key: string): GeometryEntry {
    const address = geometryAddressFor(key);
    const id = addressId(address);
    let entry = stores.get(id);
    if (!entry) {
      const store = createRowStore<unknown>({
        uiId: deps.uiId,
        namespace: WINDOWS_NAMESPACE,
        key: address.key,
        scope: address.scope,
        client: deps.client as UIStateClient,
      });
      entry = { address, store };
      stores.set(id, entry);
      deps.rows.set(`${WINDOWS_NAMESPACE}/${address.key}@${address.scope}`, store);
    }
    return entry;
  }

  const unsubscribe = deps.sync.subscribe((message) => {
    if (message.type !== "UI_STATE_CHANGED") return;
    if (message.namespace !== WINDOWS_NAMESPACE) return;
    const entry = stores.get(addressId({ key: message.key, scope: message.scope }));
    if (!entry) return;
    const { store } = entry;
    void deps.client
      .get(WINDOWS_NAMESPACE, message.key, message.scope)
      .then((row: Row | undefined) => {
        if (!store.getState().pending) store.applyRemote(row);
      })
      .catch((err) =>
        console.warn(`windows: geometry re-read failed for ${message.key}@${message.scope}`, err),
      );
  });

  let disposed = false;

  return {
    get(key) {
      const address = geometryAddressFor(key);
      const entry = entryFor(key);
      const stored = readGeometry(entry?.store.getState().value);
      if (stored) return stored;
      return readGeometry(resolveDefault(address.key, address.scope)) ?? undefined;
    },
    async load(key) {
      const { address, store } = ensure(key);
      const id = addressId(address);
      if (!hydrated.has(id)) {
        hydrated.add(id);
        store.rehydrate();
      }
      try {
        const row = await deps.client.get(WINDOWS_NAMESPACE, address.key, address.scope);
        if (!store.getState().pending) store.applyRemote(row);
      } catch (err) {
        console.warn(`windows: geometry load failed for ${address.key}@${address.scope}`, err);
      }
    },
    save(key, geometry) {
      ensure(key).store.set(geometryValue(geometry));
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
  // Transient keys (`transient: true` on the def) live here, never in the row.
  const transientOpen = new Set<string>();
  // Kind each key held before its popout handoff, and the keys whose child
  // already accepted a master close request. Both are runtime-only.
  const popoutOrigin = new Map<string, WindowHostKind>();
  const closing = new Set<string>();
  const listeners = new Set<() => void>();
  let cachedSnapshot: WindowsRow | null = null;
  let focusedKey: string | null = null;

  function current(): WindowsRow {
    return readWindows(deps.registry.getState().value);
  }

  function notify(): void {
    cachedSnapshot = null;
    for (const listener of [...listeners]) listener();
  }

  deps.registry.subscribe(() => notify());

  // Drop persisted keys whose kind is no longer registered: a removed surface
  // must not come back as an untitled, bodyless window on the next reload. One
  // patch, only when something changed, and every dropped key is named.
  const persisted = current();
  const dropped = persisted.open.filter((key) => surfaceKindOf(key) === undefined);
  if (dropped.length > 0) {
    const host: Record<string, WindowHostKind> = {};
    for (const [key, kind] of Object.entries(persisted.host)) {
      if (!dropped.includes(key)) host[key] = kind;
    }
    console.debug(`windows: dropped unregistered window keys: ${dropped.join(", ")}`);
    deps.registry.patch({ open: persisted.open.filter((key) => !dropped.includes(key)), host });
  }

  function snapshot(): WindowsRow {
    if (cachedSnapshot) return cachedSnapshot;
    const row = current();
    const open = [...row.open];
    const host: Record<string, WindowHostKind> = { ...row.host };
    for (const key of open) {
      // The render contract is total: every open key has a host, and a row
      // written before host existed reads as an in-app window.
      if (host[key] === undefined) host[key] = "window";
    }
    for (const key of transientOpen) {
      // Row order first, then transient insertion order.
      if (!open.includes(key)) open.push(key);
      if (host[key] === undefined) host[key] = "window";
    }
    cachedSnapshot = { open, host };
    return cachedSnapshot;
  }

  function dropRuntime(key: string): void {
    runtime.delete(key);
    tabIds.delete(key);
    popoutOrigin.delete(key);
    closing.delete(key);
    if (focusedKey === key) focusedKey = null;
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

  function targetFor(key: string): PopoutTarget | undefined {
    // A supplied projection answers for every key: `undefined` means this kind has
    // no popout at all (`route: false` or not poppable), so no target is invented.
    return deps.popoutTarget ? deps.popoutTarget(key) : { kind: key };
  }

  function tabIdFor(key: string): string {
    return tabIds.get(key) ?? key;
  }

  function popoutId(key: string): string {
    return popoutKey(targetFor(key) ?? { kind: key });
  }

  /**
   * The one default-geometry path. A def's `defaultSize` wins over the cascade
   * size; the cascade still owns x/y and the previous-window offset.
   */
  function defaultFor(key: string): Geometry {
    const open = snapshot().open;
    const index = Math.max(0, open.indexOf(key));
    let previous: Geometry | null = null;
    for (let i = index - 1; i >= 0; i -= 1) {
      const candidate = runtime.get(open[i]) ?? deps.geometry.get(open[i]);
      if (candidate) {
        previous = candidate;
        break;
      }
    }
    const cascade = cascadeGeometry(previous, deps.bounds(), index);
    const size = surfaceDefFor(key)?.defaultSize;
    if (!size) return cascade;
    return clampGeometry(
      { x: cascade.x, y: cascade.y, width: size.width, height: size.height, collapsed: cascade.collapsed },
      deps.bounds(),
    );
  }

  function removeKey(key: string, row: WindowsRow): void {
    const open = row.open.filter((entry) => entry !== key);
    const host = { ...row.host };
    delete host[key];
    // One patch: open and host both changed for this key.
    deps.registry.patch({ open, host });
    dropRuntime(key);
    notify();
  }

  interface ReportedPopoutKey {
    kind: string;
    chatId?: string;
    turn?: string;
  }

  /** The child's `popoutKey` grammar: `kind[:chatId[:tab][:turn<n>]]`. */
  function parseReportedPopoutKey(reported: string): ReportedPopoutKey | null {
    const parts = reported.split(":");
    const kind = parts[0] ?? "";
    if (kind.length === 0) return null;
    if (parts.length === 1) return { kind };
    const chatId = parts[1] ?? "";
    if (chatId.length === 0) return null;
    const last = parts.length >= 3 ? parts[parts.length - 1] ?? "" : "";
    const turn = /^turn\d+$/.test(last) ? last.slice("turn".length) : undefined;
    return turn === undefined ? { kind, chatId } : { kind, chatId, turn };
  }

  /**
   * Child messages carry the P1 `popoutKey` projection (`history:1`,
   * `turn-detail:1:turn7`, `chat-settings:1:<tab>`), while `windows/registry`
   * keys are surface instance keys (`history@chat:1`, ...). Resolve the report:
   * an exact open instance key is accepted for legacy/raw keys; otherwise the
   * reported key is matched against each open key's own popout projection,
   * then structurally by kind+chat+turn (the child's active tab can differ from
   * the master's `?tab=` projection; kind+chat+turn still names one instance).
   */
  function resolvePopoutClosedKey(reported: string, row: WindowsRow): string | null {
    if (row.open.includes(reported)) return reported;
    for (const candidate of row.open) {
      const target = targetFor(candidate);
      if (target !== undefined && popoutKey(target) === reported) return candidate;
    }
    const parsed = parseReportedPopoutKey(reported);
    if (parsed === null) return null;
    for (const candidate of row.open) {
      const target = targetFor(candidate);
      if (target === undefined || target.kind !== parsed.kind) continue;
      const chat = target.chatId === undefined ? undefined : String(target.chatId);
      if (chat !== parsed.chatId) continue;
      const turn = target.turn === undefined ? undefined : String(target.turn);
      if (turn !== parsed.turn) continue;
      return candidate;
    }
    return null;
  }

  /**
   * The child document closed a popout. A key we asked to close is gone; a key
   * the user closed from the child is re-hosted in-app at the kind it had
   * before the handoff. Either way the tab is never re-created and z-order is
   * never written.
   */
  function handlePopoutClosed(reported: string): void {
    const row = current();
    const key = resolvePopoutClosedKey(reported, row);
    if (key === null) return;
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

  function focusKey(key: string): void {
    // Z-order belongs to Window.Group; this only records the latest programmatic
    // focus and never touches `windows/registry`.
    if (focusedKey === key) return;
    focusedKey = key;
    notify();
  }

  /**
   * The reload path: a persisted key whose tab registry has no host needs its
   * tab back. The row is the input, so this never writes it; repeated calls are
   * idempotent because the second pass finds every tab hosted. Unknown and
   * transient kinds are skipped, and no more than `MAX_WINDOWS` keys are hosted.
   */
  function restore(records: Array<{ key: string; tabId?: string }>): void {
    const hosted = deps.tabs.snapshot().hosts;
    let slots = MAX_WINDOWS;
    for (const record of records) {
      const key = record.key;
      if (key.length === 0) continue;
      if (transientOpen.has(key)) continue;
      const def = surfaceDefFor(key);
      if (def === undefined || def.transient === true) continue;
      const tabId = record.tabId ?? key;
      if (hosted[tabId] === undefined) {
        if (slots <= 0) break;
        slots -= 1;
        tabIds.set(key, tabId);
        deps.tabs.open(tabId, "window");
      } else if (hosted[tabId] === "left" || hosted[tabId] === "right") {
        // One host per tab: a persisted window key that still sits in a rail
        // order (for example the default Media tab during a restored window)
        // moves out of the rail instead of rendering a second body in it.
        tabIds.set(key, tabId);
        void deps.tabs.move(tabId, "window");
      }
      void loadGeometry(key);
    }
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
      if (row.open.includes(key) || transientOpen.has(key)) {
        focusKey(key);
        return "focused";
      }
      const def = surfaceDefFor(key);
      if (def === undefined) {
        console.debug(`windows: open refused, "${key}" has no registered surface kind`);
        return "unknown";
      }
      if (row.open.length + transientOpen.size >= MAX_WINDOWS) {
        deps.onLimit?.(key);
        return "limit";
      }
      const tabId = opts?.tabId ?? key;
      tabIds.set(key, tabId);
      deps.tabs.open(tabId, "window");
      if (def.transient === true) {
        transientOpen.add(key);
      } else {
        // One patch: a new window changes both the open set and the host map.
        deps.registry.patch({
          open: [...row.open, key],
          host: { ...row.host, [key]: "window" },
        });
      }
      void loadGeometry(key);
      focusKey(key);
      return "opened";
    },
    async close(key, opts) {
      const row = current();
      const transient = transientOpen.has(key);
      if (!transient && !row.open.includes(key)) return;
      const tabId = tabIdFor(key);
      if (!transient && row.host[key] === "popout") {
        // Master-initiated close asks the child; it never calls win.close().
        // The record survives until `POPOUT_CLOSED` confirms the child is gone.
        closing.add(key);
        deps.popouts?.requestClose(popoutId(key));
        return;
      }
      if (deps.tabs.snapshot().hosts[tabId] !== undefined) {
        await deps.tabs.close(tabId, opts);
        // A dirty tab refuses the close; keep the window record intact.
        if (deps.tabs.snapshot().hosts[tabId] !== undefined) return;
      } else if (!opts?.force && !(await assertCanLeave(tabId))) {
        // A restored-before-boot key can render before its tab host exists:
        // consult the one dirty guard directly so a draft is never discarded.
        return;
      }
      if (transient) {
        transientOpen.delete(key);
        dropRuntime(key);
        notify();
        return;
      }
      const after = current();
      if (!after.open.includes(key)) {
        dropRuntime(key);
        return;
      }
      removeKey(key, after);
    },
    async dock(key, side) {
      const row = current();
      const transient = transientOpen.has(key);
      if (!transient && !row.open.includes(key)) return;
      const tabId = tabIdFor(key);
      await deps.tabs.move(tabId, side);
      if (deps.tabs.snapshot().hosts[tabId] !== side) return;
      if (transient) {
        transientOpen.delete(key);
        dropRuntime(key);
        notify();
        return;
      }
      const after = current();
      if (after.open.includes(key)) removeKey(key, after);
    },
    async expand(key) {
      const row = current();
      const transient = transientOpen.has(key);
      if (!transient && !row.open.includes(key)) return;
      const tabId = tabIdFor(key);
      await deps.tabs.move(tabId, "page");
      if (deps.tabs.snapshot().hosts[tabId] !== "page") return;
      if (transient) {
        transientOpen.delete(key);
        dropRuntime(key);
        notify();
        return;
      }
      const after = current();
      if (after.open.includes(key)) removeKey(key, after);
    },
    popout(key) {
      const row = current();
      if (!row.open.includes(key)) return "rejected";
      const target = targetFor(key);
      // A kind whose def declares no popout produces no target and no window.
      if (target === undefined) return "rejected";
      const id = popoutKey(target);
      if (row.host[key] === "popout" && deps.popouts?.isOpen(id)) return "focused";
      const result: PopoutResult = deps.popouts?.open(target) ?? "rejected";
      if (result === "rejected") return "rejected";
      popoutOrigin.set(key, row.host[key] ?? "window");
      // The master frame unmounts while the key lives in the child; the focus
      // record must not suppress the notify when the key returns in-app.
      if (focusedKey === key) focusedKey = null;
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
      // A transient key owns no geometry row: its rectangle never outlives the
      // session, so a drag writes nothing.
      if (surfaceDefFor(key)?.transient === true) return;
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
      const hadTransient = transientOpen.size > 0;
      transientOpen.clear();
      runtime.clear();
      tabIds.clear();
      popoutOrigin.clear();
      closing.clear();
      focusedKey = null;
      if (row.open.length > 0) deps.registry.patch({ open: [], host: {} });
      if (row.open.length > 0 || hadTransient) notify();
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
