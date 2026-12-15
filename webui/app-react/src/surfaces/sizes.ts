// The only size table in the app (ui-remaining-surfaces.md 5.2/5.3, section 6).
// A def spreads `sizeFor(kind)`, so no other module under `src/surfaces/**` may
// name a width or height literal; `sizes.test.tsx` greps for one and fails.
//
// Section 6 fixes every preferred size and the shared floor: 320x240 for every
// window. `guided` keeps the one `960x720` definition R3.1 moved here; the guided
// window no longer owns a copy.

import type { SurfaceKind, SurfaceSize } from "./types";

export interface SurfaceSizeRule {
  defaultSize: SurfaceSize;
  minSize?: SurfaceSize;
}

/** The floor every window clamps to (section 6, section 10). */
const MIN_SURFACE_SIZE: SurfaceSize = { width: 320, height: 240 };

function rule(width: number, height: number): SurfaceSizeRule {
  return { defaultSize: { width, height }, minSize: MIN_SURFACE_SIZE };
}

export const SURFACE_SIZES: Record<SurfaceKind, SurfaceSizeRule> = {
  party: rule(420, 640),
  lore: rule(420, 640),
  queue: rule(380, 560),
  notifications: rule(420, 720),
  media: rule(720, 520),
  history: rule(420, 720),
  "turn-detail": rule(720, 640),
  context: rule(720, 640),
  starred: rule(420, 560),
  lorebook: rule(1100, 760),
  "chat-settings": rule(720, 640),
  settings: rule(960, 720),
  guided: rule(960, 720),
  dev: rule(480, 360),
};

/**
 * The one size read. Throws on an unregistered kind: a surface without a size
 * cannot place its first window, so there is no fallback rectangle to apply.
 */
export function sizeFor(kind: SurfaceKind): SurfaceSizeRule {
  const size = SURFACE_SIZES[kind];
  if (!size) throw new Error(`surfaces: no size registered for "${kind}"`);
  return size;
}
