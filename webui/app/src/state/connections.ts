// Connection capabilities + the shared connections reactor.
//
// The API `?type=` filter is an exact type match, so capability checks
// (multimodal counts as chat and, when flagged, image) live here for every
// picker/guide to share.
//
// One reactor owns the connection list. Screens subscribe instead of
// polling: it starts a single 30 s poller (visible tabs only) plus focus,
// visibilitychange, and `CONNECTIONS_CHANGED` refresh, and stops when the
// last subscriber detaches. Writers call `invalidate()` and broadcast; the
// next load refetches.
import { api } from "../api/client";
import type { Connection } from "../api/types";
import { sync } from "./sync";
import type { SyncMessage } from "./sync";

export type ConnectionNeed = "chat" | "image" | "image_text";

export function isChatCapable(connection: Connection): boolean {
  return connection.type === "chat" || connection.type === "multimodal";
}

export function isImageCapable(connection: Connection): boolean {
  if (connection.type === "image") return true;
  return connection.type === "multimodal" && connection.config?.multimodal?.image === true;
}

/** Connections the two-step image prompt generator can call. */
export function isImageTextCapable(connection: Connection): boolean {
  return (
    connection.type === "image_textgen" ||
    connection.type === "chat" ||
    connection.type === "multimodal"
  );
}

/** Filters a connection list down to the ones that can serve one need. */
export function connectionsFor(connections: Connection[], need: ConnectionNeed): Connection[] {
  switch (need) {
    case "image":
      return connections.filter(isImageCapable);
    case "image_text":
      return connections.filter(isImageTextCapable);
    default:
      return connections.filter(isChatCapable);
  }
}

const POLL_MS = 30_000;

type Listener = (connections: Connection[]) => void;

class ConnectionReactor {
  private list: Connection[] = [];
  private listeners = new Set<Listener>();
  private inFlight: Promise<Connection[]> | null = null;
  private loaded = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private detach: Array<() => void> = [];

  /** Current snapshot (empty until the first load resolves). */
  snapshot(): Connection[] {
    return this.list;
  }

  /** Loads through the shared cache; concurrent callers share one request. */
  load(force = false): Promise<Connection[]> {
    if (this.inFlight) return this.inFlight;
    if (this.loaded && !force) return Promise.resolve(this.list);
    this.inFlight = api.connections
      .list()
      .then((res) => {
        this.list = res.connections;
        this.loaded = true;
        this.emit();
        return this.list;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /** Drops the cache so the next load refetches (writer path). */
  invalidate(): void {
    this.loaded = false;
  }

  /** Forces a refetch, sharing any request already in flight. */
  reload(): Promise<Connection[]> {
    this.invalidate();
    return this.load(true);
  }

  /**
   * Subscribes to list updates. The first subscriber starts the single
   * poller/event listeners; the last one stops them. The callback fires
   * immediately with cached data (or once the initial load resolves).
   */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    if (this.listeners.size === 1) this.start();
    if (this.loaded) {
      fn(this.list);
    } else {
      void this.load().catch(() => undefined);
    }
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0) this.stop();
    };
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this.list);
  }

  private start(): void {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (this.timer !== null) return;
    const refresh = (): void => {
      if (!document.hidden) void this.load(true);
    };
    const onVisibility = (): void => {
      if (!document.hidden) void this.load(true);
    };
    const onChanged = (): void => void this.load(true);
    const onSync = (msg: SyncMessage): void => {
      if (msg.type === "CONNECTIONS_CHANGED") void this.load(true);
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("chronicles:connections-changed", onChanged);
    document.addEventListener("visibilitychange", onVisibility);
    this.detach.push(sync.on(onSync));
    this.detach.push(() => window.removeEventListener("focus", refresh));
    this.detach.push(() => window.removeEventListener("chronicles:connections-changed", onChanged));
    this.detach.push(() => document.removeEventListener("visibilitychange", onVisibility));
    this.timer = setInterval(refresh, POLL_MS);
  }

  private stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const off of this.detach) off();
    this.detach = [];
  }
}

export const connections = new ConnectionReactor();

/** Loads the cache and returns the connections that serve one need. */
export async function loadConnectionsFor(need: ConnectionNeed): Promise<Connection[]> {
  return connectionsFor(await connections.load(), need);
}

/** True when at least one connection can serve the need (best effort). */
export async function hasConnectionsFor(need: ConnectionNeed): Promise<boolean> {
  try {
    return (await loadConnectionsFor(need)).length > 0;
  } catch {
    return false;
  }
}

/**
 * Tells the shell a server-originated failure needs a connection (D-037).
 * The shell turns the window event into the connection-guide overlay, so
 * async failures (party turns, auto image) can guide instead of only toast.
 * Dedicated event name: other windows do not need to react.
 */
export function notifyConnectionNeeded(code: string | undefined, need: ConnectionNeed = "chat"): void {
  if (code !== "not_configured" || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("chronicles:connection-needed", { detail: { need, reason: "missing" } }));
}
