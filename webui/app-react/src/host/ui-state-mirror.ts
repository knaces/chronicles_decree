// Per-row localStorage mirror (ui-state-store.md 13.4). One key per row,
// stamped with the profile name so custom CSS or geometry never leaks between
// accounts. A mirror is an offline convenience, never a sync mechanism: no
// storage-event listener lives here.
//
// Corrupt envelopes are deleted, not repaired. A write failure (quota, denied)
// removes the key, logs once per key, and degrades that row to memory-only.

export interface RowPersisted {
  value: unknown;
  revision: number;
  schemaVersion: number;
  pending: boolean;
}

export interface RowMirrorEnvelope {
  profileName: string;
  revision: number;
  pending: boolean;
  schemaVersion: number;
  savedAt: number;
  value: unknown;
}

export type MirrorStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const MIRROR_PREFIX = "chronicles.ui-state.";

/** `chronicles.ui-state.<uiId>.<namespace>.<key>.<scope>`. */
export function mirrorKey(uiId: string, namespace: string, key: string, scope: string): string {
  return MIRROR_PREFIX + [uiId, namespace, key, scope].join(".");
}

// Log at most once per row key so a full storage does not spam every keystroke.
const loggedKeys = new Set<string>();

function warnOnce(key: string, err: unknown): void {
  if (loggedKeys.has(key)) return;
  loggedKeys.add(key);
  console.warn(`ui-state: mirror unavailable for ${key}`, err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface RowMirror {
  read(): RowPersisted | null;
  write(snapshot: RowPersisted): void;
  remove(): void;
}

export function createRowMirror(opts: {
  uiId: string;
  namespace: string;
  key: string;
  scope: string;
  storage?: MirrorStorage | null;
  profileName?: string;
  now?: () => number;
}): RowMirror {
  const key = mirrorKey(opts.uiId, opts.namespace, opts.key, opts.scope);
  const storage = opts.storage === undefined ? defaultMirrorStorage() : opts.storage;
  const profileName = opts.profileName ?? "";
  const now = opts.now ?? Date.now;
  let disabled = false;

  function remove(): void {
    if (!storage) return;
    try {
      storage.removeItem(key);
    } catch (err) {
      warnOnce(key, err);
    }
  }

  function read(): RowPersisted | null {
    if (!storage || disabled) return null;
    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch (err) {
      warnOnce(key, err);
      disabled = true;
      return null;
    }
    if (raw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      remove();
      return null;
    }
    if (!isRecord(parsed) || !("value" in parsed)) {
      remove();
      return null;
    }
    const storedProfile = typeof parsed.profileName === "string" ? parsed.profileName : "";
    // Only a stamped key can leak across accounts; an unstamped key is local.
    if (storedProfile !== "" && profileName !== "" && storedProfile !== profileName) {
      remove();
      return null;
    }
    return {
      value: parsed.value,
      revision: typeof parsed.revision === "number" ? parsed.revision : 0,
      schemaVersion: typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 1,
      pending: Boolean(parsed.pending),
    };
  }

  function write(snapshot: RowPersisted): void {
    if (!storage || disabled) return;
    const envelope: RowMirrorEnvelope = {
      profileName,
      revision: snapshot.revision,
      pending: snapshot.pending,
      schemaVersion: snapshot.schemaVersion,
      savedAt: now(),
      value: snapshot.value,
    };
    try {
      storage.setItem(key, JSON.stringify(envelope));
    } catch (err) {
      warnOnce(key, err);
      disabled = true;
      remove();
    }
  }

  return { read, write, remove };
}

/**
 * Drop every mirror key stamped with a different profile. Returns how many
 * keys were removed. A null storage (or unknown profile) is a no-op.
 */
export function clearMirrorIfProfileChanged(storage: MirrorStorage | null, profileName: string): number {
  if (!storage || profileName === "") return 0;
  const iterable = storage as Partial<Pick<Storage, "key" | "length">>;
  if (typeof iterable.key !== "function" || typeof iterable.length !== "number") return 0;

  const keys: string[] = [];
  for (let index = 0; index < iterable.length; index += 1) {
    let key: string | null = null;
    try {
      key = iterable.key(index);
    } catch {
      continue;
    }
    if (key !== null && key.startsWith(MIRROR_PREFIX)) keys.push(key);
  }

  let removed = 0;
  for (const key of keys) {
    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      continue;
    }
    if (raw === null) continue;
    let storedProfile = "";
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && typeof parsed.profileName === "string") storedProfile = parsed.profileName;
    } catch {
      continue;
    }
    if (storedProfile !== "" && storedProfile !== profileName) {
      try {
        storage.removeItem(key);
        removed += 1;
      } catch {
        // A key that cannot be removed is left for the next boot.
      }
    }
  }
  return removed;
}

/** localStorage when the environment allows access, otherwise null. */
export function defaultMirrorStorage(): MirrorStorage | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}
