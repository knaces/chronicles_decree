// Universe payload invariants (ui-collections-guided.md 6.7): the raw JSON
// array semantics, the blank/default shapes, cross-array name validation, and
// the save body (no characters, trimmed name, no envelope token).

import { describe, expect, it } from "vitest";
import type { UniverseCard } from "../../../api/entities";
import {
  blankInstruction,
  blankInstructionSet,
  blankScenario,
  blankScenarioSet,
  blankUniverseCard,
  cardSavePayload,
  cloneCard,
  expandDelimiters,
  parseCardJson,
  parseJsonArray,
  validateCardNames,
} from "./payload";

describe("universe payload", () => {
  it("copies the Lit blank shapes", () => {
    expect(blankInstruction()).toEqual({
      name: "",
      note: "",
      instructions: "",
      default_toggle: false,
      required: false,
    });
    expect(blankScenario()).toEqual({
      name: "",
      note: "",
      instruction: "",
      post_instruction: "",
      first_messages: [],
    });
    expect(blankUniverseCard()).toEqual({
      name: "",
      note: "",
      instructions: [],
      post_instructions: [],
      scenarios: [],
    });
    expect(blankInstructionSet().scope).toEqual(["user", "party", "universe"]);
    expect(blankScenarioSet().scope).toEqual(["user", "party", "universe"]);
  });

  it("expands <<< >>> blocks and accepts comments", () => {
    const text = '[\n  // a comment\n  {"name": "One", "instructions": <<<Line one\nLine two>>>}\n]';
    const parsed = parseJsonArray(text, "rules") as Array<Record<string, string>>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.instructions).toBe("Line one\nLine two");
    expect(expandDelimiters('"keep <<< inner >>>"')).toBe('"keep <<< inner >>>"');
  });

  it("reports the named array when the JSON is invalid", () => {
    expect(() => parseJsonArray("{nope", "instructions JSON")).toThrow(
      /instructions JSON: invalid JSON/,
    );
    expect(() => parseJsonArray("{}", "scenarios JSON")).toThrow(/expected a JSON array/);
    expect(parseJsonArray("   ", "rules")).toEqual([]);
  });

  it("parses all three arrays together", () => {
    const parsed = parseCardJson({
      instructions: '[{"name":"Tone","instructions":"Slow"}]',
      post_instructions: "[]",
      scenarios: '[{"name":"Arrival","first_messages":["Hi"]}]',
    });
    expect(parsed.instructions[0]?.name).toBe("Tone");
    expect(parsed.scenarios[0]?.first_messages).toEqual(["Hi"]);
  });

  it("rejects empty and duplicate names across the three arrays", () => {
    expect(
      validateCardNames([{ name: "One" }], [{ name: "Two" }], [{ name: "Three" }]),
    ).toBeNull();
    expect(validateCardNames([{ name: "" }], [], [])).toBe("instruction name is required");
    expect(validateCardNames([{ name: "Same" }], [], [{ name: "Same" }])).toMatch(
      /duplicate name "Same" \(instruction and scenario\)/,
    );
  });

  it("deep-copies the card arrays and maps", () => {
    const source: UniverseCard = {
      name: "7L7_A",
      tags: ["tag"],
      instructions: [{ name: "I", instructions: "x" }],
      scenarios: [{ name: "S", first_messages: ["g"] }],
      lorebook: { entry: { description: "d" } },
      characters: [{ key: "k", name: "C", description: {}, notes: {} }],
    };
    const copy = cloneCard(source) as UniverseCard;
    expect(copy).not.toBe(source);
    expect(copy.instructions?.[0]).not.toBe(source.instructions?.[0]);
    expect(copy.scenarios?.[0]?.first_messages).not.toBe(source.scenarios?.[0]?.first_messages);
    expect(copy.lorebook).not.toBe(source.lorebook);
    expect(copy.characters?.[0]).not.toBe(source.characters?.[0]);
  });

  it("keeps characters out of the save body and trims the name", () => {
    const payload = cardSavePayload({
      name: "  7L7_Mira  ",
      updated_at: "t1",
      characters: [{ key: "k", name: "C", description: {}, notes: {} }],
      instructions: [],
    });
    expect(payload.name).toBe("7L7_Mira");
    expect(payload.characters).toBeUndefined();
    expect(payload.updated_at).toBeUndefined();
  });
});
