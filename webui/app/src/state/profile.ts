// Single cached profile with serialized sparse writes.
//
// Why: every settings screen used to GET /user, merge locally, and PUT the
// whole object. Two screens saving in the same tick (or two windows saving
// different domains) silently dropped one patch. Writes now go through
// PATCH /user, which merges config keys server-side, and this module keeps
// one cache + one in-tab write queue so reads and writes stay ordered.
import { api } from "../api/client";
import { publishChange, subscribeChange } from "./changes";

export interface UserProfile {
  name: string;
  note: string;
  config: Record<string, unknown>;
}

/** Sparse profile update; `clear` removes config keys before the patch. */
export interface ProfilePatch {
  name?: string;
  note?: string;
  config?: Record<string, unknown>;
  clear?: string[];
}

let current: UserProfile | null = null;
let loadTask: Promise<UserProfile> | null = null;
let writeChain: Promise<unknown> = Promise.resolve();
const listeners = new Set<(profile: UserProfile) => void>();

/** Normalizes the wire shape (config is optional on a fresh profile). */
export function normalizeProfile(raw: {
  name?: string;
  note?: string;
  config?: unknown;
}): UserProfile {
  const config =
    raw.config && typeof raw.config === "object" ? (raw.config as Record<string, unknown>) : {};
  return { name: raw.name ?? "", note: raw.note ?? "", config };
}

/**
 * Shallow-merges a config patch over the existing config. Nested domains are
 * owned whole by their writer, so the merge stays at the top level; `clear`
 * removes keys (the same semantics as the server's PATCH).
 */
export function mergeConfig(
  existing: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
  clear?: string[],
): Record<string, unknown> {
  const merged = { ...(existing ?? {}) };
  for (const key of clear ?? []) delete merged[key];
  return { ...merged, ...patch };
}

/** The cached profile, or null before the first load. */
export function cachedProfile(): UserProfile | null {
  return current;
}

/**
 * Reads one config domain as an object. Callers pass the profile they just
 * loaded so a screen can never silently read a stale cache.
 */
export function configObject(profile: UserProfile, key: string): Record<string, unknown> {
  const value = profile.config[key];
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** Subscribes to cache changes; fires immediately when a profile is known. */
export function subscribeProfile(fn: (profile: UserProfile) => void): () => void {
  listeners.add(fn);
  if (current) fn(current);
  return () => listeners.delete(fn);
}

function emit(): void {
  if (!current) return;
  for (const fn of listeners) fn(current);
}

/**
 * Loads the profile once and caches it. Concurrent calls share one request;
 * a load waits for pending writes so it cannot read pre-write state.
 */
export function loadProfile(force = false): Promise<UserProfile> {
  if (current && !force) return Promise.resolve(current);
  if (!loadTask) {
    // Run through the write queue: the read waits for pending writes, and any
    // write queued during the read runs after it, so a later write cannot be
    // clobbered by a stale GET.
    loadTask = enqueue(async () => {
      const raw = await api.user.get();
      current = normalizeProfile(raw);
      emit();
      return current;
    }).finally(() => {
      loadTask = null;
    });
  }
  return loadTask;
}

/** Applies a sparse patch and updates the cache from the server response. */
export function patchProfile(patch: ProfilePatch): Promise<UserProfile> {
  return enqueue(async () => {
    const saved = await api.user.patch(patch);
    current = normalizeProfile(saved);
    emit();
    publishChange("profile", {
      name: current.name,
      keys: Object.keys(patch.config ?? {}),
    });
    return current;
  });
}

/**
 * Saves one or more config domains. The cache is updated optimistically so
 * the UI is consistent immediately, then reconciled with the server's
 * merged response; on failure the previous config is restored.
 */
export function saveUserConfig(
  patch: Record<string, unknown>,
  clear?: string[],
): Promise<Record<string, unknown>> {
  const body: ProfilePatch = { config: patch };
  if (clear && clear.length) body.clear = clear;
  return enqueue(async () => {
    const previous = current;
    if (previous) {
      current = { ...previous, config: mergeConfig(previous.config, patch, clear) };
      emit();
    }
    try {
      const saved = await api.user.patch(body);
      current = normalizeProfile(saved);
      emit();
      publishChange("profile", { keys: Object.keys(patch), clear: clear ?? [] });
      return current.config;
    } catch (err) {
      if (previous) {
        current = previous;
        emit();
      }
      throw err;
    }
  });
}

// A profile write in another window (settings appends, UI theme, party
// defaults) refreshes this cache so every screen reads one truth.
subscribeChange("profile", () => void loadProfile(true), { remoteOnly: true });

// enqueue serializes profile writes within this tab: the server merges, so
// ordering is the only thing the client must guarantee.
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task);
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
