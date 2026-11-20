// One cached /defaults payload for UI prefill and placeholders.
//
// The shipped text in templates/defaults.json is the source of truth; screens
// show it as a placeholder and leave the stored field blank so an update can
// change the default without rewriting user config.
import { api } from "../api/client";
import type { Defaults } from "../api/types";

let cached: Defaults | null = null;
let task: Promise<Defaults> | null = null;

/** The cached payload, or null before the first load. */
export function cachedDefaults(): Defaults | null {
  return cached;
}

/** Loads (and caches) GET /defaults. Concurrent calls share one request. */
export function loadDefaults(force = false): Promise<Defaults> {
  if (cached && !force) return Promise.resolve(cached);
  if (!task) {
    task = Promise.resolve()
      .then(() => api.defaults.get())
      .then((value) => {
        cached = value;
        task = null;
        return value;
      })
      .catch((err) => {
        task = null;
        throw err;
      });
  }
  return task;
}
