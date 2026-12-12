// Popout browser windows (ui-host.md section 9). The master window owns the
// Map<key, handle>; it never reads or writes the child document. The handle is
// the source of truth for liveness, so the features string must never carry
// `noopener` (H-13) -- without the handle there is no focus or closed check.
import { windowPath } from "./url";

export interface PopoutTarget {
  kind: string;
  chatId?: string | number;
  tab?: string;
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
 * `kind`, `kind:chatId`, `kind:chatId:tab`. A tab is only appended with a chat
 * id: `kind:tab` would be indistinguishable from `kind:chatId`, and the popout
 * host route carries a chat whenever a tab is set.
 */
export function popoutKey(target: PopoutTarget): string {
  const parts = [target.kind];
  if (target.chatId !== undefined) {
    parts.push(String(target.chatId));
    if (target.tab !== undefined) parts.push(target.tab);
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

export function createPopoutRegistry(deps: {
  uiId: string;
  open?: (url: string, name: string, features: string) => PopoutWindow | null;
  href?: string;
  screenSize?: () => { width: number; height: number };
  onCloseRequest?: (key: string) => void;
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
      const url = href + windowPath(uiId, target.kind, { chat: target.chatId, tab: target.tab });
      const handle = openWindow(url, popoutWindowName(uiId, key), popoutFeatures(resolveGeometry(geometry, screenSize())));
      if (!handle) return "rejected";
      handles.set(key, handle);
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
