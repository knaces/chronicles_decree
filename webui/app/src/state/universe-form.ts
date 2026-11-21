import { errorMessage } from "../api/errors";
import type {
  Character,
  InstructionSet,
  UniverseCard,
  UniverseCharacterCard,
  UniverseScenario,
} from "../api/types";

// Universe editor helpers: JSON array parsing and cross-section name
// validation used by the structured form / advanced JSON modes.

/** A new empty instruction rule. */
export function blankInstruction(): InstructionSet {
  return { name: "", note: "", instructions: "", default_toggle: false, required: false };
}

/** A new empty scenario. */
export function blankScenario(): UniverseScenario {
  return { name: "", note: "", instruction: "", post_instruction: "", first_messages: [] };
}

/** Deep-enough copy for the editor draft (arrays and maps are new). */
export function cloneCard(card: UniverseCard | null): UniverseCard | null {
  if (!card) return null;
  return {
    ...card,
    tags: [...(card.tags ?? [])],
    images: (card.images ?? []).map((image) => ({
      ...image,
      tags: [...(image.tags ?? [])],
    })),
    instructions: (card.instructions ?? []).map((i) => ({ ...i })),
    post_instructions: (card.post_instructions ?? []).map((i) => ({ ...i })),
    scenarios: (card.scenarios ?? []).map((s) => ({
      ...s,
      first_messages: [...(s.first_messages ?? [])],
    })),
    lorebook: { ...(card.lorebook ?? {}) },
    characters: (card.characters ?? []).map((character) => ({
      ...character,
      tags: [...(character.tags ?? [])],
      entries: { ...(character.entries ?? {}) },
      description: { ...character.description },
      notes: { ...character.notes },
    })),
  };
}

/**
 * Folder card -> sheet-shaped draft for <character-editor>. The editor works
 * on the global sheet shape; a card has no database id or gallery, so those
 * stay empty and the Images section is hidden.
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
 * Sheet payload -> card body. Server-owned fields (key, identity code,
 * images, source) are dropped; the universe folder owns them.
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

/**
 * Rewrites <<< ... >>> text blocks into JSON string literals. Mirrors
 * jsonc.Expand: delimiters inside quoted strings and comments stay
 * literal, and the first >>> terminates a block.
 */
export function expandDelimiters(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (text.startsWith("<<<", i)) {
      const end = text.indexOf(">>>", i + 3);
      if (end < 0) throw new Error("unterminated <<< delimiter");
      out += JSON.stringify(text.slice(i + 3, end));
      i = end + 2; // the loop increment moves past the closing >>>
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i + 1 < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i++;
      }
      i++; // skip the closing '/'
      continue;
    }
    out += c;
  }
  return out;
}

export function parseJsonArray(text: string, label: string): unknown[] {
  if (!text.trim()) return [];
  let expanded: string;
  try {
    expanded = expandDelimiters(text);
  } catch (err) {
    throw new Error(`${label}: ${errorMessage(err)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(expanded);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
  if (!Array.isArray(value)) {
    throw new Error(`${label}: expected a JSON array`);
  }
  return value;
}

/** Rejects empty and duplicate names across all three arrays. */
export function validateCardNames(
  instructions: { name?: string }[],
  postInstructions: { name?: string }[],
  scenarios: { name?: string }[],
): string | null {
  const seen = new Map<string, string>();
  const groups: [string, { name?: string }[]][] = [
    ["instruction", instructions],
    ["post instruction", postInstructions],
    ["scenario", scenarios],
  ];
  for (const [label, list] of groups) {
    for (const item of list) {
      const name = (item.name ?? "").trim();
      if (!name) return `${label} name is required`;
      const previous = seen.get(name);
      if (previous) {
        return `duplicate name "${name}" (${previous} and ${label})`;
      }
      seen.set(name, label);
    }
  }
  return null;
}
