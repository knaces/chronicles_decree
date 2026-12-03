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
 * Existing profile owners for connection defaults. Normal chat is the new-chat
 * preselection (also the main universe reply); party and universe reaction use
 * the chat capability; image/image-text use their own. Party mirrors its two
 * role keys so a write cannot leave response and generation out of sync;
 * universe reaction is an optional override where 0 means unset.
 */
export type ProfileDefaultNeed = "chat" | "party" | "universe" | "image" | "image_text";

export interface ProfileConnectionDefaults {
  chat: number;
  party: number;
  universe: number;
  image: number;
  image_text: number;
}

export const PROFILE_DEFAULT_LABELS: Record<ProfileDefaultNeed, string> = {
  chat: "normal chat",
  party: "party text",
  universe: "universe reaction",
  image: "image",
  image_text: "image text",
};

/** Human label for status text and the quick-set popover. */
export function profileDefaultLabel(need: ProfileDefaultNeed): string {
  return PROFILE_DEFAULT_LABELS[need];
}

/** The capability a profile role needs; normal/party/universe use chat. */
export function connectionNeedForRole(need: ProfileDefaultNeed): ConnectionNeed {
  switch (need) {
    case "image":
      return "image";
    case "image_text":
      return "image_text";
    default:
      return "chat";
  }
}

/** Roles this connection can serve, in display order. */
export function connectionDefaultRoles(connection: Connection): ProfileDefaultNeed[] {
  const roles: ProfileDefaultNeed[] = [];
  if (isChatCapable(connection)) roles.push("chat", "party", "universe");
  if (isImageCapable(connection)) roles.push("image");
  if (isImageTextCapable(connection)) roles.push("image_text");
  return roles;
}

/** Subset of roles where this connection is the stored profile default. */
export function assignedDefaultRoles(
  connection: Connection,
  defaults: ProfileConnectionDefaults,
): ProfileDefaultNeed[] {
  return connectionDefaultRoles(connection).filter(
    (need) => defaults[need] === connection.id,
  );
}

const PROFILE_DEFAULT_PATHS: Record<ProfileDefaultNeed, readonly string[]> = {
  chat: ["connections.chat_connection"],
  party: ["connections.party_response_connection", "connections.party_generation_connection"],
  universe: ["universe_generation.party.connection_id"],
  image: ["image.image_connection"],
  image_text: ["image.image_text_connection"],
};

function recordAt(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function positiveId(value: unknown): number {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? Math.trunc(id) : 0;
}

/** Reads the sparse profile defaults; an absent key stays 0 (unset). */
export function profileConnectionDefaults(
  config: Record<string, unknown> | undefined,
): ProfileConnectionDefaults {
  const connections = recordAt(config?.connections);
  const image = recordAt(config?.image);
  const universe = recordAt(recordAt(config?.universe_generation)["party"]);
  return {
    chat: positiveId(connections["chat_connection"]),
    party:
      positiveId(connections["party_generation_connection"]) ||
      positiveId(connections["party_response_connection"]),
    universe: positiveId(universe["connection_id"]),
    image: positiveId(image["image_connection"]),
    image_text: positiveId(image["image_text_connection"]),
  };
}

interface DefaultPatch {
  config: Record<string, unknown>;
  clear: string[];
}

function setPath(root: Record<string, unknown>, path: string, value: number): void {
  const parts = path.split(".");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (next && typeof next === "object" && !Array.isArray(next)) {
      current = next as Record<string, unknown>;
    } else {
      const created: Record<string, unknown> = {};
      current[part] = created;
      current = created;
    }
  }
  current[parts[parts.length - 1]] = value;
}

function addDefaultPatch(patch: DefaultPatch, need: ProfileDefaultNeed, id: number): void {
  const value = positiveId(id);
  for (const path of PROFILE_DEFAULT_PATHS[need]) {
    if (value > 0) setPath(patch.config, path, value);
    else patch.clear.push(path);
  }
}

/**
 * Sparse write for one profile default. A positive id writes only that type's
 * owner keys; 0 clears only those keys so the inherited value applies. Other
 * types never appear in the patch or the clear list, preserving their absence.
 */
export function profileDefaultPatch(need: ProfileDefaultNeed, id: number): DefaultPatch {
  const patch: DefaultPatch = { config: {}, clear: [] };
  addDefaultPatch(patch, need, id);
  return patch;
}

/**
 * Sparse write for several profile defaults. With `initial`, unchanged roles
 * are omitted so a settings save cannot overwrite another window's edits.
 */
export function profileDefaultsPatch(
  defaults: ProfileConnectionDefaults,
  initial?: ProfileConnectionDefaults,
): DefaultPatch {
  const patch: DefaultPatch = { config: {}, clear: [] };
  for (const need of Object.keys(PROFILE_DEFAULT_PATHS) as ProfileDefaultNeed[]) {
    if (initial && initial[need] === defaults[need]) continue;
    addDefaultPatch(patch, need, defaults[need]);
  }
  return patch;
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
