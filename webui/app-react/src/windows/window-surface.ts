// Surface-def lookups for one window key (ui-integration-remediation R1.2).
// The manager, the window menu, and the frame share these three answers so the
// key grammar is parsed once per consumer, never re-implemented.
//
// `surfaceDefFor` is undefined for an unregistered kind: callers must treat that
// as "not a window key" (the manager returns "unknown" and prunes it).

import { surfaceFor, surfaceKindOf } from "../surfaces";
import type { SurfaceDef, SurfaceSize } from "../surfaces";
import { MIN_SIZE } from "./window-geometry";

export function surfaceDefFor(key: string): SurfaceDef | undefined {
  const kind = surfaceKindOf(key);
  return kind === undefined ? undefined : surfaceFor(kind);
}

/** The frame title: the def's fixed title or its per-instance projection. */
export function surfaceTitle(def: SurfaceDef, key: string): string {
  return typeof def.title === "function" ? def.title(key) : def.title;
}

/**
 * The frame floor: the def's `minSize`, else the bundle `MIN_SIZE`. A surface
 * that needs more room declares it; nothing else hard-codes a second floor.
 */
export function frameMinSize(key: string): SurfaceSize {
  return surfaceDefFor(key)?.minSize ?? MIN_SIZE;
}
