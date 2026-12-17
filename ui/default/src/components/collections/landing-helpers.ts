import type { ChatCreateRequestStrict } from '@/contracts/wire.generated';
import { isPlainObject } from './collection-helpers';

// Pure helpers for the Landing view's new-chat panel: scenario greeting
// extraction, injected greeting picker options, and the create payload
// (including the optional greeting_index supported by the server contract).

export interface GreetingOption {
  label: string;
  value: number;
}

export interface LandingCreateInput {
  name: string;
  universeId: string;
  scenario: string;
  connectionId: string;
  promptbookRefs: readonly string[];
  lorebookRefs?: readonly string[];
  greetingIndex?: number | null;
}

/** Read a scenario's greeting texts from the card data shape. */
export function scenarioGreetings(scenario: unknown): string[] {
  if (!isPlainObject(scenario)) return [];
  const raw = scenario.greetings;
  return Array.isArray(raw) ? raw.map((entry) => (typeof entry === 'string' ? entry : '')) : [];
}

function greetingPreview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 48 ? `${flat.slice(0, 45)}...` : flat;
}

/** Build Select options for a scenario's greetings (1-based labels). */
export function buildGreetingOptions(greetings: readonly string[]): GreetingOption[] {
  return greetings.map((text, index) => {
    const preview = greetingPreview(text);
    return {
      label: preview.length > 0 ? `Greeting ${index + 1}: ${preview}` : `Greeting ${index + 1}`,
      value: index,
    };
  });
}

/** Normalize a chosen greeting index against the available greetings count. */
export function clampGreetingIndex(index: number | null | undefined, count: number): number {
  if (typeof index !== 'number' || !Number.isInteger(index)) return 0;
  if (count <= 0) return 0;
  if (index < 0 || index >= count) return 0;
  return index;
}

export interface LandingConnectionPreselectInput {
  connections: readonly { id: string }[];
  profileDefaultId?: string | null;
  lastUsedId?: string | null;
}

/**
 * New-chat connection preselection order: profile Normal chat role default,
 * else single connection, else last used chat connection, else first chat
 * connection (empty when none). The explicit choice is posted on chat create.
 */
export function preselectLandingConnection(input: LandingConnectionPreselectInput): string {
  const ids = input.connections.map((connection) => connection.id);
  const pick = (value: string | null | undefined): string => {
    const id = typeof value === 'string' ? value.trim() : '';
    return id.length > 0 && ids.includes(id) ? id : '';
  };
  const fromDefault = pick(input.profileDefaultId);
  if (fromDefault) return fromDefault;
  if (ids.length === 1) return ids[0] ?? '';
  const fromLast = pick(input.lastUsedId);
  if (fromLast) return fromLast;
  return ids[0] ?? '';
}

/**
 * Build the strict create payload. `greeting_index` is sent only when a
 * scenario is selected and the index is a non-negative integer (default 0).
 */
export function buildChatCreatePayload(input: LandingCreateInput): ChatCreateRequestStrict {
  const payload: ChatCreateRequestStrict = {
    name: input.name,
    universe_id: input.universeId,
    scenario: input.scenario,
    connection_id: input.connectionId,
    promptbook_refs: [...input.promptbookRefs],
  };
  if (input.lorebookRefs && input.lorebookRefs.length > 0) {
    payload.lorebook_refs = [...input.lorebookRefs];
  }
  if (
    input.scenario &&
    typeof input.greetingIndex === 'number' &&
    Number.isInteger(input.greetingIndex) &&
    input.greetingIndex >= 0
  ) {
    payload.greeting_index = input.greetingIndex;
  }
  return payload;
}
