import { useSessionStore } from './session';

/**
 * Run a step-up protected store RPC through the session store's single-flight
 * step-up prompt: a 403 step_up_required retries once after verified step-up;
 * cancel rethrows the original error and a second failure propagates.
 * The session store is resolved lazily so importing this helper never creates
 * a store import cycle (`session.ts` never imports it).
 */
export function withStepUp<T>(fn: () => Promise<T>): Promise<T> {
  return useSessionStore().runWithStepUp(fn);
}
