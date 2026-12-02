// Connection capabilities + the shared connections reactor.
//
// The API `?type=` filter is an exact type match, so capability checks
// (multimodal counts as chat and, when flagged, image) live here for every
// picker/guide to share.
//
// One reactor owns the connection list. Screens subscribe instead of
// polling: it starts a single 30 s poller (visible tabs only) plus focus,
// visibilitychange, and a `connections` data change, and stops when the
// last subscriber detaches. Writers call `invalidate()` and broadcast; the
// next load refetches.
import { api } from "../api/client";
import type { CacheGroup, CacheVariant, Connection } from "../api/types";
import { subscribeChange } from "./changes";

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

/** The fields any connection picker needs (a full row or a chat summary). */
export interface ConnectionLike {
  id: number;
  name: string;
  type?: string;
  provider?: string;
  config?: { model?: string };
}

export interface ConnectionOption {
  key: string;
  label: string;
  meta?: string;
  keywords?: string[];
}

export type ConnectionMetaPart = "type" | "provider" | "model";

export interface ConnectionOptionSpec {
  /** Sentinels rendered before the connections (none/inherit). */
  head?: readonly ConnectionOption[];
  /** Secondary-line parts, in order (default type · provider · model). */
  meta?: readonly ConnectionMetaPart[];
  /** Add the model id to the search keywords (default true). */
  modelKeywords?: boolean;
}

/**
 * One builder for every connection picker. Callers filter with
 * `connectionsFor` (capability) and choose the meta line; sentinels ride in
 * `head` so callers never re-implement the id/name mapping.
 */
export function connectionOptions(
  list: readonly ConnectionLike[],
  spec: ConnectionOptionSpec = {},
): ConnectionOption[] {
  const parts = spec.meta ?? ["type", "provider", "model"];
  const options: ConnectionOption[] = [...(spec.head ?? [])];
  for (const connection of list) {
    const option: ConnectionOption = { key: String(connection.id), label: connection.name };
    const meta = parts
      .map((part) =>
        part === "type"
          ? connection.type
          : part === "provider"
            ? connection.provider
            : connection.config?.model,
      )
      .filter(Boolean)
      .join(" · ");
    if (meta) option.meta = meta;
    if (spec.modelKeywords !== false && connection.config?.model) {
      option.keywords = [connection.config.model];
    }
    options.push(option);
  }
  return options;
}

/**
 * Existing profile owners for connection defaults. Chat has no profile
 * default: a chat row stores its own `connection_id`, while party text and
 * image/image-text resolve the profile value. `party` mirrors the two role
 * keys so the quick set cannot leave response and generation out of sync.
 */
export type ProfileDefaultNeed = "party" | "image" | "image_text";

export interface ProfileConnectionDefaults {
  party: number;
  image: number;
  image_text: number;
}

const PROFILE_DEFAULT_KEYS: Record<
  ProfileDefaultNeed,
  { domain: "connections" | "image"; keys: readonly string[] }
> = {
  party: {
    domain: "connections",
    keys: ["party_response_connection", "party_generation_connection"],
  },
  image: { domain: "image", keys: ["image_connection"] },
  image_text: { domain: "image", keys: ["image_text_connection"] },
};

function positiveId(value: unknown): number {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? Math.trunc(id) : 0;
}

/** Reads the sparse profile defaults; an absent key stays 0 (unset). */
export function profileConnectionDefaults(
  config: Record<string, unknown> | undefined,
): ProfileConnectionDefaults {
  const connections =
    config?.connections && typeof config.connections === "object"
      ? (config.connections as Record<string, unknown>)
      : {};
  const image =
    config?.image && typeof config.image === "object"
      ? (config.image as Record<string, unknown>)
      : {};
  return {
    party:
      positiveId(connections["party_generation_connection"]) ||
      positiveId(connections["party_response_connection"]),
    image: positiveId(image["image_connection"]),
    image_text: positiveId(image["image_text_connection"]),
  };
}

/**
 * Sparse write for one profile default. A positive id writes only that type's
 * owner keys; 0 clears only those keys so the inherited value applies. Other
 * types never appear in the patch or the clear list, preserving their absence.
 */
export function profileDefaultPatch(
  need: ProfileDefaultNeed,
  id: number,
): { config: Record<string, unknown>; clear: string[] } {
  const spec = PROFILE_DEFAULT_KEYS[need];
  const value = positiveId(id);
  if (!value) {
    return {
      config: {},
      clear: spec.keys.map((key) => `${spec.domain}.${key}`),
    };
  }
  return {
    config: {
      [spec.domain]: Object.fromEntries(spec.keys.map((key) => [key, value])),
    },
    clear: [],
  };
}

/** A connection's cache group and variant, for the read-only cache view. */
export interface CacheMembership {
  group: CacheGroup;
  variant: CacheVariant;
}

/** Locates a connection in the server's derived cache groups. */
export function cacheMembership(
  groups: readonly CacheGroup[],
  connectionId: number | null,
): CacheMembership | undefined {
  if (connectionId === null) return undefined;
  for (const group of groups) {
    for (const variant of group.variants) {
      if (variant.connections.some((connection) => connection.id === connectionId)) {
        return { group, variant };
      }
    }
  }
  return undefined;
}

let cacheGroupsCache: CacheGroup[] | null = null;
let cacheGroupsInFlight: Promise<CacheGroup[]> | null = null;
let cacheGroupsGeneration = 0;

/** Drops the cache-groups snapshot; the next load refetches. */
export function invalidateCacheGroups(): void {
  cacheGroupsCache = null;
  cacheGroupsGeneration++;
}

/**
 * Loads the read-only cache groups. The snapshot is shared between callers and
 * invalidated whenever the connection list is refreshed by a writer.
 */
export function loadCacheGroups(force = false): Promise<CacheGroup[]> {
  if (!force && cacheGroupsCache) return Promise.resolve(cacheGroupsCache);
  if (cacheGroupsInFlight) return cacheGroupsInFlight;
  const generation = cacheGroupsGeneration;
  cacheGroupsInFlight = api.connections
    .cacheGroups()
    .then((res) => {
      if (generation === cacheGroupsGeneration) cacheGroupsCache = res.groups;
      return res.groups;
    })
    .finally(() => {
      cacheGroupsInFlight = null;
    });
  return cacheGroupsInFlight;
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
    if (force) invalidateCacheGroups();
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
    invalidateCacheGroups();
  }

  /**
   * Forces a refetch. A request already in flight was started before the
   * writer's change, so it is awaited and then superseded rather than shared
   * (sharing it would keep the pre-write list marked loaded).
   */
  async reload(): Promise<Connection[]> {
    this.invalidate();
    if (this.inFlight) {
      try {
        await this.inFlight;
      } catch {
        // The stale request failed; the fresh one below reports its own error.
      }
      this.invalidate();
    }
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
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    this.detach.push(
      subscribeChange("connections", () => void this.load(true), { remoteOnly: true }),
    );
    this.detach.push(() => window.removeEventListener("focus", refresh));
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
 * async failures (party turns, regex image commands) can guide instead of only toast.
 * Dedicated event name: other windows do not need to react.
 */
export function notifyConnectionNeeded(code: string | undefined, need: ConnectionNeed = "chat"): void {
  if (code !== "not_configured" || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("chronicles:connection-needed", { detail: { need, reason: "missing" } }));
}
