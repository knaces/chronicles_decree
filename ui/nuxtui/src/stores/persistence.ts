import { jsonEqual } from './helpers';
import { unrefTimer } from '@/shared/timers';

// Shared echo/persistence guard for optimistic local writes that are echoed
// back later (chat composer drafts over Dexie liveQuery; chatWorkspace panel
// layout over UI-state rows). Owns per-key in-flight write counts, the latest
// local edit (value + timestamp) for stale-local-write protection, the known
// persisted signature for external-change adoption, deferred writes, and
// coalesced per-key timers. Non-Vue timers are cleared on reset/dispose.

export interface EchoGuardOptions {
  /** Value equality for echo matching; default structural jsonEqual. */
  equal?: (a: unknown, b: unknown) => boolean;
  /** Clock for stale local-edit ordering; default Date.now. */
  now?: () => number;
}

export interface EchoGuard {
  /** Record the latest local value edit (starts echo/stale protection). */
  setLocal(key: string, value: unknown): void;
  hasLocal(key: string): boolean;
  localValue(key: string): unknown;
  /** True when `incoming` equals the key's latest local value. */
  isEcho(key: string, incoming: unknown): boolean;
  /** True when an incoming persisted timestamp is older than or equal to the local edit. */
  isStale(key: string, incomingAt: number): boolean;
  beginWrite(key: string): void;
  endWrite(key: string): void;
  /** Count a write promise as in flight for its whole lifetime. */
  trackWrite<T>(key: string, write: Promise<T>): Promise<T>;
  writesInFlight(key: string): number;
  hasInFlight(key: string): boolean;
  knownSaved(key: string): string | undefined;
  hasKnownSaved(key: string): boolean;
  setKnownSaved(key: string, signature: string): void;
  /** Mark a local write deferred until an external precondition resolves. */
  defer(key: string): void;
  clearDeferred(key: string): void;
  isDeferred(key: string): boolean;
  /** Coalesced per-key timer: replaces any pending timer for `key`. */
  schedule(key: string, delay: number, task: () => void): void;
  cancelScheduled(key: string): void;
  scheduledKeys(): string[];
  /** Clear one key or the whole guard (timers, in-flight, local, saved, deferred). */
  reset(key?: string): void;
  /** Clear all timers/state and ignore late schedules/settlements. */
  dispose(): void;
}

interface GuardEntry {
  inFlight: number;
  hasLocal: boolean;
  local: unknown;
  localAt: number;
  knownSaved: string | undefined;
  hasKnownSaved: boolean;
  deferred: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export function createEchoGuard(options: EchoGuardOptions = {}): EchoGuard {
  const equal = options.equal ?? jsonEqual;
  const now = options.now ?? Date.now;
  const entries = new Map<string, GuardEntry>();
  let disposed = false;

  function ensure(key: string): GuardEntry | null {
    if (disposed) return null;
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        inFlight: 0,
        hasLocal: false,
        local: undefined,
        localAt: 0,
        knownSaved: undefined,
        hasKnownSaved: false,
        deferred: false,
        timer: null,
      };
      entries.set(key, entry);
    }
    return entry;
  }

  function clearTimer(entry: GuardEntry): void {
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  function setLocal(key: string, value: unknown): void {
    const entry = ensure(key);
    if (!entry) return;
    entry.hasLocal = true;
    entry.local = value;
    entry.localAt = now();
  }

  function hasLocal(key: string): boolean {
    return entries.get(key)?.hasLocal === true;
  }

  function localValue(key: string): unknown {
    return entries.get(key)?.local;
  }

  function isEcho(key: string, incoming: unknown): boolean {
    const entry = entries.get(key);
    if (!entry || !entry.hasLocal) return false;
    return equal(entry.local, incoming);
  }

  function isStale(key: string, incomingAt: number): boolean {
    const entry = entries.get(key);
    if (!entry || !entry.hasLocal) return false;
    return incomingAt <= entry.localAt;
  }

  function beginWrite(key: string): void {
    const entry = ensure(key);
    if (entry) entry.inFlight += 1;
  }

  function endWrite(key: string): void {
    const entry = entries.get(key);
    if (!entry) return;
    entry.inFlight = Math.max(0, entry.inFlight - 1);
  }

  async function trackWrite<T>(key: string, write: Promise<T>): Promise<T> {
    beginWrite(key);
    try {
      return await write;
    } finally {
      endWrite(key);
    }
  }

  function writesInFlight(key: string): number {
    return entries.get(key)?.inFlight ?? 0;
  }

  function hasInFlight(key: string): boolean {
    return writesInFlight(key) > 0;
  }

  function knownSaved(key: string): string | undefined {
    const entry = entries.get(key);
    return entry?.hasKnownSaved === true ? entry.knownSaved : undefined;
  }

  function hasKnownSaved(key: string): boolean {
    return entries.get(key)?.hasKnownSaved === true;
  }

  function setKnownSaved(key: string, signature: string): void {
    const entry = ensure(key);
    if (!entry) return;
    entry.knownSaved = signature;
    entry.hasKnownSaved = true;
  }

  function defer(key: string): void {
    const entry = ensure(key);
    if (entry) entry.deferred = true;
  }

  function clearDeferred(key: string): void {
    const entry = entries.get(key);
    if (entry) entry.deferred = false;
  }

  function isDeferred(key: string): boolean {
    return entries.get(key)?.deferred === true;
  }

  function schedule(key: string, delay: number, task: () => void): void {
    const entry = ensure(key);
    if (!entry) return;
    clearTimer(entry);
    const timer = setTimeout(() => {
      const current = entries.get(key);
      if (current?.timer === timer) current.timer = null;
      if (disposed) return;
      task();
    }, delay);
    unrefTimer(timer);
    entry.timer = timer;
  }

  function cancelScheduled(key: string): void {
    const entry = entries.get(key);
    if (entry) clearTimer(entry);
  }

  function scheduledKeys(): string[] {
    const keys: string[] = [];
    for (const [key, entry] of entries) {
      if (entry.timer !== null) keys.push(key);
    }
    return keys;
  }

  function reset(key?: string): void {
    if (key !== undefined) {
      const entry = entries.get(key);
      if (entry) {
        clearTimer(entry);
        entries.delete(key);
      }
      return;
    }
    for (const entry of entries.values()) clearTimer(entry);
    entries.clear();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    reset();
  }

  return {
    setLocal,
    hasLocal,
    localValue,
    isEcho,
    isStale,
    beginWrite,
    endWrite,
    trackWrite,
    writesInFlight,
    hasInFlight,
    knownSaved,
    hasKnownSaved,
    setKnownSaved,
    defer,
    clearDeferred,
    isDeferred,
    schedule,
    cancelScheduled,
    scheduledKeys,
    reset,
    dispose,
  };
}
