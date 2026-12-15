// Optional change markers for the character sheet sections. The top-level
// library binds the host draft; the embedded card editor in a universe has no
// host channel, so it passes no markers and renders none. The guided mark is
// read unconditionally (hooks stay stable) and only shown for a bound sheet.

import type { ReactElement } from "react";
import type { DraftController } from "../../../../editor/draft-controller";
import { ChangeMarker } from "../../../shared/change-marker";
import { useGuidedMark } from "../../../../guided/origin";

/** The bound sheet channel the markers read. */
export interface CharacterMarkers {
  draft: DraftController;
  channelId: string;
  surfaceId: string;
}

/** One character field's optional marker. */
export interface FieldMarkerProps {
  markers?: CharacterMarkers;
  /** A field inside the character channel (`name`, `notes`, ...). */
  field: string;
}

/** The left-edge marker for one character field (changed + guided shade). */
export function FieldMarker({ markers, field }: FieldMarkerProps): ReactElement | null {
  const guided = useGuidedMark(
    markers?.surfaceId ?? "",
    `${markers?.channelId ?? ""}.${field}`,
  );
  if (!markers) return null;
  const changed = markers.draft.form.isDirty(`${markers.channelId}.${field}`);
  return <ChangeMarker changed={changed} guided={guided} />;
}
