// One client-side data-change bus (D-095).
//
// Managers and screens publish the domain they just wrote; every open surface
// (same window or a pop-out child window) can subscribe and refresh. The
// transport is the existing BroadcastChannel in `state/sync.ts`, so pop-outs
// participate automatically. Local publishes notify subscribers synchronously
// and remote ones arrive from the channel.
//
// Writers update their own state before publishing, so subscribers that own
// the write should subscribe with `{ remoteOnly: true }` to avoid clobbering
// in-progress edits (an echo of their own change).
import { logLine } from "./log";
import { sync } from "./sync";

export type DataDomain =
  | "promptbook"
  | "characters"
  | "universes"
  | "lorebook"
  | "state"
  | "chat-settings"
  | "connections"
  | "quick-replies"
  | "profile";

export interface DataChange {
  domain: DataDomain;
  /** Optional target: chat id, book scope/target, entry/character name, ... */
  detail?: Record<string, unknown>;
  /** Window that wrote it; used to filter local echoes. */
  source?: string;
}

export interface ChangeSubscriptionOptions {
  /** Skip changes published by this window (the writer already updated). */
  remoteOnly?: boolean;
}

type Handler = (change: DataChange) => void;

const localSource = makeSourceId();
const handlers = new Map<DataDomain, Set<Handler>>();
const versions = new Map<DataDomain, number>();

function makeSourceId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  return `win-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** This window's change source id (useful for diagnostics). */
export function localChangeSource(): string {
  return localSource;
}

/** True when a change was published by this window. */
export function isLocalChange(change: DataChange): boolean {
  return change.source === localSource;
}

function emit(change: DataChange): void {
  versions.set(change.domain, (versions.get(change.domain) ?? 0) + 1);
  const listeners = handlers.get(change.domain);
  if (!listeners) return;
  for (const handler of [...listeners]) {
    try {
      handler(change);
    } catch (err) {
      logLine("warn", "data", `subscriber ${change.domain} failed: ${String(err)}`);
    }
  }
}

/**
 * Publishes one data change locally and to every other window. `source`
 * overrides the origin (relays/tests); normal writers omit it.
 */
export function publishChange(
  domain: DataDomain,
  detail?: Record<string, unknown>,
  source: string = localSource,
): DataChange {
  const change: DataChange = { domain, detail, source };
  logLine("debug", "data", `changed ${domain}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
  emit(change);
  sync.post({ type: "DATA_CHANGED", payload: change });
  return change;
}

/**
 * Subscribes to one or more domains. Returns an unsubscribe function; use it
 * in `disconnectedCallback` so pop-out windows clean up with the element.
 */
export function subscribeChange(
  domains: DataDomain | DataDomain[],
  handler: Handler,
  options: ChangeSubscriptionOptions = {},
): () => void {
  const list = Array.isArray(domains) ? domains : [domains];
  const wrapped: Handler = (change) => {
    if (options.remoteOnly && isLocalChange(change)) return;
    handler(change);
  };
  for (const domain of list) {
    let set = handlers.get(domain);
    if (!set) {
      set = new Set();
      handlers.set(domain, set);
    }
    set.add(wrapped);
  }
  return () => {
    for (const domain of list) {
      const set = handlers.get(domain);
      set?.delete(wrapped);
      if (set && set.size === 0) handlers.delete(domain);
    }
  };
}

/** Monotonic per-domain counter; lets a late subscriber detect missed writes. */
export function changeVersion(domain: DataDomain): number {
  return versions.get(domain) ?? 0;
}

// Remote changes arrive on the shared channel. This is the only listener the
// bus owns; it re-emits into the local subscriber map (never re-broadcasts).
sync.on((message) => {
  if (message.type !== "DATA_CHANGED") return;
  const change = message.payload as DataChange | undefined;
  if (!change || !change.domain) return;
  emit(change);
});
