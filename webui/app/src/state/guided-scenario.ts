// Pure helpers for the guided scenario draft (G.Add).
import type {
  GuidedGreetingSource,
  GuidedScenarioSource,
  GuidedScenarioUniverse,
  UniverseCard,
  UniverseScenario,
} from "../api/types";
import { formatCount } from "./format";

/** Existing scenarios included as style references. */
export const GUIDED_EXAMPLE_LIMIT = 3;

export function cloneScenario(scenario: UniverseScenario): UniverseScenario {
  return {
    ...scenario,
    first_messages: [...(scenario.first_messages ?? [])],
  };
}

/** Samples up to `limit` full scenarios once per dialog open. */
export function sampleScenarios(
  scenarios: UniverseScenario[],
  limit = GUIDED_EXAMPLE_LIMIT,
  random: () => number = Math.random,
): UniverseScenario[] {
  const pool = scenarios.map(cloneScenario);
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [pool[index], pool[swap]] = [pool[swap], pool[index]];
  }
  return pool.slice(0, Math.max(0, Math.min(limit, pool.length)));
}

/** Every instruction, post-instruction, and scenario name on the card. */
export function guidedTakenNames(card: UniverseCard): string[] {
  const names: string[] = [];
  for (const item of card.instructions ?? []) {
    if (item.name?.trim()) names.push(item.name.trim());
  }
  for (const item of card.post_instructions ?? []) {
    if (item.name?.trim()) names.push(item.name.trim());
  }
  for (const item of card.scenarios ?? []) {
    if (item.name?.trim()) names.push(item.name.trim());
  }
  return names;
}

/** Builds the exact reference block sent for one scenario draft. */
export function buildScenarioSource(
  card: UniverseCard,
  options: {
    includeLore: boolean;
    includeCharacters: boolean;
    examples: UniverseScenario[];
  },
): GuidedScenarioSource {
  const universe: GuidedScenarioUniverse = {
    name: card.name ?? "",
    note: card.note ?? "",
    tags: [...(card.tags ?? [])],
    example: card.example ?? "",
    party_example: card.party_example ?? "",
    instructions: (card.instructions ?? []).map((item) => ({ ...item })),
    post_instructions: (card.post_instructions ?? []).map((item) => ({ ...item })),
  };
  const source: GuidedScenarioSource = {
    universe,
    examples: options.examples.slice(0, GUIDED_EXAMPLE_LIMIT).map(cloneScenario),
    taken_names: guidedTakenNames(card),
    include_lore: options.includeLore,
    include_characters: options.includeCharacters,
  };
  const lore = card.lorebook ?? {};
  if (options.includeLore && Object.keys(lore).length > 0) {
    source.lore = { ...lore };
  }
  if (options.includeCharacters && (card.characters?.length ?? 0) > 0) {
    source.characters = (card.characters ?? []).map((character) => ({
      ...character,
      tags: [...(character.tags ?? [])],
      description: { ...character.description },
      notes: { ...character.notes },
      entries: { ...(character.entries ?? {}) },
      config: { ...(character.config ?? {}) },
    }));
  }
  return source;
}

/** Builds the exact reference block sent for one greeting set. */
export function buildGreetingSource(
  card: UniverseCard,
  scenario: UniverseScenario,
  options: {
    includeLore: boolean;
    includeCharacters: boolean;
    existing?: string[];
  },
): GuidedGreetingSource {
  const source: GuidedGreetingSource = {
    universe: {
      name: card.name ?? "",
      note: card.note ?? "",
      tags: [...(card.tags ?? [])],
      example: card.example ?? "",
      party_example: card.party_example ?? "",
      instructions: (card.instructions ?? []).map((item) => ({ ...item })),
      post_instructions: (card.post_instructions ?? []).map((item) => ({ ...item })),
    },
    scenario: cloneScenario(scenario),
    existing: [...(options.existing ?? scenario.first_messages ?? [])],
    include_lore: options.includeLore,
    include_characters: options.includeCharacters,
  };
  const lore = card.lorebook ?? {};
  if (options.includeLore && Object.keys(lore).length > 0) {
    source.lore = { ...lore };
  }
  if (options.includeCharacters && (card.characters?.length ?? 0) > 0) {
    source.characters = (card.characters ?? []).map((character) => ({
      ...character,
      tags: [...(character.tags ?? [])],
      description: { ...character.description },
      notes: { ...character.notes },
      entries: { ...(character.entries ?? {}) },
      config: { ...(character.config ?? {}) },
    }));
  }
  return source;
}

/** Rejects an empty or duplicate scenario name before adding it to the card. */
export function scenarioNameError(card: UniverseCard, name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "scenario name is required";
  if (guidedTakenNames(card).includes(trimmed)) {
    return `scenario name "${trimmed}" is already used in this universe`;
  }
  return null;
}

/**
 * True when the payload plus the selected connection's configured output cap
 * fits the window. The cap comes from the preview response (the connection's
 * `params.chat.max_tokens`/`max_completion_tokens`); 0 means the connection
 * leaves the cap to the provider, so only a payload with no room at all is
 * rejected.
 */
export function fitsGuidedContext(
  tokens: number,
  contextSize: number,
  outputCap = 0,
): boolean {
  if (contextSize <= 0) return true;
  if (outputCap > 0) return tokens + outputCap <= contextSize;
  return tokens < contextSize;
}

/** One guard label; the cap comes from the server, never a local reserve. */
export function guidedFitWarning(outputCap: number): string {
  if (outputCap > 0) {
    return `payload + ${formatCount(outputCap)} output exceeds the window`;
  }
  return "payload leaves no room for the provider-owned output cap in this window";
}
