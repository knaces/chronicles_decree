// Guided source builders (ui-collections-guided.md 5.7): the client applies the
// lore/cast toggles and samples full examples, so preview and generation send
// the same block and a sample is a copy, never a reference.

import { describe, expect, it } from "vitest";
import type { UniverseCard } from "../../api/entities";
import {
  GUIDED_EXAMPLE_LIMIT,
  buildGreetingSource,
  buildScenarioSource,
  cloneScenario,
  guidedTakenNames,
  sampleScenarios,
} from "./sources";

function card(): UniverseCard {
  return {
    name: "7L7_Harbor",
    note: "fog",
    tags: ["mystery"],
    instructions: [{ name: "core", instructions: "Keep moving." }],
    post_instructions: [{ name: "guard", instructions: "End on a hook." }],
    scenarios: [
      { name: "low_tide", instruction: "Fog.", first_messages: ["The bell rings."] },
      { name: "high_tide", instruction: "Storm.", first_messages: ["The dock shakes."] },
      { name: "night_watch", instruction: "Dark.", first_messages: ["The lamp is out."] },
      { name: "fourth", instruction: "Hidden.", first_messages: ["Never sent."] },
    ],
    lorebook: { bell: { description: "The bell rings before storms." } },
    characters: [
      {
        key: "mira",
        name: "Mira",
        description: { content: "The harbor pilot." },
        notes: { content: "Checks the tide." },
      },
    ],
  };
}

describe("guided sources", () => {
  it("samples a bounded set of copies", () => {
    const samples = sampleScenarios(card().scenarios ?? [], GUIDED_EXAMPLE_LIMIT, () => 0);
    expect(samples).toHaveLength(3);
    expect(new Set(samples.map((item) => item.name)).size).toBe(3);
    expect(samples.every((item) => item.first_messages?.length === 1)).toBe(true);

    const source = card().scenarios?.[0];
    samples[0].first_messages![0] = "changed";
    expect(source?.first_messages?.[0]).toBe("The bell rings.");
  });

  it("clones one scenario without sharing first_messages", () => {
    const scenario = { name: "low_tide", first_messages: ["one"] };
    const copy = cloneScenario(scenario);
    copy.first_messages?.push("two");
    expect(scenario.first_messages).toEqual(["one"]);
  });

  it("collects every instruction, post instruction, and scenario name", () => {
    expect(guidedTakenNames(card())).toEqual([
      "core",
      "guard",
      "low_tide",
      "high_tide",
      "night_watch",
      "fourth",
    ]);
  });

  it("builds the scenario source from the toggles", () => {
    const base = card();
    const source = buildScenarioSource(base, {
      includeLore: true,
      includeCharacters: true,
      examples: sampleScenarios(base.scenarios ?? [], 2, () => 0),
    });
    expect(source.universe.name).toBe("7L7_Harbor");
    expect(source.lore).toEqual(base.lorebook);
    expect(source.characters).toHaveLength(1);
    expect(source.examples).toHaveLength(2);
    expect(source.taken_names).toEqual(guidedTakenNames(base));
    expect(source.include_lore).toBe(true);
    expect(source.include_characters).toBe(true);

    const without = buildScenarioSource(base, {
      includeLore: false,
      includeCharacters: false,
      examples: [],
    });
    expect(without.lore).toBeUndefined();
    expect(without.characters).toBeUndefined();
    expect(without.examples).toEqual([]);
  });

  it("builds a greeting source with existing greetings and a copied scenario", () => {
    const base = card();
    const scenario = base.scenarios?.[0] ?? { name: "low_tide" };
    const source = buildGreetingSource(base, scenario, {
      includeLore: true,
      includeCharacters: false,
    });
    expect(source.existing).toEqual(["The bell rings."]);
    expect(source.scenario).toEqual(scenario);
    expect(source.lore).toEqual(base.lorebook);
    expect(source.characters).toBeUndefined();

    const explicit = buildGreetingSource(base, scenario, {
      includeLore: false,
      includeCharacters: false,
      existing: ["kept"],
    });
    expect(explicit.existing).toEqual(["kept"]);
    expect(explicit.lore).toBeUndefined();
  });
});
