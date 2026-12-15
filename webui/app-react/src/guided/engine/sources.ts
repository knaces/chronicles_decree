// Guided source builders (ui-collections-guided.md 5.7). Pure functions ported
// from the Lit `state/guided-scenario.ts`: the client applies the lore/cast
// toggles and samples the examples, so preview and generation send exactly the
// same reference block. No DOM, no Lit, no transport.

import type {
  GuidedGreetingSource,
  GuidedScenarioSource,
  GuidedScenarioUniverse,
  LorebookSpec,
  UniverseCard,
  UniverseCharacterCard,
  UniverseScenario,
} from "../../api/entities";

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
  scenarios: readonly UniverseScenario[],
  limit = GUIDED_EXAMPLE_LIMIT,
  random: () => number = Math.random,
): UniverseScenario[] {
  const pool = scenarios.map(cloneScenario);
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const current = pool[index];
    const target = pool[swap];
    if (current === undefined || target === undefined) continue;
    pool[index] = target;
    pool[swap] = current;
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

/** The card-level context both builders send; one copy, never duplicated. */
function scenarioUniverse(card: UniverseCard): GuidedScenarioUniverse {
  return {
    name: card.name ?? "",
    note: card.note ?? "",
    tags: [...(card.tags ?? [])],
    example: card.example ?? "",
    party_example: card.party_example ?? "",
    instructions: (card.instructions ?? []).map((item) => ({ ...item })),
    post_instructions: (card.post_instructions ?? []).map((item) => ({ ...item })),
  };
}

function copyCharacter(character: UniverseCharacterCard): UniverseCharacterCard {
  return {
    ...character,
    tags: [...(character.tags ?? [])],
    description: { ...character.description },
    notes: { ...character.notes },
    entries: { ...(character.entries ?? {}) },
    config: { ...(character.config ?? {}) },
  };
}

function loreOf(card: UniverseCard): Record<string, LorebookSpec> | undefined {
  const lore = card.lorebook ?? {};
  return Object.keys(lore).length > 0 ? { ...lore } : undefined;
}

function charactersOf(card: UniverseCard): UniverseCharacterCard[] | undefined {
  return (card.characters?.length ?? 0) > 0
    ? (card.characters ?? []).map(copyCharacter)
    : undefined;
}

/** Builds the exact reference block sent for one scenario draft. */
export function buildScenarioSource(
  card: UniverseCard,
  options: {
    includeLore: boolean;
    includeCharacters: boolean;
    examples: readonly UniverseScenario[];
  },
): GuidedScenarioSource {
  const source: GuidedScenarioSource = {
    universe: scenarioUniverse(card),
    examples: options.examples.slice(0, GUIDED_EXAMPLE_LIMIT).map(cloneScenario),
    taken_names: guidedTakenNames(card),
    include_lore: options.includeLore,
    include_characters: options.includeCharacters,
  };
  if (options.includeLore) {
    const lore = loreOf(card);
    if (lore !== undefined) source.lore = lore;
  }
  if (options.includeCharacters) {
    const characters = charactersOf(card);
    if (characters !== undefined) source.characters = characters;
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
    existing?: readonly string[];
  },
): GuidedGreetingSource {
  const source: GuidedGreetingSource = {
    universe: scenarioUniverse(card),
    scenario: cloneScenario(scenario),
    existing: [...(options.existing ?? scenario.first_messages ?? [])],
    include_lore: options.includeLore,
    include_characters: options.includeCharacters,
  };
  if (options.includeLore) {
    const lore = loreOf(card);
    if (lore !== undefined) source.lore = lore;
  }
  if (options.includeCharacters) {
    const characters = charactersOf(card);
    if (characters !== undefined) source.characters = characters;
  }
  return source;
}
