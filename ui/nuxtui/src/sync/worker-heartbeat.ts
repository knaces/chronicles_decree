// The heartbeat row: written by the one sync worker, read by every window.
// Pure helpers only (no Dexie/worker imports).

export const HEARTBEAT_INTERVAL_MS = 5_000;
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
/** How often a visible window renews the `last_viewed` row. */
export const VIEWED_REFRESH_MS = 30_000;

export interface WorkerHeartbeat {
  /** The worker was alive (ms). */
  lastActiveAt: number;
  /** Last time the server answered this mirror's worker (0 = never). */
  lastSyncAt: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseWorkerHeartbeat(raw: unknown): WorkerHeartbeat | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Partial<Record<keyof WorkerHeartbeat, unknown>>;
  if (!isFiniteNumber(source.lastActiveAt)) return null;
  return {
    lastActiveAt: source.lastActiveAt,
    lastSyncAt: isFiniteNumber(source.lastSyncAt) ? source.lastSyncAt : 0,
  };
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
