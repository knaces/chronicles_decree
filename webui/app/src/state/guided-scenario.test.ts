import { describe, expect, it } from "vitest";
import type { UniverseCard } from "../api/types";
import {
  GUIDED_EXAMPLE_LIMIT,
  buildScenarioSource,
  fitsGuidedContext,
  guidedFitWarning,
  guidedTakenNames,
  sampleScenarios,
  scenarioNameError,
} from "./guided-scenario";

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

describe("guided scenario helpers", () => {
  it("samples a bounded set of full scenarios", () => {
    const samples = sampleScenarios(card().scenarios ?? [], GUIDED_EXAMPLE_LIMIT, () => 0);
    expect(samples).toHaveLength(3);
    expect(new Set(samples.map((item) => item.name)).size).toBe(3);
    expect(samples.every((item) => item.first_messages?.length === 1)).toBe(true);
    expect(
      samples.every((item) => (card().scenarios ?? []).some((source) => source.name === item.name)),
    ).toBe(true);
    const source = card().scenarios![0];
    samples[0].first_messages![0] = "changed";
    expect(source.first_messages?.[0]).toBe("The bell rings.");
  });

  it("builds the source from the toggles and keeps all names for validation", () => {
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
    expect(source.taken_names).toEqual(["core", "guard", "low_tide", "high_tide", "night_watch", "fourth"]);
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

  it("collects names and rejects empty or duplicate scenario names", () => {
    const base = card();
    expect(guidedTakenNames(base)).toContain("low_tide");
    expect(scenarioNameError(base, "")).toContain("required");
    expect(scenarioNameError(base, "low_tide")).toContain("already used");
    expect(scenarioNameError(base, "new_scene")).toBeNull();
  });

  it("fits the payload plus the connection's output cap", () => {
    expect(fitsGuidedContext(1000, 32000)).toBe(true);
    expect(fitsGuidedContext(32000 - 1536, 32000, 1536)).toBe(true);
    expect(fitsGuidedContext(32000 - 1536 + 1, 32000, 1536)).toBe(false);
    expect(fitsGuidedContext(32000, 32000)).toBe(false);
    expect(fitsGuidedContext(999999, 0)).toBe(true);
  });

  it("renders the guard label from the server cap", () => {
    expect(guidedFitWarning(1536)).toContain("1,536");
    expect(guidedFitWarning(0)).not.toContain("4,096");
    expect(guidedFitWarning(0)).toContain("provider");
  });
});
