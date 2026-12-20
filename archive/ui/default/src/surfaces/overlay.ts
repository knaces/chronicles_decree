// Ephemeral overlay host state for flat (non self-dialog) surfaces. Shared by
// ShellLayout/OverlayHost and shortcut/spotlight actions.
import { ref } from 'vue';
import { getSurface } from './registry';
import type { SurfaceContext } from './types';

export interface OverlayState {
  surfaceId: string;
  context?: SurfaceContext;
}

export const overlayState = ref<OverlayState | null>(null);

/** Open a flat surface in the shell overlay dialog; false when not allowed. */
export function openOverlay(surfaceId: string, context?: SurfaceContext): boolean {
  const def = getSurface(surfaceId);
  if (!def) return false;
  if (!def.hosts.includes('overlay')) return false;
  if (def.selfDialog) return false;
  const ctx: SurfaceContext = { ...(context ?? {}), surfaceId };
  overlayState.value = { surfaceId, context: ctx };
  return true;
}

export function closeOverlay(): void {
  if (overlayState.value !== null) overlayState.value = null;
}
