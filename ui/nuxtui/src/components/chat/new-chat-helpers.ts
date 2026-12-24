// Pure helpers for the New chat (`chats.new`) and Change scenario dialogs:
// scenario/greeting extraction and options, the scenario switch effect, greeting index clamping, connection preselection,
// and the strict create payload with the client default name.
import type { ChatCreateRequestStrict } from '@/contracts/wire.generated';

export const DEFAULT_CHAT_NAME = 'Untitled chat';

export interface SelectOption<Value extends string | number = string> {
  label: string;
  value: Value;
}

export type GreetingOption = SelectOption<number>;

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
    ...uniqueScenarioNames(scenarios).map((name) => ({ label: name, value: name })),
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

function greetingPreview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 48 ? `${flat.slice(0, 45)}...` : flat;
}

/** Build select options for a scenario's greetings (1-based labels). */
export function buildGreetingOptions(greetings: readonly string[]): GreetingOption[] {
  return greetings.map((text, index) => {
    const preview = greetingPreview(text);
    return {
      label: preview.length > 0 ? `Greeting ${index + 1}: ${preview}` : `Greeting ${index + 1}`,
      value: index,
    };
  });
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

export interface NewChatConnectionInput {
  id: string;
  type?: string;
}

export interface PreselectConnectionInput {
  connections: readonly NewChatConnectionInput[];
  profileDefaultId?: string | null;
}

/**
 * New-chat connection preselection: the trimmed profile Normal chat role
 * default only when it names a loaded chat connection. Empty when missing,
 * invalid, or non-chat; never falls back to a first/single connection.
 */
export function preselectConnection(input: PreselectConnectionInput): string {
  const id = typeof input.profileDefaultId === 'string' ? input.profileDefaultId.trim() : '';
  if (id.length === 0) return '';
  const match = input.connections.find((connection) => connection.id === id);
  if (!match) return '';
  if (match.type !== undefined && match.type !== 'chat') return '';
  return id;
}

export interface NewChatPayloadInput {
  name: string;
  universeId: string;
  scenario?: string | null;
  connectionId: string;
  promptbookRefs: readonly string[];
  lorebookRefs?: readonly string[];
  greetingIndex?: number | null;
  greetings?: readonly string[];
}

/**
 * Build the strict create payload. Blank/whitespace names resolve to the
 * client default `Untitled chat` (the server rejects blank names).
 * `lorebook_refs` is sent only when selected; `greeting_index` only when a
 * scenario is selected and it has greetings, clamped into the greeting range.
 */
export function buildNewChatPayload(input: NewChatPayloadInput): ChatCreateRequestStrict {
  const scenario = typeof input.scenario === 'string' ? input.scenario : '';
  const payload: ChatCreateRequestStrict = {
    name: input.name.trim() || DEFAULT_CHAT_NAME,
    universe_id: input.universeId,
    scenario,
    connection_id: input.connectionId,
    promptbook_refs: [...input.promptbookRefs],
  };
  if (input.lorebookRefs && input.lorebookRefs.length > 0) {
    payload.lorebook_refs = [...input.lorebookRefs];
  }
  const greetings = input.greetings ?? [];
  if (scenario.length > 0 && greetings.length > 0) {
    payload.greeting_index = clampGreetingIndex(input.greetingIndex, greetings.length);
  }
  return payload;
}
