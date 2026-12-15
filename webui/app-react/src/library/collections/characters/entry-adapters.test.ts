// Character sheet adapters (ui-collections-guided.md 6.7): the sheet carries
// content plus flat trigger fields; score_match keeps only BM25 k/b/tk, and
// `vector`/`compressed*` never leak into the sheet. Notes normalize `{{self}}`.

import { describe, expect, it } from "vitest";
import type { CharacterEntry, LorebookSpec } from "../../../api/entities";
import {
  blankDescription,
  blankNotes,
  entryToSpec,
  normalizeNotesEntry,
  specToEntry,
} from "./entry-adapters";

describe("character entry adapters", () => {
  it("copies the Lit blank defaults", () => {
    expect(blankDescription()).toEqual({
      enabled: true,
      description: "",
      on_turn_count: 1,
      match: { keyword: { list: [], fuzzy: false } },
      scope: { chat: true, active_party: true },
    });
    expect(blankNotes()).toEqual({
      enabled: true,
      description: "",
      transient: true,
      match: { keyword: { list: ["{{self}}"], fuzzy: true } },
      scope: { chat: true, active_party: false },
    });
  });

  it("round-trips the fields the sheet carries", () => {
    const entry: CharacterEntry = {
      content: "Text.",
      enabled: true,
      transient: true,
      priority: 7,
      ignore_budget: true,
      scope: { chat: true, active_party: false },
      turn_type: "any",
      on_turn_count: 2,
      match_turns: 4,
      match_token_window: 2000,
      keyword: { list: ["harbor"], fuzzy: false },
      score_match: { k: 1.2, b: 0.4, tk: 4 },
      probability: 15,
    };
    const spec = entryToSpec(entry) as LorebookSpec;
    expect(spec.description).toBe("Text.");
    expect(spec.match?.score_match?.BM25).toEqual({ k: 1.2, b: 0.4, tk: 4 });
    expect(spec.match?.keyword).toEqual({ list: ["harbor"], fuzzy: false });
    const back = specToEntry(spec);
    expect(back).toEqual(entry);
  });

  it("drops compressed text and vector retrieval from the sheet", () => {
    const spec: LorebookSpec = {
      description: "Text.",
      compressed: "Short.",
      compressed_at: 3,
      compressed_model: "preview",
      match: {
        score_match: { BM25: { k: 1 }, vector: { st: 0.7 } },
      },
    };
    const entry = specToEntry(spec);
    expect(entry).not.toHaveProperty("compressed");
    expect(entry).not.toHaveProperty("compressed_at");
    expect(entry.score_match).toEqual({ k: 1, b: undefined, tk: undefined });
  });

  it("normalizes an empty or self-only notes keyword to {{self}}", () => {
    const empty = normalizeNotesEntry({ content: "Notes.", keyword: { list: [] } }, "Mira");
    expect(empty.keyword?.list).toEqual(["{{self}}"]);
    expect(empty.keyword?.fuzzy).toBe(true);

    const self = normalizeNotesEntry(
      { content: "Notes.", keyword: { list: ["{{self}}"], fuzzy: false } },
      "Mira",
    );
    expect(self.keyword).toEqual({ list: ["{{self}}"], fuzzy: false });

    const custom = normalizeNotesEntry(
      { content: "Notes.", keyword: { list: ["harbor", "sea"], fuzzy: true } },
      "Mira",
    );
    expect(custom.keyword?.list).toEqual(["harbor", "sea"]);

    // A stored keyword matching the display part (not the identity prefix) is
    // still the default and normalizes back to {{self}}.
    const displayNameKeyword = normalizeNotesEntry(
      { content: "Notes.", keyword: { list: ["Mira"], fuzzy: true } },
      "7L7_Mira",
    );
    expect(displayNameKeyword.keyword?.list).toEqual(["{{self}}"]);
  });
});
