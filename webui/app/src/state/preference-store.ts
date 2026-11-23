// One cached profile preference with a localStorage mirror.
//
// UI theme, workspace layout, history pull sizes, and debug switches all had
// the same current/listeners/mirror/load/save shape. This factory owns it once
// so the four modules only declare their type, normalizer, and side effects.
import { configObject, loadProfile, saveUserConfig } from "./profile";

export interface PreferenceStore<T> {
  /** Last known value (mirror/defaults until the profile loads). */
  get(): T;
  subscribe(fn: (value: T) => void): () => void;
  /** Reads the profile domain; `force` bypasses the cached profile. */
  load(force?: boolean): Promise<T>;
  /** Applies and mirrors a value without writing the profile. */
  set(next: T): void;
  /** Merges a patch, applies it, then writes the profile domain. */
  save(patch: Partial<T>): Promise<void>;
  /** Restores defaults and clears the profile domain. */
  reset(): Promise<void>;
}

export interface PreferenceStoreOptions<T> {
  /** localStorage key for the offline mirror. */
  key: string;
  /** `user.config` domain name. */
  domain: string;
  defaults: T;
  normalize: (raw: unknown) => T;
  /** Wire shape written to the profile (defaults to the value itself). */
  encode?: (value: T) => unknown;
  /** Side effect after load/set/save (for example applying CSS variables). */
  apply?: (value: T) => void;
  /** Side effect after a successful profile write (for example a broadcast). */
  afterSave?: (value: T) => void;
  /** Read/write the localStorage mirror (default true). */
  mirror?: boolean;
  /**
   * Apply the normalized domain even when it is empty (default false). When
   * false an absent domain keeps the mirror, which avoids a flash of default
   * rail widths before the profile has a layout key.
   */
  applyWhenEmpty?: boolean;
  /** Reject the save when the profile write fails (default false). */
  throwOnError?: boolean;
}

export function createPreferenceStore<T>(opts: PreferenceStoreOptions<T>): PreferenceStore<T> {
  const listeners = new Set<(value: T) => void>();
  const useMirror = opts.mirror !== false;

  const readMirror = (): T => {
    if (!useMirror) return opts.normalize(opts.defaults);
    try {
      const raw = localStorage.getItem(opts.key);
      return opts.normalize(raw ? JSON.parse(raw) : opts.defaults);
    } catch {
      return opts.normalize(opts.defaults);
    }
  };

  let current = readMirror();

  const writeMirror = (): void => {
    if (!useMirror) return;
    try {
      localStorage.setItem(opts.key, JSON.stringify(current));
    } catch {
      // storage may be unavailable; the profile still carries the value
    }
  };

  const emit = (): void => {
    for (const listener of listeners) listener(current);
  };

  const set = (next: T): void => {
    current = opts.normalize(next);
    writeMirror();
    opts.apply?.(current);
    emit();
  };

  const load = async (force = false): Promise<T> => {
    try {
      const profile = await loadProfile(force);
      const raw = configObject(profile, opts.domain);
      if (opts.applyWhenEmpty || Object.keys(raw).length > 0) {
        current = opts.normalize(raw);
        writeMirror();
      }
    } catch {
      // offline: keep the mirror/defaults
    }
    opts.apply?.(current);
    emit();
    return current;
  };

  const save = async (patch: Partial<T>): Promise<void> => {
    set({ ...current, ...patch } as T);
    try {
      const body = opts.encode ? opts.encode(current) : current;
      await saveUserConfig({ [opts.domain]: body });
      opts.afterSave?.(current);
    } catch (err) {
      // the mirror keeps the local change; the next save retries
      if (opts.throwOnError) throw err;
    }
  };

  const reset = async (): Promise<void> => {
    set(opts.defaults);
    try {
      await saveUserConfig({}, [opts.domain]);
      opts.afterSave?.(current);
    } catch (err) {
      // the local reset still applies
      if (opts.throwOnError) throw err;
    }
  };

  return {
    get: () => current,
    subscribe: (fn) => {
      listeners.add(fn);
      fn(current);
      return () => listeners.delete(fn);
    },
    load,
    set,
    save,
    reset,
  };
}
