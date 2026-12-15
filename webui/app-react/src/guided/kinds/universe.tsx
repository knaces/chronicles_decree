// Guided universe kind (ui-collections-guided.md 9.2): the shell brief only.
// Cast, lore, scenarios, and greetings are later requests, so this form has no
// reference toggles and no count.

import type { GuidedKindFieldsProps, GuidedKindModule } from "../inputs-pane";

function GuidedUniverseFields(_props: GuidedKindFieldsProps): null {
  return null;
}

/** The universe step: one shell request from the brief. */
export const guidedUniverseKind: GuidedKindModule = {
  brief: {
    label: "Brief",
    placeholder:
      "A fog-bound glass harbor with a missing lighthouse keeper and a regulars' truce that is about to break.",
  },
  Fields: GuidedUniverseFields,
  reason: ({ inputs }) => (inputs.brief.trim() === "" ? "Describe the universe you want." : null),
};
