// Ephemeral overlay host state for flat (non self-dialog, non declared-only)
// surfaces. Shared by OverlayHost and menu/status actions. The root OverlayHost
// bridges this state onto Nuxt UI's `useOverlay` stack (one overlay provider at
// app root) and opens a fresh per-open destroyOnClose dialog instance per state.
import { ref } from 'vue';
import { getSurface, isFlatOverlaySurface } from './registry';
import type { SurfaceContext } from './types';

export interface OverlayState {
  surfaceId: string;
  context?: SurfaceContext;
}

export const overlayState = ref<OverlayState | null>(null);

/** Open a flat surface in the shell overlay dialog; false when not allowed. */
export function openOverlay(surfaceId: string, context?: SurfaceContext): boolean {
  const def = getSurface(surfaceId);
  if (!isFlatOverlaySurface(def)) return false;
  const ctx: SurfaceContext = { ...(context ?? {}), surfaceId };
  overlayState.value = { surfaceId, context: ctx };
  return true;
}

/**
 * Clear the flat overlay state. Idempotent: closing when nothing is open is a
 * no-op. Pass the `expected` state object a dialog instance was opened from to
 * clear only that open; a stale close from a superseded instance never
 * dismisses a newer overlay.
 */
export function closeOverlay(expected?: OverlayState): void {
  if (overlayState.value === null) return;
  if (expected !== undefined && overlayState.value !== expected) return;
  overlayState.value = null;
}
