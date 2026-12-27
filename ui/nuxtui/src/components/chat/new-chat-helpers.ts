// Pure helpers for the New chat (`chats.new`) and Change scenario dialogs:
// scenario/greeting extraction and options, the scenario switch effect, greeting index clamping, connection preselection,
// and the strict create payload with the client default name.
import { scenarioLabel } from '@/stores/chat-list-core';
import type { ChatCreateRequestStrict } from '@/contracts/wire.generated';

export const DEFAULT_CHAT_NAME = 'Untitled chat';

export interface SelectOption<Value extends string | number = string> {
  label: string;
  value: Value;
}

/** "1 scenario", "3 scenarios"; empty for none. */
export function countLabel(count: number, noun: string): string {
  if (count === 0) return '';
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * The persona a new chat starts with: the one of the profile, else the one the
 * last chat was made with, else none. A character that is gone is passed over.
 */
export function defaultPersonaId(
  profileId: unknown,
  lastId: string | null,
  characters: readonly { id: string }[],
): string {
  return (
    [profileId, lastId].find(
      (id): id is string => typeof id === 'string' && characters.some((sheet) => sheet.id === id),
    ) ?? ''
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read a scenario's greeting texts from the card data shape. */
export function scenarioGreetings(scenario: unknown): string[] {
  if (!isPlainObject(scenario)) return [];
  const raw = scenario.greetings;
  return Array.isArray(raw) ? raw.map((entry) => (typeof entry === 'string' ? entry : '')) : [];
}

/** Unique non-empty scenario names from a universe card's `data.scenarios`. */
export function uniqueScenarioNames(scenarios: unknown): string[] {
  if (!Array.isArray(scenarios)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const scenario of scenarios) {
    if (!isPlainObject(scenario)) continue;
    const name = scenario.name;
    if (typeof name !== 'string' || name.trim().length === 0 || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

// Reka Select/Combobox forbid an empty-string item value; selects use a
// non-empty sentinel for "No scenario" and map it to `''` in requests.
export const NO_SCENARIO_VALUE = '__no_scenario__';

/** Select options for a card's scenarios, led by "No scenario". */
export function buildScenarioOptions(scenarios: unknown): SelectOption[] {
  return [
    { label: 'No scenario', value: NO_SCENARIO_VALUE },
    ...uniqueScenarioNames(scenarios).map((name) => ({ label: scenarioLabel(name), value: name })),
  ];
}

/** What a scenario switch does to the chat log (server `PatchSettings` rules). */
export type ScenarioSwitchEffect = 'none' | 'open' | 'replace' | 'append';

/**
 * Predict the row effect of switching scenario: nothing without a greeting, an
 * opening row in an empty log, a replaced tail greeting, else a new turn.
 */
export function scenarioSwitchEffect(
  rows: readonly { position: number; id: string; origin?: string }[],
  hasGreeting: boolean,
): ScenarioSwitchEffect {
  if (!hasGreeting) return 'none';
  let tail = rows[0];
  if (!tail) return 'open';
  for (const row of rows) {
    if (row.position > tail.position || (row.position === tail.position && row.id > tail.id)) {
      tail = row;
    }
  }
  return tail.origin === 'greeting' ? 'replace' : 'append';
}

/**
 * Clamp a chosen greeting index into `[0, count - 1]`. Non-integer/invalid
 * inputs and empty lists resolve to `0`; out-of-range integers clamp to the
 * nearest bound.
 */
export function clampGreetingIndex(index: number | null | undefined, count: number): number {
  if (typeof index !== 'number' || !Number.isInteger(index)) return 0;
  if (count <= 0) return 0;
  if (index < 0) return 0;
  if (index >= count) return count - 1;
  return index;
}

/** Free tags that recommend a universe for a kind of chat. They never bar one. */
const STYLE_TAGS: Record<NewChatType, string> = { story: 'narrative', party: 'free-form party' };

export type NewChatType = 'story' | 'party';

/** The universes tagged for this kind of chat first, otherwise in the given order. */
export function recommendedFirst<T extends { tags?: string[] | null }>(cards: readonly T[], type: NewChatType): T[] {
  const fits = (card: T): boolean => card.tags?.some((tag) => tag.toLowerCase() === STYLE_TAGS[type]) === true;
  return [...cards.filter(fits), ...cards.filter((card) => !fits(card))];
}

export interface NewChatPayloadInput {
  /** Absent makes a story. */
  type?: NewChatType;
  name: string;
  universeId: string;
  scenario?: string | null;
  /** Character the user plays: '' for none, null leaves it to the profile. */
  personaId?: string | null;
  connectionId: string;
  promptbookRefs: readonly string[];
  lorebookRefs?: readonly string[];
  greetingIndex?: number | null;
  greetings?: readonly string[];
  /** Library characters that join the party. */
  characterIds?: readonly string[];
  /** Keys of bundled universe characters that join the party. */
  universeCharacters?: readonly string[];
  universeLorebook?: boolean;
}

/**
 * Build the strict create payload. Blank/whitespace names resolve to the
 * client default `Untitled chat` (the server rejects blank names).
 * `lorebook_refs` is sent only when selected; `greeting_index` only when a
 * scenario is selected and it has greetings, clamped into the greeting range.
 * The universe choices are always sent, so the default of the card never
 * overrides what the dialog showed.
 */
export function buildNewChatPayload(input: NewChatPayloadInput): ChatCreateRequestStrict {
  const scenario = typeof input.scenario === 'string' ? input.scenario : '';
  const payload: ChatCreateRequestStrict = {
    name: input.name.trim() || DEFAULT_CHAT_NAME,
    universe_id: input.universeId,
    scenario,
    connection_id: input.connectionId,
    promptbook_refs: [...input.promptbookRefs],
    universe_characters: [...(input.universeCharacters ?? [])],
    universe_lorebook: input.universeLorebook ?? true,
  };
  if (input.type === 'party') payload.type = 'party';
  if (typeof input.personaId === 'string') payload.user_character_id = input.personaId;
  if (input.characterIds && input.characterIds.length > 0) {
    payload.party_character_ids = [...input.characterIds];
  }
  if (input.lorebookRefs && input.lorebookRefs.length > 0) {
    payload.lorebook_refs = [...input.lorebookRefs];
  }
  const greetings = input.greetings ?? [];
  if (scenario.length > 0 && greetings.length > 0) {
    payload.greeting_index = clampGreetingIndex(input.greetingIndex, greetings.length);
  }
  return payload;
}
