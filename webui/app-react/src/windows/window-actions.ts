// The window menu actions for one key (ui-integration-remediation R1.2 #6).
// `transfers` on the surface def is the only gate: an absent or empty list is
// Close only, so a surface that cannot dock (guided) never offers the entry.
//
// Order is fixed: left, right, page, popout, close. The tokens come from
// `SurfaceDef.transfers`; a def that declares none of them still gets Close.
//
// E-06 (ui-remaining-surfaces.md P5.5 D-5a-10): Pop out is the one documented
// disabled entry. A dirty draft cannot cross documents, so the entry stays
// visible with its reason instead of disappearing, and the opener's own
// `assertCanLeave` backs this UI gate (`surfaces/open.ts`). Every other entry is
// unchanged -- a host transfer inside one document never loses the draft.

import type { MenuAction } from "../shell/menu";
import { isTabDirty } from "../shell/tabs/dirty-guard";
import type { WindowManager } from "./window-manager";
import { surfaceDefFor } from "./window-surface";

/** Copy for the disabled Pop out entry while the key holds unsaved edits. */
export const POPOUT_DIRTY_REASON = "Save or discard the changes before popping out.";

export function windowActions(manager: WindowManager, key: string): MenuAction[] {
  const transfers = new Set(surfaceDefFor(key)?.transfers ?? []);
  const actions: MenuAction[] = [];
  if (transfers.has("left")) {
    actions.push({
      id: "window.dockLeft",
      label: "Dock left",
      run: () => void manager.dock(key, "left"),
    });
  }
  if (transfers.has("right")) {
    actions.push({
      id: "window.dockRight",
      label: "Dock right",
      run: () => void manager.dock(key, "right"),
    });
  }
  if (transfers.has("page")) {
    actions.push({
      id: "window.expand",
      label: "Expand to page",
      run: () => void manager.expand(key),
    });
  }
  if (transfers.has("popout")) {
    const dirty = isTabDirty(key);
    actions.push({
      id: "window.popout",
      label: "Pop out",
      disabled: dirty,
      disabledReason: dirty ? POPOUT_DIRTY_REASON : undefined,
      run: () => void manager.popout(key),
    });
  }
  actions.push({
    id: "window.close",
    label: "Close",
    danger: true,
    run: () => void manager.close(key),
  });
  return actions;
}
