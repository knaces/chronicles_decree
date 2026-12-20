// Module-scope surface body cache shared by every SurfaceHost instance. A
// surface body component is resolved and cached once per surface id across
// host remounts (SelfDialogHost/OverlaySurfaceDialog v-if), so reopening never
// flashes a skeleton or re-invokes the registry loader. Concurrent first loads
// share one in-flight Promise; failures and invalid exports are never cached
// so an inline Retry calls the loader again.
import type { Component } from 'vue';

const componentCache = new Map<string, Component>();
const inFlight = new Map<string, Promise<Component>>();

/** Extract the Vue component default export from a lazy module record. */
export function extractComponent(mod: unknown): Component | null {
  if (!mod) return null;
  if (typeof mod === 'function' || typeof mod === 'object') {
    const record = mod as { default?: unknown };
    if (
      record.default &&
      (typeof record.default === 'object' || typeof record.default === 'function')
    ) {
      return record.default as Component;
    }
    return mod as Component;
  }
  return null;
}

/** Already-resolved body component for a surface id (sync; no loader call). */
export function getCachedSurfaceComponent(surfaceId: string): Component | null {
  return componentCache.get(surfaceId) ?? null;
}

/**
 * Load and cache the body component for a surface id, deduping concurrent
 * loads. Reuse of the resolved component is synchronous via
 * `getCachedSurfaceComponent`; a rejected load is never cached.
 */
export function loadSurfaceComponent(
  surfaceId: string,
  load: () => Promise<unknown>,
): Promise<Component> {
  const cached = componentCache.get(surfaceId);
  if (cached) return Promise.resolve(cached);
  const pending = inFlight.get(surfaceId);
  if (pending) return pending;
  const promise = (async (): Promise<Component> => {
    const mod = await load();
    const resolved = extractComponent(mod);
    if (!resolved) throw new Error(`Surface "${surfaceId}" did not export a component`);
    componentCache.set(surfaceId, resolved);
    return resolved;
  })();
  inFlight.set(surfaceId, promise);
  const settle = (): void => {
    if (inFlight.get(surfaceId) === promise) inFlight.delete(surfaceId);
  };
  void promise.then(settle, settle);
  return promise;
}

/** Test/HMR reset: drop cached components and in-flight load dedupe state. */
export function clearSurfaceComponentCache(): void {
  componentCache.clear();
  inFlight.clear();
}
