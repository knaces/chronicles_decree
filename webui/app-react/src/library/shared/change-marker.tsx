// Changed-field marker (ui-collections-guided.md 5.4, 6.1). A 2px accent bar on
// the field row's leading edge: the accent color marks a draft edit, a reduced
// accent (the plan's "variant shade") marks a value a guided insert wrote.
// Decorative only -- `aria-hidden` -- because the field label and the footer's
// save status carry the meaning.
//
// The marker has no store: `changed` comes from the draft's baseline verdict
// (`form.isDirty`) and `guided` from the guided-origin marks, so a host Save or
// Discard clears it by moving the baseline and clearing the marks.

import type { ReactElement } from "react";
import type { DraftController } from "../../editor/draft-controller";

export interface ChangeMarkerProps {
  changed: boolean;
  /** A guided insert wrote this path (variant shade). */
  guided?: boolean;
}

/** The left-edge accent bar; renders nothing for an unchanged field. */
export function ChangeMarker({ changed, guided = false }: ChangeMarkerProps): ReactElement | null {
  if (!changed) return null;
  return (
    <span
      aria-hidden
      data-ui-change-marker
      data-ui-guided={guided ? "true" : undefined}
      style={{
        display: "inline-block",
        flex: "0 0 auto",
        alignSelf: "stretch",
        width: 2,
        minHeight: 14,
        borderRadius: 1,
        background: "var(--ui-accent)",
        opacity: guided ? 0.55 : 1,
      }}
    />
  );
}

/**
 * The field's changed verdict, read from the form baseline. The value returned by
 * `useDraft` re-renders its owner on every form change, so a marker rendered in
 * the same tree follows the draft without a second store.
 */
export function useFieldChanged(
  draft: DraftController,
  channelId: string,
  path: string,
): boolean {
  return draft.form.isDirty(path === "" ? channelId : `${channelId}.${path}`);
}
