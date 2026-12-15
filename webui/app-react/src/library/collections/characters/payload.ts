// Character sheet draft contract (ui-collections-guided.md 6.7, Lit
// `character-editor.ts` + `state/universe-form.ts`). Pure: blank create value,
// deep-enough clone, card <-> sheet mapping, the save body (notes keyword
// normalized), and validation. Server-owned identity fields are never sent.

import type {
  Character,
  CharacterEntry,
  CharacterInput,
  UniverseCharacterCard,
} from "../../../api/entities";
import {
  blankDescription,
  blankNotes,
  normalizeNotesEntry,
  specToEntry,
} from "./entry-adapters";

/** A create vs stored-sheet validation switch. */
export interface CharacterDraftOptions {
  existing: boolean;
}

/** A blank create draft; `id: 0` is local-only and never sent. */
export function blankCharacter(): Character {
  return {
    id: 0,
    name: "",
    note: "",
    created_by: "",
    version: "",
    persona: false,
    personality: "",
    example: "",
    description: specToEntry(blankDescription()),
    notes: specToEntry(blankNotes()),
    entries: {},
    images: [],
    tags: [],
    config: {},
  };
}

/** Deep-enough copy for the editor draft; maps/arrays are new. */
export function cloneCharacter(character: Character): Character {
  return {
    ...character,
    tags: [...(character.tags ?? [])],
    images: (character.images ?? []).map((image) => ({
      ...image,
      tags: [...(image.tags ?? [])],
    })),
    entries: { ...(character.entries ?? {}) },
    description: { ...character.description },
    notes: { ...character.notes },
    config: { ...(character.config ?? {}) },
  };
}

/** The conditional character token: the integer `updated_at` revision. */
export function characterToken(character: Character): string {
  if (typeof character.updated_at === "number" && Number.isFinite(character.updated_at)) {
    return String(character.updated_at);
  }
  if (typeof character.updated_at_token === "string" && character.updated_at_token !== "") {
    return character.updated_at_token;
  }
  return "";
}

/** The one save body; identity fields and timestamps stay server-owned. */
export function characterSavePayload(character: Character): CharacterInput {
  const notes: CharacterEntry = normalizeNotesEntry(character.notes, character.name);
  return {
    name: character.name.trim(),
    note: character.note ?? "",
    created_by: character.created_by ?? "",
    version: character.version ?? "",
    persona: character.persona === true,
    personality: character.personality ?? "",
    example: character.example ?? "",
    description: character.description,
    notes,
    entries: character.entries ?? {},
    images: character.images ?? [],
    tags: [...(character.tags ?? [])],
    config: character.config ?? {},
  };
}

/**
 * Folder card -> sheet-shaped draft for the embedded editor. A card has no
 * database id or gallery, so those stay empty and the Images section is hidden.
 */
export function cardToEditorSheet(card: UniverseCharacterCard): Character {
  return {
    id: 0,
    name: card.name,
    note: card.note ?? "",
    created_by: card.created_by ?? "",
    version: card.version ?? "",
    tags: [...(card.tags ?? [])],
    persona: card.persona === true,
    personality: card.personality ?? "",
    example: card.example ?? "",
    description: card.description ?? { content: "" },
    notes: card.notes ?? { content: "" },
    entries: { ...(card.entries ?? {}) },
    config: { ...(card.config ?? {}) },
  };
}

/**
 * Sheet payload -> card body. Server-owned fields (key, identity code, images,
 * source) are dropped; the universe folder owns them.
 */
export function editorSheetToCard(
  sheet: Partial<Character> & { name: string },
): UniverseCharacterCard {
  return {
    key: "",
    name: sheet.name.trim(),
    note: sheet.note ?? "",
    created_by: sheet.created_by ?? "",
    version: sheet.version ?? "",
    tags: [...(sheet.tags ?? [])],
    persona: sheet.persona === true,
    personality: sheet.personality ?? "",
    example: sheet.example ?? "",
    description: sheet.description ?? { content: "" },
    notes: sheet.notes ?? { content: "" },
    entries: { ...(sheet.entries ?? {}) },
    config: { ...(sheet.config ?? {}) },
  };
}

/** Non-null field errors block the write; `""` is a sheet-level message. */
export function validateCharacterDraft(
  value: unknown,
  opts: CharacterDraftOptions,
): Record<string, string> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { "": "the character draft is missing" };
  }
  const character = value as Character;
  const errors: Record<string, string> = {};
  if (character.name.trim() === "") {
    errors.name = opts.existing ? "the character has no stored name" : "character name is required";
  }
  for (const [entryName, spec] of Object.entries(character.entries ?? {})) {
    if (!spec.description?.trim()) {
      errors[`entries.${entryName}.description`] = `extra lore ${entryName}: description is required`;
    }
    if (spec.probability !== undefined && (spec.probability < 0 || spec.probability > 100)) {
      errors[`entries.${entryName}.probability`] = `extra lore ${entryName}: probability must be 0..100`;
    }
  }
  return Object.keys(errors).length > 0 ? errors : null;
}
