// Universe card draft contract (ui-collections-guided.md 6.7, Lit
// `state/universe-form.ts` + `universe-editor.ts`). Pure: no React, no store,
// no transport. The blank shapes, the deep-enough clone, `parseJsonArray`
// semantics (`<<< >>>` blocks and comments), and `validateCardNames` are copied
// from the Lit owners verbatim; the card save payload keeps `characters` out of
// the body exactly as the Lit library does.

import type {
  InstructionSet,
  UniverseCard,
  UniverseCharacterCard,
  UniverseScenario,
} from "../../../api/entities";
import { allScopes } from "./scope";

/** A new empty instruction rule (Lit `blankInstruction`). */
export function blankInstruction(): InstructionSet {
  return { name: "", note: "", instructions: "", default_toggle: false, required: false };
}

/** A new empty scenario (Lit `blankScenario`). */
export function blankScenario(): UniverseScenario {
  return { name: "", note: "", instruction: "", post_instruction: "", first_messages: [] };
}

/** The create draft (Lit `blankUniverse`). */
export function blankUniverseCard(): UniverseCard {
  return { name: "", note: "", instructions: [], post_instructions: [], scenarios: [] };
}

/** A new rule starts on every generation surface. */
export function blankInstructionSet(): InstructionSet {
  return { ...blankInstruction(), scope: allScopes() };
}

/** A new scenario starts on every generation surface. */
export function blankScenarioSet(): UniverseScenario {
  return { ...blankScenario(), scope: allScopes() };
}

/** Deep-enough copy for the editor draft; arrays and maps are new. */
export function cloneCard(card: UniverseCard | null | undefined): UniverseCard | null {
  if (!card) return null;
  return {
    ...card,
    tags: [...(card.tags ?? [])],
    images: (card.images ?? []).map((image) => ({
      ...image,
      tags: [...(image.tags ?? [])],
    })),
    instructions: (card.instructions ?? []).map((item) => ({ ...item })),
    post_instructions: (card.post_instructions ?? []).map((item) => ({ ...item })),
    scenarios: (card.scenarios ?? []).map((item) => ({
      ...item,
      first_messages: [...(item.first_messages ?? [])],
    })),
    lorebook: { ...(card.lorebook ?? {}) },
    characters: (card.characters ?? []).map(cloneCharacterCard),
  };
}

/** One cast card copy (tags, entries, description/notes objects are new). */
export function cloneCharacterCard(card: UniverseCharacterCard): UniverseCharacterCard {
  return {
    ...card,
    tags: [...(card.tags ?? [])],
    entries: { ...(card.entries ?? {}) },
    description: { ...card.description },
    notes: { ...card.notes },
  };
}

/** Immutable move; an out-of-range target returns a copy of the same list. */
export function moveItem<T>(items: readonly T[], index: number, delta: number): T[] {
  const next = [...items];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Immutable remove by index. */
export function removeItem<T>(items: readonly T[], index: number): T[] {
  return items.filter((_, current) => current !== index);
}

/**
 * Rewrites `<<< ... >>>` text blocks into JSON string literals. Mirrors
 * `jsonc.Expand`: delimiters inside quoted strings and comments stay literal,
 * and the first `>>>` terminates a block.
 */
export function expandDelimiters(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (text.startsWith("<<<", index)) {
      const end = text.indexOf(">>>", index + 3);
      if (end < 0) throw new Error("unterminated <<< delimiter");
      out += JSON.stringify(text.slice(index + 3, end));
      index = end + 2;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      out += "\n";
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index + 1 < text.length && !(text[index] === "*" && text[index + 1] === "/")) {
        if (text[index] === "\n") out += "\n";
        index += 1;
      }
      index += 1;
      continue;
    }
    out += char;
  }
  return out;
}

/** Parses one raw card array; empty text is an empty array. */
export function parseJsonArray(text: string, label: string): unknown[] {
  if (!text.trim()) return [];
  let expanded: string;
  try {
    expanded = expandDelimiters(text);
  } catch (error) {
    throw new Error(`${label}: ${errorMessage(error)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(expanded);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
  if (!Array.isArray(value)) throw new Error(`${label}: expected a JSON array`);
  return value;
}

/** The three raw arrays the General JSON mode edits. */
export interface CardJsonText {
  instructions: string;
  post_instructions: string;
  scenarios: string;
}

/** Seeds the JSON textareas from the structured card. */
export function serializeCardJson(card: UniverseCard): CardJsonText {
  return {
    instructions: JSON.stringify(card.instructions ?? [], null, 2),
    post_instructions: JSON.stringify(card.post_instructions ?? [], null, 2),
    scenarios: JSON.stringify(card.scenarios ?? [], null, 2),
  };
}

/** Parses all three arrays in one go; a failure names the failing array. */
export function parseCardJson(texts: CardJsonText): {
  instructions: InstructionSet[];
  post_instructions: InstructionSet[];
  scenarios: UniverseScenario[];
} {
  return {
    instructions: parseJsonArray(texts.instructions, "instructions JSON") as InstructionSet[],
    post_instructions: parseJsonArray(
      texts.post_instructions,
      "post instructions JSON",
    ) as InstructionSet[],
    scenarios: parseJsonArray(texts.scenarios, "scenarios JSON") as UniverseScenario[],
  };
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
      if (previous) return `duplicate name "${name}" (${previous} and ${label})`;
      seen.set(name, label);
    }
  }
  return null;
}

/**
 * The one save body: a trimmed display name and no `characters`, `updated_at`,
 * or `updated_at_token`. The server owns the prefix and the envelope token.
 */
export function cardSavePayload(card: UniverseCard): UniverseCard {
  const { characters: _characters, updated_at: _updated, ...rest } = card;
  return { ...rest, name: rest.name.trim() };
}

/** A message for a caught value; never an empty string. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return "Something went wrong.";
}

/** Locale integer; used by row meta and counts. */
export function formatCount(value: number): string {
  return (Number.isFinite(value) ? value : 0).toLocaleString();
}
