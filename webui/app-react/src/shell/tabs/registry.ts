// Tab model (ui-foundation.md 8, Phase 2 contract table).
//
// One source of truth for rail layout: the `tabs/rails` row, read through
// `store.getState().value` on every operation. There is no second cache of
// `order`/`active`/`pinned` -- a mutation reads the row, computes the next
// complete `RailState` for the rail(s) it changes, and issues one `patch`.
//
// Runtime-only state for P2: the non-rail host map (`window`/`page`/`popout`)
// and the `visited` set. Phase 3 moves the host map to `windows/registry`; the
// visited set is the keep-alive input for `Tabs.Panel keepMounted`, so it stays
// in memory by design. `snapshot()` is referentially stable between
// notifications and both the row store and internal mutations notify on one
// channel.
//
// Dirty tabs are guarded: `close`/`move` consult the injected guard (default
// `assertCanLeave`) only while `isTabDirty(id)` is true, so a clean tab never
// pays for a dialog round trip.
//
// Wire shape: every write sends the complete `RailState` (order, active,
// pinned) for each changed side and nothing else. The row store applies an
// RFC 7386 merge patch, so `active: null` removes that key on the wire;
// `readRails` maps a missing `active` back to `null`. Pinned survives every
// write and is filtered to ids still in `order`. Z-order and focus are never
// persisted.

import { deepEqual } from "../../host/ui-state-client";
import type { RowStore } from "../../host/ui-state-row";
import { assertCanLeave, isTabDirty } from "./dirty-guard";
import type { ReactNode } from "react";

export type TabHost = "left" | "right" | "window" | "page" | "popout";

export interface TabDef {
  id: string;
  kind: string;
  title: string;
  icon?: ReactNode;
  render: () => ReactNode;
  defaultHost: TabHost;
  defaultSize?: { width: number; height: number };
}

export interface RailState {
  order: string[];
  active: string | null;
  pinned: string[];
}

export interface RailsRow {
  rails: { left: RailState; right: RailState };
}

export interface TabRegistrySnapshot {
  rails: RailsRow["rails"];
  hosts: Record<string, TabHost>;
  visited: string[];
}

export interface TabRegistry {
  register(def: TabDef): () => void;
  defs(): TabDef[];
  def(id: string): TabDef | undefined;
  snapshot(): TabRegistrySnapshot;
  subscribe(listener: () => void): () => void;
  open(id: string, host?: TabHost): void;
  activate(id: string): void;
  close(id: string, opts?: { force?: boolean }): Promise<void>;
  move(id: string, host: TabHost): Promise<void>;
  /**
   * Rekeys rail-hosted tab ids in ONE `tabs/rails` write (D-17 chat rebind):
   * order maps in place, `active` follows its tab, `pinned` survives, and a new
   * id inherits the old id's visited flag so a warm panel is not remounted. A
   * source that is not on a rail, a target already hosted, and an identity
   * mapping are skipped rather than duplicated.
   */
  rekeyRailTabs(map: ReadonlyMap<string, string>): void;
  isOpen(id: string): boolean;
  hasVisited(id: string): boolean;
}

const RAIL_SIDES = ["left", "right"] as const;

type RailSide = (typeof RAIL_SIDES)[number];

type Rails = RailsRow["rails"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) result.push(item);
  }
  return result;
}

function readRailState(value: unknown): RailState {
  const record = isRecord(value) ? value : {};
  const order: string[] = [];
  for (const id of stringList(record.order)) {
    if (!order.includes(id)) order.push(id);
  }
  const active =
    typeof record.active === "string" && order.includes(record.active) ? record.active : null;
  const pinned = new Set(stringList(record.pinned));
  return { order, active, pinned: order.filter((id) => pinned.has(id)) };
}

/**
 * Total read of the `tabs/rails` row value: arrays of strings only, `active`
 * only when it names a tab in `order`, `pinned` intersected with `order`.
 * Missing or junk input is the empty rail, with zero writes.
 */
export function readRails(value: unknown): RailsRow["rails"] {
  const record = isRecord(value) ? value : {};
  const rails = isRecord(record.rails) ? record.rails : {};
  return { left: readRailState(rails.left), right: readRailState(rails.right) };
}

function isRailHost(host: TabHost | null | undefined): host is RailSide {
  return host === "left" || host === "right";
}

function railSideOf(rails: Rails, id: string): RailSide | null {
  for (const side of RAIL_SIDES) {
    if (rails[side].order.includes(id)) return side;
  }
  return null;
}

function appendTab(state: RailState, id: string): RailState {
  const order = state.order.includes(id) ? state.order : [...state.order, id];
  return { order, active: id, pinned: state.pinned.filter((tabId) => order.includes(tabId)) };
}

/** Active moves to the next sibling, else the previous one, else `null`. */
function removeTab(state: RailState, id: string): RailState {
  const index = state.order.indexOf(id);
  if (index < 0) return state;
  const order = state.order.filter((tabId) => tabId !== id);
  const pinned = state.pinned.filter((tabId) => tabId !== id);
  let active = state.active;
  if (active === id) active = order[index] ?? order[index - 1] ?? null;
  if (active !== null && !order.includes(active)) active = null;
  return { order, active, pinned };
}

/** One rail state with every id passed through `rename`, order preserved. */
function remapRailState(state: RailState, rename: (id: string) => string): RailState {
  const order = state.order.map(rename);
  const active = state.active === null ? null : rename(state.active);
  const pinned = state.pinned.map(rename).filter((id) => order.includes(id));
  return { order, active, pinned };
}

export function createTabRegistry(opts: {
  store: RowStore;
  guard?: (id: string) => Promise<boolean>;
}): TabRegistry {
  const { store } = opts;
  const decideLeave = opts.guard ?? ((id: string) => assertCanLeave(id));

  const definitions = new Map<string, TabDef>();
  // Non-rail hosts only; rail membership is always read from the row.
  const detachedHosts = new Map<string, TabHost>();
  const visited = new Set<string>();
  const listeners = new Set<() => void>();
  let cachedSnapshot: TabRegistrySnapshot | null = null;

  function notify(): void {
    cachedSnapshot = null;
    for (const listener of [...listeners]) listener();
  }

  store.subscribe(() => notify());

  function readCurrentRails(): Rails {
    return readRails(store.getState().value);
  }

  function hostOf(rails: Rails, id: string): TabHost | null {
    return railSideOf(rails, id) ?? detachedHosts.get(id) ?? null;
  }

  /** One patch, complete `RailState` per changed side, rails payload only. */
  function writeRails(changed: Partial<Record<RailSide, RailState>>): void {
    store.patch({ rails: changed });
    notify();
  }

  function activateIn(rails: Rails, id: string): void {
    const side = railSideOf(rails, id);
    if (!side) {
      // A window/page/popout host renders outside the rails (Phase 3 raises it).
      if (visited.has(id)) return;
      visited.add(id);
      notify();
      return;
    }
    if (rails[side].active === id && visited.has(id)) return;
    visited.add(id);
    if (rails[side].active === id) {
      notify();
      return;
    }
    writeRails({ [side]: { ...rails[side], active: id } });
  }

  async function confirmLeave(id: string): Promise<boolean> {
    if (!isTabDirty(id)) return true;
    try {
      return await decideLeave(id);
    } catch {
      return false;
    }
  }

  function register(def: TabDef): () => void {
    definitions.set(def.id, def);
    notify();
    return () => {
      if (definitions.get(def.id) === def) {
        definitions.delete(def.id);
        notify();
      }
    };
  }

  function open(id: string, host?: TabHost): void {
    const def = definitions.get(id);
    if (!def) {
      console.warn(`tab registry: cannot open unregistered tab "${id}"`);
      return;
    }
    const rails = readCurrentRails();
    if (hostOf(rails, id)) {
      activateIn(rails, id);
      return;
    }
    const target = host ?? def.defaultHost;
    visited.add(id);
    if (isRailHost(target)) {
      writeRails({ [target]: appendTab(rails[target], id) });
      return;
    }
    detachedHosts.set(id, target);
    notify();
  }

  function activate(id: string): void {
    const rails = readCurrentRails();
    if (!hostOf(rails, id)) return;
    activateIn(rails, id);
  }

  async function close(id: string, closeOpts?: { force?: boolean }): Promise<void> {
    if (!hostOf(readCurrentRails(), id)) return;
    // The guard is injected at createTabRegistry (one decision path per
    // registry); `close` options carry only the explicit `force` bypass.
    if (!closeOpts?.force && !(await confirmLeave(id))) return;

    // The row (or the guard) may have changed while the decision was pending.
    const rails = readCurrentRails();
    if (!hostOf(rails, id)) {
      detachedHosts.delete(id);
      visited.delete(id);
      notify();
      return;
    }

    const changed: Partial<Record<RailSide, RailState>> = {};
    for (const side of RAIL_SIDES) {
      const next = removeTab(rails[side], id);
      if (!deepEqual(next, rails[side])) changed[side] = next;
    }
    detachedHosts.delete(id);
    visited.delete(id);
    if (Object.keys(changed).length > 0) writeRails(changed);
    else notify();
  }

  async function move(id: string, host: TabHost): Promise<void> {
    const before = readCurrentRails();
    if (!hostOf(before, id) || hostOf(before, id) === host) return;
    if (!(await confirmLeave(id))) return;

    const rails = readCurrentRails();
    const from = railSideOf(rails, id);
    if (hostOf(rails, id) === host) return;

    const strippedLeft = from === "left" ? removeTab(rails.left, id) : rails.left;
    const strippedRight = from === "right" ? removeTab(rails.right, id) : rails.right;
    const next: Rails = {
      left: host === "left" ? appendTab(strippedLeft, id) : strippedLeft,
      right: host === "right" ? appendTab(strippedRight, id) : strippedRight,
    };
    if (isRailHost(host)) detachedHosts.delete(id);
    else detachedHosts.set(id, host);

    const changed: Partial<Record<RailSide, RailState>> = {};
    for (const side of RAIL_SIDES) {
      if (!deepEqual(next[side], rails[side])) changed[side] = next[side];
    }
    if (Object.keys(changed).length > 0) writeRails(changed);
    else notify();
  }

  /**
   * D-17 chat rebind: one write, order preserved, `active` followed, `pinned`
   * re-filtered, and the visited flag moved so the keep-alive panel survives.
   */
  function rekeyRailTabs(map: ReadonlyMap<string, string>): void {
    if (map.size === 0) return;
    const rails = readCurrentRails();
    const hosted = new Set<string>();
    for (const side of RAIL_SIDES) for (const id of rails[side].order) hosted.add(id);
    const rename = (id: string): string => {
      const next = map.get(id);
      if (next === undefined || next === id) return id;
      return hosted.has(next) || detachedHosts.has(next) ? id : next;
    };
    const nextRails: Rails = {
      left: remapRailState(rails.left, rename),
      right: remapRailState(rails.right, rename),
    };
    for (const [from, to] of map) {
      if (from === to) continue;
      if (visited.delete(from)) visited.add(to);
    }
    const changed: Partial<Record<RailSide, RailState>> = {};
    for (const side of RAIL_SIDES) {
      if (!deepEqual(nextRails[side], rails[side])) changed[side] = nextRails[side];
    }
    if (Object.keys(changed).length > 0) writeRails(changed);
    else notify();
  }

  function snapshot(): TabRegistrySnapshot {
    if (cachedSnapshot) return cachedSnapshot;
    const rails = readCurrentRails();
    const hosts: Record<string, TabHost> = {};
    for (const side of RAIL_SIDES) {
      for (const id of rails[side].order) hosts[id] = side;
    }
    for (const [id, host] of detachedHosts) {
      if (hosts[id] === undefined) hosts[id] = host;
    }
    cachedSnapshot = { rails, hosts, visited: [...visited] };
    return cachedSnapshot;
  }

  return {
    register,
    defs: () => [...definitions.values()],
    def: (id) => definitions.get(id),
    snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open,
    activate,
    close,
    move,
    rekeyRailTabs,
    isOpen: (id) => hostOf(readCurrentRails(), id) !== null,
    hasVisited: (id) => visited.has(id),
  };
}
