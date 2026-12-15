// The one surface opener and the surface -> tab bridge (ui-remaining-surfaces.md
// 5.2/5.3, "No direct openWindowFor-style call"; Phase 1 split, P5.1b). A caller
// names an instance and a host; this module resolves the def, builds the one key
// (`surfaceInstanceKey`), refuses a host the def does not declare, registers the
// key's tab def, and hands the open to the document's window port
// (`windows/document-windows.ts`, R3.1) or to `TabRegistry.open`.
//
// The bridge is the only thing that turns a `SurfaceDef` into a `TabDef`, so the
// rail (`TabPanels`), a window (`WindowFrame`), and a popout document all render a
// surface through that one registration -- no rail list, no `renderSurface` prop,
// no second body path. `def.load()` runs inside `render()`, so no body module is
// statically imported by the registry, the router, or this file; the Suspense
// fallback is the state kit's `SkeletonBlock` and a rejected import renders
// `ErrorBlock` with a Retry that creates a fresh lazy module.
//
// One def per (registry, key): a repeat open focuses, and a host transfer moves
// the same record (`TabRegistry.move` / `WindowManager.dock` / `expand`), never a
// clone. Registration also covers the paths that never call `openSurface`: the
// reload path (rail order plus the manager's open set) and a popout document, which
// renders the shared `windows/registry` row. `adoptSurfaceTabs` is that one
// reconciler, driven by the published document port.
//
// A `transient` kind is session-only: it is never restored and never addressed by a
// URL, so a caller can only open it programmatically here. A `route: false` kind is
// refused by the window route (host/router.tsx), not by this function.
//
// Two P5 additions ride the same opener: `instance.tab` is written to the instance
// tab store (`instance-tab.ts`) before an open or a focus, and the popout branch
// asks `assertCanLeave(key)` first (E-06), so a dirty draft never crosses
// documents. `host-boot.ts` rebuilds the same key and tab in a popout document,
// which is why `popoutTargetFor` projects `tab`.

import { Component, Suspense, createElement, lazy } from "react";
import type { ComponentType, ReactNode } from "react";
import { ErrorBlock, SkeletonBlock } from "../panels/state-blocks";
import { assertCanLeave } from "../shell/tabs/dirty-guard";
import type { TabDef, TabHost, TabRegistry } from "../shell/tabs/registry";
import { documentWindows, subscribeDocumentWindows } from "../windows/document-windows";
import type { DocumentWindows } from "../windows/document-windows";
import { surfaceTitle } from "../windows/window-surface";
import "./index"; // the table must be seeded before a def lookup
import { parseSurfaceInstance, surfaceInstanceKey } from "./instances";
import { setTab } from "./instance-tab";
import { surfaceFor } from "./registry";
import type { SurfaceDef, SurfaceHost, SurfaceInstance, SurfaceProps } from "./types";

export type OpenSurfaceResult =
  | "opened"
  | "focused"
  | "moved"
  | "limit"
  | "rejected"
  | "unknown"
  | "unavailable";

/**
 * Surface host -> tab host. A popout keeps the `window` tab record: the manager
 * moves the key's *document*, and the tab registry never grows a second host kind
 * for it.
 */
const TAB_HOST: Record<SurfaceHost, TabHost> = {
  "rail-left": "left",
  "rail-right": "right",
  window: "window",
  popout: "window",
  page: "page",
};

const RAIL_SIDES = ["left", "right"] as const;

interface SurfaceBodyProps extends SurfaceProps {
  def: SurfaceDef;
  /** The def's title projected for this key; the fallback and error copy. */
  title: string;
}

interface SurfaceBodyState {
  Body: ComponentType<SurfaceProps>;
  error: Error | null;
}

/**
 * One mounted surface body. The lazy module is created per attempt, so Retry
 * re-imports instead of replaying a cached rejection, and a throw becomes one
 * `ErrorBlock` instead of a blank host.
 */
class SurfaceBody extends Component<SurfaceBodyProps, SurfaceBodyState> {
  state: SurfaceBodyState;

  constructor(props: SurfaceBodyProps) {
    super(props);
    this.state = { Body: lazy(() => props.def.load()), error: null };
  }

  static getDerivedStateFromError(error: unknown): Pick<SurfaceBodyState, "error"> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  private retry = (): void => {
    this.setState({ Body: lazy(() => this.props.def.load()), error: null });
  };

  render(): ReactNode {
    const { title, windowKey, kind } = this.props;
    const { Body, error } = this.state;
    if (error !== null) {
      return createElement(ErrorBlock, {
        title: `${title} unavailable`,
        message: error.message === "" ? "This surface could not be loaded." : error.message,
        retry: this.retry,
      });
    }
    return createElement(
      Suspense,
      { fallback: createElement(SkeletonBlock, { variant: "panel", label: `Loading ${title}` }) },
      createElement(Body, { windowKey, kind }),
    );
  }
}

/** The tab def of one instance key: title, host, size, and the lazy body. */
function tabDefFor(key: string, def: SurfaceDef): TabDef {
  const title = surfaceTitle(def, key);
  return {
    id: key,
    kind: def.kind,
    title,
    render: () => createElement(SurfaceBody, { def, title, windowKey: key, kind: def.kind }),
    defaultHost: TAB_HOST[def.defaultHost],
    defaultSize: def.defaultSize,
  };
}

/** The defs this module registered, per registry; a def it did not own is never disposed. */
const registrations = new WeakMap<TabRegistry, Map<string, () => void>>();

// Registration inside an open, or inside one reconciliation pass, must not send
// our own port listener a key that is not hosted yet: the listener would prune the
// def it just saw registered.
let paused = 0;

function guarded<T>(step: () => T): T {
  paused += 1;
  try {
    return step();
  } finally {
    paused -= 1;
  }
}

function ownedDefs(tabs: TabRegistry): Map<string, () => void> {
  let owned = registrations.get(tabs);
  if (owned === undefined) {
    owned = new Map<string, () => void>();
    registrations.set(tabs, owned);
  }
  return owned;
}

/**
 * Registers `key`'s tab def in `tabs` once. `false` means the key is not a surface
 * instance (a foreign id such as guided's, or junk carried by a row); an id another
 * module already registered is left alone, because a second def would replace it.
 */
function adoptSurfaceTab(tabs: TabRegistry, key: string): boolean {
  const owned = ownedDefs(tabs);
  if (owned.has(key)) return true;
  if (tabs.def(key) !== undefined) return true;
  const parsed = parseSurfaceInstance(key);
  if (!parsed.ok) return false;
  const def = surfaceFor(parsed.instance.kind);
  if (def === undefined) return false;
  owned.set(key, tabs.register(tabDefFor(key, def)));
  return true;
}

function pruneDefs(tabs: TabRegistry, keep: ReadonlySet<string>): void {
  const owned = registrations.get(tabs);
  if (owned === undefined) return;
  for (const [key, dispose] of [...owned]) {
    if (keep.has(key)) continue;
    dispose();
    owned.delete(key);
  }
}

/**
 * Makes the registry's defs equal the keys this document must render: the rail
 * order, every tab host, the published manager's open set, plus `extraKeys` (a
 * caller that is about to host keys the snapshot cannot show yet). Idempotent, and
 * it drops the defs of keys that left every host, so a closed instance never
 * lingers in the tab picker.
 */
export function adoptSurfaceTabs(tabs: TabRegistry, extraKeys: readonly string[] = []): void {
  if (paused > 0) return;
  guarded(() => {
    const snapshot = tabs.snapshot();
    const keys = new Set<string>(extraKeys);
    for (const side of RAIL_SIDES) {
      for (const id of snapshot.rails[side].order) keys.add(id);
    }
    for (const id of Object.keys(snapshot.hosts)) keys.add(id);
    const port = documentWindows();
    // A persisted window is rendered from the manager's open set even before its
    // tab is hosted (the restore path), and a popout route key is rendered even
    // when the shared registry has no entry for it, so both defs must exist.
    if (port !== undefined && port.tabs === tabs) {
      for (const key of port.manager.snapshot().open) keys.add(key);
      for (const key of port.pinnedKeys ?? []) keys.add(key);
    }
    for (const key of keys) adoptSurfaceTab(tabs, key);
    pruneDefs(tabs, keys);
  });
}

let boundPort: DocumentWindows | null = null;
let stopTabs: (() => void) | null = null;
let stopManager: (() => void) | null = null;

/**
 * Follows the one published document port. A port that binds after mount (the
 * layer's effect, in the master and in each popout) gets every hosted key adopted,
 * and both subscriptions keep the defs in step with the rails and the open set. A
 * cleared port stops the subscriptions but keeps the defs: they belong to a tab
 * registry that outlives the layer, so a temporarily bound dev layer never empties
 * the app rails.
 */
function syncPort(): void {
  const port = documentWindows() ?? null;
  if (port === boundPort) return;
  stopTabs?.();
  stopManager?.();
  boundPort = port;
  stopTabs = null;
  stopManager = null;
  if (port === null) return;
  // Reconciliation needs the registry's read and notify surface. A port published
  // by a launcher-only double (guided's tests bind `{ register }` and a manager)
  // cannot be reconciled, and it never renders a surface body either, so it is left
  // untouched rather than throwing out of `bindDocumentWindows`.
  if (typeof port.tabs.subscribe !== "function" || typeof port.tabs.snapshot !== "function") {
    return;
  }
  const pinned = port.pinnedKeys ?? [];
  const run = (): void => adoptSurfaceTabs(port.tabs, pinned);
  stopTabs = port.tabs.subscribe(run);
  stopManager = port.manager.subscribe(run);
  adoptSurfaceTabs(port.tabs, pinned);
}

subscribeDocumentWindows(syncPort);
syncPort();

/**
 * Opens `instance` at `host` (the def's `defaultHost` when absent). Results:
 * `unknown` (no such kind), `rejected` (host or popout not declared, or a dirty
 * draft refuses the popout), `unavailable` (no window layer published a port in
 * this document), `limit` (the window cap), `opened`, `focused` (already live at
 * that host), `moved` (transferred hosts).
 */
export async function openSurface(
  instance: SurfaceInstance,
  host?: SurfaceHost,
): Promise<OpenSurfaceResult> {
  const def = surfaceFor(instance.kind);
  if (def === undefined) return "unknown";
  const target = host ?? def.defaultHost;
  if (!def.hosts.includes(target)) return "rejected";
  if (target === "popout" && !def.popout) return "rejected";

  const port = documentWindows();
  if (port === undefined) return "unavailable";
  const key = surfaceInstanceKey(instance);
  const { manager, tabs } = port;
  // E-06 at the one programmatic entry point (D-5a-10): a dirty draft never
  // crosses documents, so the popout is refused before a host record or the tab
  // store is written. The window menu gates the same key (`window-actions.ts`).
  if (target === "popout" && !(await assertCanLeave(key))) return "rejected";
  // The active tab is session state, never part of the key (D-5a-1): record it
  // before the open/focus so the body, the popout target, and `?tab=` agree.
  if (instance.tab !== undefined && instance.tab !== "") setTab(key, instance.tab);
  // The def lands before the open, or `TabRegistry.open` has no body to host; the
  // guard keeps that registration's own notification from pruning it.
  if (!guarded(() => adoptSurfaceTab(tabs, key))) return "unknown";
  const hosted = tabs.snapshot().hosts[key];

  if (target === "window" || target === "popout") {
    const moved = hosted !== undefined && hosted !== "window";
    if (moved) await tabs.move(key, "window");
    const opened = manager.open(key, { tabId: key });
    if (opened === "limit" || opened === "unknown") return opened;
    if (target === "window") {
      if (moved) return "moved";
      return opened === "opened" ? "opened" : "focused";
    }
    const popped = manager.popout(key);
    if (popped === "rejected") return "rejected";
    return popped === "opened" ? (moved ? "moved" : "opened") : "focused";
  }

  // A rail/page destination for a key that is currently a window: the manager's
  // own transfer path removes the record and moves the tab in one decision.
  if (manager.snapshot().open.includes(key)) {
    if (target === "rail-left") await manager.dock(key, "left");
    else if (target === "rail-right") await manager.dock(key, "right");
    else await manager.expand(key);
    return "moved";
  }

  const desired = TAB_HOST[target];
  if (hosted === undefined) {
    tabs.open(key, desired);
    return "opened";
  }
  if (hosted === desired) {
    tabs.activate(key);
    return "focused";
  }
  await tabs.move(key, desired);
  return "moved";
}
