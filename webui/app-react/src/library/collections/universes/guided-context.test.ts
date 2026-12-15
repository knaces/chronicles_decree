// @vitest-environment happy-dom
// Universe guided context (ui-collections-guided.md 5.4, 9.1/9.4). The pane
// narrows the opaque binding context to `{universe, scenario}`; the universe
// host must supply the live card there, or every scenario/greeting step loses
// its source and the read-only host draft renders nothing. The character host
// stays character-shaped and must narrow to `{}` without throwing.

import { describe, expect, it } from "vitest";
import type { Character, UniverseCard, UniverseScenario } from "../../../api/entities";
import { readGuidedContext } from "../../../guided/inputs-pane";
import type { GuidedInputs } from "../../../guided/types";
import { guidedScenarioKind } from "../../../guided/kinds/scenario";
import { characterGuidedContext } from "../characters/guided";
import { universeGuidedContext } from "./guided";

function card(overrides: Partial<UniverseCard> = {}): UniverseCard {
  return {
    name: "7L7_Mira",
    note: "A harbor world.",
    tags: ["harbor"],
    instructions: [{ name: "Tone", instructions: "Slow." }],
    post_instructions: [],
    scenarios: [{ name: "Arrival", first_messages: ["Hello."] }],
    lorebook: { harbor: { description: "Fogged in." } },
    characters: [],
    ...overrides,
  };
}

function scenario(overrides: Partial<UniverseScenario> = {}): UniverseScenario {
  return {
    name: "Arrival",
    instruction: "Open on the docks at night.",
    first_messages: ["Hello."],
    ...overrides,
  };
}

const INPUTS: GuidedInputs = { connectionId: "1", brief: "A late arrival.", refs: {}, count: 1 };

function gate(draft: ReturnType<typeof readGuidedContext>): string | null {
  return guidedScenarioKind.reason({
    sessionKey: "library:universes#7L7_Mira#scenario",
    inputs: INPUTS,
    draft,
    scenarios: [],
  });
}

describe("universe guided context", () => {
  it("carries the live card and the targeted scenario through the pane narrowing", () => {
    const live = card();
    const targeted = scenario({ name: "Night Shift" });

    const narrowed = readGuidedContext(universeGuidedContext(live, targeted));

    expect(narrowed.universe).toBe(live);
    expect(narrowed.scenario).toBe(targeted);
  });

  it("omits `scenario` when no greeting launch targeted one", () => {
    const context = universeGuidedContext(card());
    expect(Object.prototype.hasOwnProperty.call(context, "scenario")).toBe(false);
    expect(readGuidedContext(context).scenario).toBeUndefined();
    expect(readGuidedContext(context).universe).toBeDefined();
  });

  it("satisfies the scenario kind's Generate gate", () => {
    const narrowed = readGuidedContext(universeGuidedContext(card(), scenario()));
    expect(gate(narrowed)).toBeNull();
  });

  it("keeps the character context character-shaped and harmless to the pane", () => {
    const character: Character = {
      id: 7,
      name: "Asha",
      note: "",
      created_by: "",
      version: "",
      persona: false,
      personality: "",
      example: "",
      description: { content: "" },
      notes: { content: "" },
      entries: {},
      images: [],
      tags: [],
      config: {},
    };

    const narrowed = readGuidedContext(characterGuidedContext(character));

    expect(narrowed).toEqual({});
    // The scenario gate is the old failure mode: no `universe` -> no source.
    expect(gate(narrowed)).toBe(
      "Nothing to base a scenario on; open guided from a universe draft.",
    );
  });
});
