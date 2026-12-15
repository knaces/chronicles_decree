// The placeholder body for a surface whose real body lands in a later P5 phase
// (ui-remaining-surfaces.md 13, Phase 1: "a SkeletonBlock body is allowed for a
// phase where the surface has not landed yet"). One module serves every such kind:
// the host supplies `kind`, the body reads its title from the registry, and no
// table row imports a feature folder.
//
// It owns no geometry (the frame sizes the box) and no state: the root carries the
// two test hooks the plan fixes (5.3) -- `data-ui-surface="<kind>"` and
// `data-ui-state="loading"` -- so a later phase swaps the body without moving them.

import type { ReactElement } from "react";
import { SkeletonBlock } from "../../panels/state-blocks";
import { surfaceFor } from "../registry";
import type { SurfaceProps } from "../types";

export default function PlaceholderSurfaceBody({ kind }: SurfaceProps): ReactElement {
  const def = surfaceFor(kind);
  const title = def !== undefined && typeof def.title === "string" ? def.title : kind;
  return (
    <div
      data-ui-surface={kind}
      data-ui-state="loading"
      style={{ padding: "var(--ui-space-3)" }}
    >
      <SkeletonBlock variant="panel" label={`Loading ${title}`} />
    </div>
  );
}
