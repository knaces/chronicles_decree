// Current-code ownership contract shared by the SharedWorker host and unit
// tests: BroadcastChannel takeover handshake, Dexie heartbeat dead-man switch
// and boot/reclaim rules. Pure helpers only (no Dexie/worker imports).

export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HEARTBEAT_TTL_MS = 30_000;
/** How often a window looks at the heartbeat row. */
export const CONNECTION_TICK_MS = 1_000;
/** How long one server check may take before it counts as unanswered. */
export const SERVER_CHECK_TIMEOUT_MS = 10_000;
/**
 * Server contact older than this is an outage. Longer than one check interval
 * plus one check timeout, so a slow server that still answers never counts.
 */
export const SYNC_STALE_AFTER_MS = 18_000;
/** Contact must hold this long before an outage counts as over. */
export const SYNC_RECOVERED_AFTER_MS = 3_000;
/** A heartbeat older than this means the worker died: the window replaces it. */
export const WORKER_LOST_AFTER_MS = 20_000;
export const SYNC_TAKEOVER_CHANNEL = 'nuxtui-sync';

export interface WorkerHeartbeat {
  instanceId: string;
  protocol: number;
  schemaVersion: number;
  buildId: string;
  lastActiveAt: number;
  /** Ownership claim timestamp; refreshes keep it stable so claims order. */
  claimedAt: number;
  /** Last time the server answered this mirror's worker (0 = never). */
  lastSyncAt: number;
}

export interface SyncTakeoverMessage {
  kind: 'takeover';
  instanceId: string;
  protocol: number;
  schemaVersion: number;
  buildId: string;
  startedAt: number;
}

export interface TakeoverChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export type HeartbeatTickAction = 'refresh' | 'reclaim' | 'yield';
export type HeartbeatTickOutcome = HeartbeatTickAction | 'closed' | 'error';

export interface BootOwnershipDecision {
  /** Absent/stale/same-instance previous heartbeat: orphan rows are safe to reclaim. */
  reclaimInflight: boolean;
  /** A different instance held a live heartbeat: this boot supersedes it. */
  tookOver: boolean;
  /** Previous heartbeat was stale from a different instance. */
  orphaned: boolean;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseWorkerHeartbeat(raw: unknown): WorkerHeartbeat | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Partial<Record<keyof WorkerHeartbeat, unknown>>;
  if (typeof source.instanceId !== 'string' || source.instanceId.length === 0) return null;
  if (!isFiniteNumber(source.protocol) || !isFiniteNumber(source.schemaVersion)) return null;
  if (typeof source.buildId !== 'string' || source.buildId.length === 0) return null;
  if (!isFiniteNumber(source.lastActiveAt)) return null;
  const claimedAt = isFiniteNumber(source.claimedAt) ? source.claimedAt : source.lastActiveAt;
  return {
    instanceId: source.instanceId,
    protocol: source.protocol,
    schemaVersion: source.schemaVersion,
    buildId: source.buildId,
    lastActiveAt: source.lastActiveAt,
    claimedAt,
    lastSyncAt: isFiniteNumber(source.lastSyncAt) ? source.lastSyncAt : 0,
  };
}

export function isHeartbeatStale(
  heartbeat: WorkerHeartbeat,
  now: number,
  ttlMs: number = HEARTBEAT_TTL_MS,
): boolean {
  return now - heartbeat.lastActiveAt > ttlMs;
}

/**
 * Boot ownership rule (current-code workers only): absent/stale/same-instance
 * heartbeats allow orphan inflight reclaim; a fresh heartbeat from another
 * instance is superseded by this boot (claim + takeover broadcast) but its
 * inflight rows are not stolen while that owner may still be live.
 */
export function evaluateBootOwnership(
  heartbeat: WorkerHeartbeat | null,
  instanceId: string,
  now: number,
  ttlMs: number = HEARTBEAT_TTL_MS,
): BootOwnershipDecision {
  if (!heartbeat) return { reclaimInflight: true, tookOver: false, orphaned: false };
  if (heartbeat.instanceId === instanceId) {
    return { reclaimInflight: true, tookOver: false, orphaned: false };
  }
  if (isHeartbeatStale(heartbeat, now, ttlMs)) {
    return { reclaimInflight: true, tookOver: true, orphaned: true };
  }
  return { reclaimInflight: false, tookOver: true, orphaned: false };
}

/**
 * Tick rule: own heartbeat refreshes; an absent/stale row is re-claimed; any
 * fresh heartbeat owned by a different instance means another worker claimed
 * ownership -> this worker yields and runs takeover cleanup.
 */
export function evaluateHeartbeatTick(
  heartbeat: WorkerHeartbeat | null,
  instanceId: string,
  now: number,
  ttlMs: number = HEARTBEAT_TTL_MS,
): HeartbeatTickAction {
  if (!heartbeat) return 'reclaim';
  if (heartbeat.instanceId === instanceId) return 'refresh';
  if (isHeartbeatStale(heartbeat, now, ttlMs)) return 'reclaim';
  return 'yield';
}

export function parseTakeoverMessage(raw: unknown): SyncTakeoverMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Partial<Record<keyof SyncTakeoverMessage, unknown>>;
  if (source.kind !== 'takeover') return null;
  if (typeof source.instanceId !== 'string' || source.instanceId.length === 0) return null;
  if (!isFiniteNumber(source.protocol) || !isFiniteNumber(source.schemaVersion)) return null;
  if (typeof source.buildId !== 'string' || source.buildId.length === 0) return null;
  if (!isFiniteNumber(source.startedAt)) return null;
  return {
    kind: 'takeover',
    instanceId: source.instanceId,
    protocol: source.protocol,
    schemaVersion: source.schemaVersion,
    buildId: source.buildId,
    startedAt: source.startedAt,
  };
}

/**
 * Deterministic takeover order without version ranking: a newer claim
 * (`startedAt`, then instance id tie-break) supersedes the previous owner;
 * identical-instance messages are ignored. Same-owner state is steady.
 */
export function shouldYieldToTakeover(
  localInstanceId: string,
  localClaimedAt: number,
  incoming: SyncTakeoverMessage,
): boolean {
  if (incoming.instanceId === localInstanceId) return false;
  if (incoming.startedAt > localClaimedAt) return true;
  if (incoming.startedAt < localClaimedAt) return false;
  return incoming.instanceId > localInstanceId;
}

export function openBroadcastChannel(
  name: string = SYNC_TAKEOVER_CHANNEL,
): TakeoverChannelLike | null {
  const ctor = (globalThis as { BroadcastChannel?: new (name: string) => TakeoverChannelLike })
    .BroadcastChannel;
  if (typeof ctor !== 'function') return null;
  try {
    return new ctor(name);
  } catch {
    return null;
  }
}

export interface ConnectionReading {
  /** The server has been out of contact long enough to tell the user. */
  stale: boolean;
  /** The worker stopped beating; reported once per `WORKER_LOST_AFTER_MS`. */
  workerLost: boolean;
}

/**
 * One window's reading of the shared heartbeat row, taken once per
 * `CONNECTION_TICK_MS`. Ages count from the first look and restart after a gap
 * in ticks (sleep, throttled background tab), so old timestamps found on
 * waking are never mistaken for an outage.
 */
export function createConnectionWatch(): (
  heartbeat: WorkerHeartbeat | null,
  now: number,
) => ConnectionReading {
  let watchingSince = 0;
  let workerSince = 0;
  let lastTick = 0;
  let recoveredAt: number | null = null;
  let stale = false;
  return (heartbeat, now) => {
    if (now < lastTick || now - lastTick > CONNECTION_TICK_MS * 3) {
      watchingSince = now;
      workerSince = now;
    }
    lastTick = now;

    const contactAge = now - (heartbeat?.lastSyncAt ?? 0);
    if (contactAge >= SYNC_STALE_AFTER_MS) {
      recoveredAt = null;
      if (now - watchingSince >= SYNC_STALE_AFTER_MS) stale = true;
    } else if (stale) {
      recoveredAt ??= now;
      if (now - recoveredAt >= SYNC_RECOVERED_AFTER_MS) stale = false;
    }

    const beatAge = now - (heartbeat?.lastActiveAt ?? 0);
    const workerLost = Math.min(beatAge, now - workerSince) >= WORKER_LOST_AFTER_MS;
    if (workerLost) workerSince = now;
    return { stale, workerLost };
  };
}
