// Guided character kind (ui-collections-guided.md 9.2): one brief and one
// request, with no stepper siblings. The result inserts into the character
// create draft; the name stays the host's to edit and is validated on save.

import type { GuidedKindFieldsProps, GuidedKindModule } from "../inputs-pane";

function GuidedCharacterFields(_props: GuidedKindFieldsProps): null {
  return null;
}

/** The character step: a single request from the brief. */
export const guidedCharacterKind: GuidedKindModule = {
  brief: {
    label: "Brief",
    placeholder:
      "A retired stage magician who now runs a laundromat and recognizes everyone's lies.",
  },
  Fields: GuidedCharacterFields,
  reason: ({ inputs }) => (inputs.brief.trim() === "" ? "Describe the character you want." : null),
};
