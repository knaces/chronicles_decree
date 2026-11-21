// One cached /defaults payload for UI prefill and placeholders.
//
// The shipped text in defaults/defines is the source of truth; screens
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

/**
 * The file that provided a defaults group or key, walking up to the nearest
 * labeled ancestor. Returns "" when no provenance is loaded.
 */
export function defaultsSource(defaults: Defaults | null, key: string): string {
  const sources = defaults?.sources ?? {};
  let candidate = key;
  while (candidate) {
    if (sources[candidate]) return sources[candidate];
    const dot = candidate.lastIndexOf(".");
    candidate = dot < 0 ? "" : candidate.slice(0, dot);
  }
  return "";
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
