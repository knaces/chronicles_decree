// Character payload invariants (ui-collections-guided.md 6.7): the blank create
// draft, the save body (server fields excluded, notes normalized), the folder
// card mapping, and name validation.

import { describe, expect, it } from "vitest";
import type { Character, UniverseCharacterCard } from "../../../api/entities";
import {
  blankCharacter,
  cardToEditorSheet,
  characterSavePayload,
  characterToken,
  cloneCharacter,
  editorSheetToCard,
  validateCharacterDraft,
} from "./payload";

function character(overrides: Partial<Character> = {}): Character {
  return {
    ...blankCharacter(),
    id: 7,
    name: "7L7_Mira",
    note: "Harbor keeper.",
    tags: ["harbor"],
    ...overrides,
  };
}

describe("character payload", () => {
  it("starts blank but typed", () => {
    const blank = blankCharacter();
    expect(blank.id).toBe(0);
    expect(blank.name).toBe("");
    expect(blank.description.content).toBe("");
    expect(blank.notes.keyword?.list).toEqual(["{{self}}"]);
    expect(blank.entries).toEqual({});
  });

  it("deep-copies the sheet", () => {
    const source = character({ entries: { lore: { description: "x" } } });
    const copy = cloneCharacter(source);
    expect(copy).not.toBe(source);
    expect(copy.entries).not.toBe(source.entries);
    expect(copy.description).not.toBe(source.description);
  });

  it("drops server-owned fields and trims the name", () => {
    const payload = characterSavePayload(
      character({
        name: "  7L7_Mira  ",
        source: "universe:7L7_Harbor",
        source_key: "k",
        updated_at: 4,
        updated_at_token: "token",
        created: "2026-12-13",
      }),
    );
    expect(payload.name).toBe("7L7_Mira");
    expect(payload).not.toHaveProperty("id");
    expect(payload).not.toHaveProperty("source");
    expect(payload).not.toHaveProperty("source_key");
    expect(payload).not.toHaveProperty("updated_at");
    expect(payload).not.toHaveProperty("updated_at_token");
  });

  it("normalizes notes keywords on save", () => {
    const payload = characterSavePayload(
      character({ notes: { content: "Notes.", keyword: { list: [] } } }),
    );
    expect(payload.notes?.keyword?.list).toEqual(["{{self}}"]);
    expect(payload.notes?.keyword?.fuzzy).toBe(true);
  });

  it("uses the integer revision token, not the envelope token", () => {
    expect(characterToken(character({ updated_at: 41, updated_at_token: "tok" }))).toBe("41");
    expect(characterToken(character({ updated_at: undefined, updated_at_token: "tok" }))).toBe(
      "tok",
    );
    expect(characterToken(character({ updated_at: undefined, updated_at_token: undefined }))).toBe(
      "",
    );
  });

  it("maps a folder card to a sheet and back without key or images", () => {
    const card: UniverseCharacterCard = {
      key: "abc",
      name: "Asha",
      note: "Pilot.",
      tags: ["crew"],
      persona: true,
      description: { content: "Desc." },
      notes: { content: "Notes." },
      entries: { lore: { description: "x" } },
      config: { mood: "calm" },
    };
    const sheet = cardToEditorSheet(card);
    expect(sheet.id).toBe(0);
    expect(sheet.persona).toBe(true);
    const back = editorSheetToCard(sheet);
    expect(back.key).toBe("");
    expect(back.name).toBe("Asha");
    expect(back.tags).toEqual(["crew"]);
    expect(back.config).toEqual({ mood: "calm" });
  });

  it("requires a name and valid extra-lore entries", () => {
    expect(validateCharacterDraft(character(), { existing: true })).toBeNull();
    expect(validateCharacterDraft({ ...character(), name: "  " }, { existing: false })).toEqual({
      name: "character name is required",
    });
    const bad = character({
      entries: { lore: { description: "", probability: 150 } },
    });
    expect(validateCharacterDraft(bad, { existing: true })).toMatchObject({
      "entries.lore.description": expect.stringContaining("description is required"),
      "entries.lore.probability": expect.stringContaining("probability must be 0..100"),
    });
  });
});
