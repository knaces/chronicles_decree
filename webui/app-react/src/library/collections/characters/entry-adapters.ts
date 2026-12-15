// Character sheet <-> lorebook entry adapters (ui-collections-guided.md 6.7,
// Lit `character-editor.ts`). Ported verbatim: the sheet stays the storage shape
// (flat trigger fields plus `content`), the editor works on a `LorebookSpec`,
// and only fields the sheet actually carries round-trip (`score_match` keeps
// BM25 k/b/tk; `vector`/`compressed*` are dropped here on purpose).

import type { CharacterEntry, LorebookSpec } from "../../../api/entities";
import { displayName } from "../../../collections/identity";

/** A new description entry (Lit `blankDescription`). */
export function blankDescription(): LorebookSpec {
  return {
    enabled: true,
    description: "",
    on_turn_count: 1,
    match: { keyword: { list: [], fuzzy: false } },
    scope: { chat: true, active_party: true },
  };
}

/** A new notes entry (Lit `blankNotes`; default keyword is `{{self}}`). */
export function blankNotes(_name = ""): LorebookSpec {
  return {
    enabled: true,
    description: "",
    transient: true,
    match: { keyword: { list: ["{{self}}"], fuzzy: true } },
    scope: { chat: true, active_party: false },
  };
}

/** Editor shape (LorebookSpec) -> sheet entry (content + flat trigger fields). */
export function specToEntry(spec: LorebookSpec): CharacterEntry {
  const {
    description,
    match,
    compressed: _compressed,
    compressed_at: _compressedAt,
    compressed_model: _compressedModel,
    ...rest
  } = spec;
  const score = match?.score_match?.BM25;
  return {
    ...rest,
    content: description ?? "",
    match_turns: match?.match_turns,
    match_token_window: match?.match_token_window,
    keyword: match?.keyword,
    score_match:
      score && (score.k !== undefined || score.b !== undefined || score.tk !== undefined)
        ? { k: score.k, b: score.b, tk: score.tk }
        : undefined,
  };
}

/** Sheet entry -> editor shape; null when the entry is absent. */
export function entryToSpec(entry: CharacterEntry | null | undefined): LorebookSpec | null {
  if (!entry) return null;
  const { content, match_turns, match_token_window, keyword, score_match, ...rest } = entry;
  return {
    ...rest,
    description: content ?? "",
    match: {
      match_turns,
      match_token_window,
      keyword: keyword ?? { list: [] },
      score_match: score_match
        ? { BM25: { k: score_match.k, b: score_match.b, tk: score_match.tk } }
        : undefined,
    },
  };
}

/**
 * The notes keyword default: an empty list or a single `{{self}}`/current-name
 * keyword normalizes back to `{{self}}` before saving, so a renamed sheet keeps
 * matching itself. A custom list is preserved.
 */
export function normalizeNotesEntry(entry: CharacterEntry, sheetName: string): CharacterEntry {
  const spec = entryToSpec(entry) ?? blankNotes(sheetName);
  const keyword = spec.match?.keyword;
  const list = keyword?.list ?? [];
  const currentDefault = displayName(sheetName).toLowerCase();
  const usesDefault =
    list.length === 0 ||
    (list.length === 1 &&
      (list[0] === "{{self}}" || list[0].toLowerCase() === currentDefault));
  if (!usesDefault) return specToEntry(spec);
  return specToEntry({
    ...spec,
    match: {
      ...spec.match,
      keyword: {
        ...keyword,
        list: ["{{self}}"],
        fuzzy: keyword?.fuzzy ?? true,
      },
    },
  });
}
