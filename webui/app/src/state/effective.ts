// One cached GET /profile/effective: the inherited settings the server owns.
// Screens must not re-derive these from shipped files or local literals.
import { api } from "../api/client";
import type { EffectiveConfig } from "../api/types";

let cached: EffectiveConfig | null = null;
let task: Promise<EffectiveConfig> | null = null;

export function cachedEffectiveConfig(): EffectiveConfig | null {
  return cached;
}

export function loadEffectiveConfig(force = false): Promise<EffectiveConfig> {
  if (force) cached = null;
  if (cached) return Promise.resolve(cached);
  if (!task) {
    task = api.profile
      .effective()
      .then((value) => {
        cached = value;
        return value;
      })
      .finally(() => {
        task = null;
      });
  }
  return task;
}

/** A profile write can change any inherited value; drop the cache. */
export function invalidateEffectiveConfig(): void {
  cached = null;
}
