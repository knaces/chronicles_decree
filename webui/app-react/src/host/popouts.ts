// Popout browser windows (ui-host.md section 9). The master window owns the
// Map<key, handle>; it never reads or writes the child document. The handle is
// the source of truth for liveness, so the features string must never carry
// `noopener` (H-13) -- without the handle there is no focus or closed check.
//
// Geometry lives in the declared `windows/popouts` row (`{ byKey: ... }`), one
// sub-entry per popout key, so a reopened popout keeps its rectangle
// (ui-integration-remediation R1.4/RM-7). There is no in-memory geometry cache:
// `open` resolves explicit -> row entry -> centred default, then writes the
// resolved rectangle back through the port.
import { deepEqual } from "./ui-state-client";
import type { Row, UIStateClient } from "./ui-state-client";
import { createRowStore } from "./ui-state-row";
import type { RowStore } from "./ui-state-row";
import type { HostSync } from "./sync";
import { windowPath } from "./url";

export interface PopoutTarget {
  kind: string;
  chatId?: string | number;
  tab?: string;
  /** `turn-detail`'s turn (R-1): several detail popouts coexist on one chat. */
  turn?: string | number;
}

export interface PopoutWindow {
  closed: boolean;
  focus(): void;
  close(): void;
}

export type PopoutResult = "opened" | "focused" | "rejected";

export interface PopoutGeometry {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

/**
 * The `windows/popouts` row facade. `get` is total (no row, no entry, or junk
 * input reads as "nothing stored"); `save` patches only this key's sub-entry,
 * read-modify-write on the one row, and skips a deep-equal write.
 */
export interface PopoutGeometryPort {
  get(popoutKey: string): PopoutGeometry | undefined;
  save(popoutKey: string, geometry: PopoutGeometry): void;
  /** Releases the sync subscription; absent on the inert port. */
  dispose?(): void;
}

export interface PopoutRegistry {
  open(target: PopoutTarget, geometry?: PopoutGeometry): PopoutResult;
  focus(key: string): boolean;
  requestClose(key: string): void;
  isOpen(key: string): boolean;
  keys(): string[];
  prune(): string[];
  dispose(): void;
}

export const DEFAULT_POPOUT_SIZE = [520, 760] as const;

export const MAX_POPOUTS = 8;

const WINDOW_NAME_MAX_LEN = 60;

/**
 * `kind`, `kind:chatId`, `kind:chatId:tab`, then an additive `turn<n>` (R-1):
 * `turn-detail:12:turn7`. A tab or a turn is only appended with a chat id --
 * `kind:tab` would be indistinguishable from `kind:chatId`, and a turn without its
 * chat addresses nothing. The route carries the same values as `?chat`/`?tab`/
 * `?turn`, so the child rebuilds this exact key from its own URL.
 */
export function popoutKey(target: PopoutTarget): string {
  const parts = [target.kind];
  if (target.chatId !== undefined) {
    parts.push(String(target.chatId));
    if (target.tab !== undefined) parts.push(target.tab);
    if (target.turn !== undefined) parts.push(`turn${String(target.turn)}`);
  }
  return parts.join(":");
}

export function popoutWindowName(uiId: string, key: string): string {
  const name = `chronicles-${uiId}-${key.split(":").join("-")}`;
  return name.length > WINDOW_NAME_MAX_LEN ? name.slice(0, WINDOW_NAME_MAX_LEN) : name;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.round(value), min), max);
}

function resolveGeometry(
  requested: PopoutGeometry | undefined,
  screen: { width: number; height: number },
): { left: number; top: number; width: number; height: number } {
  const screenWidth = Math.max(0, Math.round(screen.width));
  const screenHeight = Math.max(0, Math.round(screen.height));
  const wantedWidth = requested?.width !== undefined && requested.width > 0 ? requested.width : DEFAULT_POPOUT_SIZE[0];
  const wantedHeight = requested?.height !== undefined && requested.height > 0 ? requested.height : DEFAULT_POPOUT_SIZE[1];
  const width = clamp(wantedWidth, 0, screenWidth);
  const height = clamp(wantedHeight, 0, screenHeight);
  return {
    width,
    height,
    left: clamp(requested?.left ?? 0, 0, screenWidth - width),
    top: clamp(requested?.top ?? 0, 0, screenHeight - height),
  };
}

function popoutFeatures(geometry: { left: number; top: number; width: number; height: number }): string {
  return [
    "popup=yes",
    `width=${geometry.width}`,
    `height=${geometry.height}`,
    `left=${geometry.left}`,
    `top=${geometry.top}`,
    "menubar=no",
    "toolbar=no",
    "location=no",
    "status=no",
    "resizable=yes",
    "scrollbars=yes",
  ].join(",");
}

function defaultOpen(url: string, name: string, features: string): PopoutWindow | null {
  if (typeof window === "undefined") return null;
  return window.open(url, name, features);
}

function defaultScreenSize(): { width: number; height: number } {
  if (typeof screen === "undefined") return { width: 1280, height: 800 };
  return {
    width: screen.availWidth || screen.width,
    height: screen.availHeight || screen.height,
  };
}

const POPOUTS_NAMESPACE = "windows";
const POPOUTS_ROW_KEY = "popouts";
const POPOUTS_SCOPE = "ui";

interface PopoutsRowValue {
  byKey: Record<string, PopoutGeometry>;
}

function readPopoutGeometry(value: unknown): PopoutGeometry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const geometry: PopoutGeometry = {};
  for (const field of ["left", "top", "width", "height"] as const) {
    const entry = record[field];
    if (typeof entry === "number" && Number.isFinite(entry)) geometry[field] = entry;
  }
  return Object.keys(geometry).length > 0 ? geometry : undefined;
}

/** Total read of the row: unknown or junk keys are dropped, never thrown on. */
export function readPopouts(value: unknown): PopoutsRowValue {
  const byKey: Record<string, PopoutGeometry> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { byKey };
  const stored = (value as Record<string, unknown>).byKey;
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return { byKey };
  for (const [key, entry] of Object.entries(stored as Record<string, unknown>)) {
    const geometry = readPopoutGeometry(entry);
    if (geometry) byKey[key] = geometry;
  }
  return { byKey };
}

/**
 * The `windows/popouts` row store, created lazily and inserted into the caller's
 * `rows` map under the same `<ns>/<key>@<scope>` address `host-boot.ts` uses, so
 * selectors elsewhere find it. Reads go through `store.getState().value`; there
 * is no second cache.
 */
export function createPopoutGeometryPort(deps: {
  uiId: string;
  client: Pick<UIStateClient, "get">;
  rows: Map<string, RowStore>;
  sync: Pick<HostSync, "subscribe">;
}): PopoutGeometryPort {
  const address = `${POPOUTS_NAMESPACE}/${POPOUTS_ROW_KEY}@${POPOUTS_SCOPE}`;
  let store: RowStore | null = null;

  function ensure(): RowStore {
    if (store === null) {
      store = createRowStore<PopoutsRowValue>({
        uiId: deps.uiId,
        namespace: POPOUTS_NAMESPACE,
        key: POPOUTS_ROW_KEY,
        scope: POPOUTS_SCOPE,
        client: deps.client as UIStateClient,
      });
      deps.rows.set(address, store);
    }
    return store;
  }

  const unsubscribe = deps.sync.subscribe((message) => {
    if (message.type !== "UI_STATE_CHANGED") return;
    if (message.namespace !== POPOUTS_NAMESPACE) return;
    if (message.key !== POPOUTS_ROW_KEY || message.scope !== POPOUTS_SCOPE) return;
    if (store === null) return;
    const target = store;
    void deps.client
      .get(POPOUTS_NAMESPACE, POPOUTS_ROW_KEY, POPOUTS_SCOPE)
      .then((row: Row | undefined) => {
        if (!target.getState().pending) target.applyRemote(row);
      })
      .catch((err) => console.warn("windows: popout geometry re-read failed", err));
  });

  let disposed = false;

  return {
    get(popoutKey) {
      if (store === null) return undefined;
      return readPopouts(store.getState().value).byKey[popoutKey];
    },
    save(popoutKey, geometry) {
      const target = ensure();
      const byKey = readPopouts(target.getState().value).byKey;
      if (deepEqual(byKey[popoutKey], geometry)) return;
      target.patch({ byKey: { ...byKey, [popoutKey]: geometry } });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
    },
  };
}

export function createPopoutRegistry(deps: {
  uiId: string;
  open?: (url: string, name: string, features: string) => PopoutWindow | null;
  href?: string;
  screenSize?: () => { width: number; height: number };
  onCloseRequest?: (key: string) => void;
  /** Persisted geometry per popout key; absent keeps the in-memory default. */
  geometry?: PopoutGeometryPort;
}): PopoutRegistry {
  const uiId = deps.uiId;
  const href = deps.href ?? "";
  const openWindow = deps.open ?? defaultOpen;
  const screenSize = deps.screenSize ?? defaultScreenSize;
  const handles = new Map<string, PopoutWindow>();

  function pruneClosed(): string[] {
    const dropped: string[] = [];
    for (const [key, handle] of handles) {
      if (handle.closed) dropped.push(key);
    }
    for (const key of dropped) handles.delete(key);
    return dropped;
  }

  return {
    open(target, geometry) {
      const key = popoutKey(target);
      const existing = handles.get(key);
      if (existing) {
        // Browsers reuse a window name, so an open handle is the single
        // instance: focus it instead of opening a duplicate.
        if (!existing.closed) {
          existing.focus();
          return "focused";
        }
        handles.delete(key);
      }
      // Closed handles are bookkeeping noise, not live popouts.
      pruneClosed();
      // The only handle that can "match" a capped open is the same key, and
      // that case returned above; anything else is a rejection.
      if (handles.size >= MAX_POPOUTS) return "rejected";
      const url = href + windowPath(uiId, target.kind, { chat: target.chatId, tab: target.tab, turn: target.turn });
      // Explicit geometry wins over the stored rectangle, which wins over the
      // centred default; the resolved rectangle is what the row keeps.
      const resolved = resolveGeometry(
        geometry ?? deps.geometry?.get(key),
        screenSize(),
      );
      const handle = openWindow(url, popoutWindowName(uiId, key), popoutFeatures(resolved));
      if (!handle) return "rejected";
      handles.set(key, handle);
      deps.geometry?.save(key, resolved);
      return "opened";
    },
    focus(key) {
      const handle = handles.get(key);
      if (!handle || handle.closed) return false;
      handle.focus();
      return true;
    },
    requestClose(key) {
      // A dirty popout runs its own guard; the master never calls close().
      deps.onCloseRequest?.(key);
    },
    isOpen(key) {
      const handle = handles.get(key);
      return handle !== undefined && !handle.closed;
    },
    keys() {
      return [...handles.keys()];
    },
    prune() {
      return pruneClosed();
    },
    dispose() {
      handles.clear();
    },
  };
}

export function installUnloadGuard(
  isDirty: () => boolean,
  target: { addEventListener: Function; removeEventListener: Function } = globalThis,
): () => void {
  const handler = (event: { preventDefault(): void }): void => {
    if (isDirty()) event.preventDefault();
  };
  target.addEventListener("beforeunload", handler);
  return () => target.removeEventListener("beforeunload", handler);
}

let realRegistry: PopoutRegistry | null = null;

function resolveRealRegistry(): PopoutRegistry | null {
  if (typeof window === "undefined") return null;
  if (!realRegistry) {
    // The boot flow already resolved the ui id; this re-resolves it so the
    // singleton needs no module-level state and works in either window.
    const segment = window.location.pathname.split("/").find((part) => part.length > 0) ?? "";
    realRegistry = createPopoutRegistry({ uiId: segment });
  }
  return realRegistry;
}

/** Real-window singleton. Tests always build their own via createPopoutRegistry. */
export const popoutRegistry: PopoutRegistry = {
  open(target, geometry) {
    return resolveRealRegistry()?.open(target, geometry) ?? "rejected";
  },
  focus(key) {
    return resolveRealRegistry()?.focus(key) ?? false;
  },
  requestClose(key) {
    resolveRealRegistry()?.requestClose(key);
  },
  isOpen(key) {
    return resolveRealRegistry()?.isOpen(key) ?? false;
  },
  keys() {
    return resolveRealRegistry()?.keys() ?? [];
  },
  prune() {
    return resolveRealRegistry()?.prune() ?? [];
  },
  dispose() {
    realRegistry?.dispose();
    realRegistry = null;
  },
};
