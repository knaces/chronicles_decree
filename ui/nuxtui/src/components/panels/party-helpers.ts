// Pure party panel model: draft conversion from server observables, strict
// PUT body construction, chat party-settings patch/clear planning, trigger
// grammar parsing/validation (UX-only; the server is authoritative),
// toggle/override validation, dirty diffs, and select option helpers. No
// stores/DOM/network access here so the logic is testable in Node.
import { WORLD_DEFAULT_TRIGGERS, WORLD_ID, WORLD_SETTINGS } from '@/shared/party-run';
import { readWordOrder } from '@/composables/entry-form';
import type { LoreWordOrder } from '@/composables/entry-form';
import type { JsonObject } from '@/contracts/common';
import type {
  ChatSettings,
  ConnectionDTO,
  Party,
  PartyMemberInputStrict,
  PartyPutRequestStrict,
  Sheet,
} from '@/contracts/wire.generated';
import { chatConnectionLabel } from '@/components/chat/connection-helpers';
import { isRecord, jsonEqual } from '@/stores/helpers';
import { creatorsNotes } from '@/shared/entities';
import { SCENE_ADVANCE_OPTIONS } from '@/stores/profile-config-core';

export type PartyTriggerMode = 'normal' | 'sticky';
export type PartyOrderMode = 'roster' | 'random';
export type PartyFallback = 'none' | 'longest_waiting';
export type PartyResponseMode = 'parallel' | 'sequential' | 'grouped';
export type PartyUniverseReaction = 'off' | 'user' | 'grouped' | 'individual';
/** `party` counts in rounds of the party and is for the world alone. */
export type PartyTriggerTurnBasis = 'universe' | 'round' | 'any' | 'party';

export interface PartySelectOption<Value extends string = string> {
  label: string;
  value: Value;
  /** A character's creator's notes. */
  description?: string;
}

/** Non-empty sentinel for USelect's inherit/none connection option (Reka forbids '' values). */
export const INHERIT_CONNECTION_VALUE = '__inherit_connection__';
/** Non-empty sentinel for USelect's "No character" option. */
export const NO_CHARACTER_VALUE = '__no_character__';
/** Server cap for member trigger entries. */
export const MAX_PARTY_TRIGGERS = 64;

export const PARTY_ORDER_OPTIONS: PartySelectOption<PartyOrderMode>[] = [
  { label: 'As listed', value: 'roster' },
  { label: 'Shuffled', value: 'random' },
];

export const PARTY_FALLBACK_OPTIONS: PartySelectOption<PartyFallback>[] = [
  { label: 'Nobody replies', value: 'none' },
  { label: 'Whoever waited longest', value: 'longest_waiting' },
];

export const PARTY_RESPONSE_MODE_OPTIONS: PartySelectOption<PartyResponseMode>[] = [
  { label: 'Individual (parallel)', value: 'parallel' },
  { label: 'Individual (sequential)', value: 'sequential' },
  { label: 'Single consolidated', value: 'grouped' },
];

export const PARTY_UNIVERSE_REACTION_OPTIONS: PartySelectOption<PartyUniverseReaction>[] = [
  { label: 'Off', value: 'off' },
  { label: 'With your next message', value: 'user' },
  { label: 'Once for all', value: 'grouped' },
  { label: 'To each', value: 'individual' },
];

export const PARTY_TRIGGER_MODE_OPTIONS: PartySelectOption<PartyTriggerMode>[] = [
  { label: 'Reply once', value: 'normal' },
  { label: 'Join and stay in the scene', value: 'sticky' },
];

export const PARTY_TRIGGER_TURN_BASIS_OPTIONS: PartySelectOption<PartyTriggerTurnBasis>[] = [
  { label: 'story replies', value: 'universe' },
  { label: 'turns', value: 'round' },
];

export function emptyPartyDraft(): PartyDraft {
  return {
    user: { name: '', characterId: '' },
    members: [],
    fallback: 'none',
    order: 'roster',
    responseMode: 'parallel',
    universeReaction: 'off',
  };
}

/** What the server uses for a turn order that was never set. */
const ORDER_DEFAULTS = { mentions: 1, variety: 0.5 };

export function emptyPartySettingsDraft(): PartySettingsDraft {
  return { enabled: true, responseConnectionId: '', generationConnectionId: '', worldAdvance: 'none', world: false, worldTriggers: [], ...ORDER_DEFAULTS };
}

export interface PartyDraftUser {
  name: string;
  characterId: string;
}

export interface PartyDraftToggle {
  /** Stable client-local key for v-for (never submitted). */
  key: string;
  name: string;
  /** Server `toggles[name]` default boolean preserved across renames. */
  defaultActive: boolean;
  /** Server `toggle_state[name]` boolean for this declared toggle. */
  state: boolean;
}

export interface PartyMemberOverridesDraft {
  responseConnectionId: string;
  generationConnectionId: string;
  instructionAppend: string;
}

export interface PartyDraftMember {
  /** Stable client-local key for v-for (never submitted). */
  key: string;
  /** Server member id; '' for a new member allocated server-side. */
  id: string;
  name: string;
  characterId: string;
  connectionId: string;
  enabled: boolean;
  present: boolean;
  triggerMode: PartyTriggerMode;
  triggers: string[];
  toggles: PartyDraftToggle[];
  /** Newest messages of you and the story that keywords search; 1 is the newest story reply. */
  matchTurns: number;
  /** Close spellings of a keyword count. */
  fuzzy: boolean;
  /** How a keyword of several words matches. */
  wordOrder: LoreWordOrder;
  /** Turns the member stays quiet after a reply. */
  cooldown: number;
  overrides: PartyMemberOverridesDraft;
}

export interface PartyDraft {
  user: PartyDraftUser;
  members: PartyDraftMember[];
  /** Who replies in a turn that triggers nobody. */
  fallback: PartyFallback;
  order: PartyOrderMode;
  responseMode: PartyResponseMode;
  universeReaction: PartyUniverseReaction;
}

export interface PartySettingsDraft {
  enabled: boolean;
  responseConnectionId: string;
  generationConnectionId: string;
  /** How far a reaction of the world may move the scene (`SCENE_ADVANCE_OPTIONS`). */
  worldAdvance: string;
  /** Party chat: the universe takes turns when one of its triggers fires. */
  world: boolean;
  worldTriggers: string[];
  /** Free-form party: how much being named counts, and how much chance does. */
  mentions: number;
  variety: number;
}

export interface PartySettingsPatchPlan {
  patch: JsonObject;
  dirty: boolean;
}

export const PARTY_SETTING_KEYS = {
  enabled: 'party.enabled',
  responseConnectionId: 'party.response_connection_id',
  generationConnectionId: 'party.generation_connection_id',
  worldAdvance: 'party.world_advance',
  world: WORLD_SETTINGS.on,
  worldTriggers: WORLD_SETTINGS.triggers,
  mentions: 'party.chat.mentions',
  variety: 'party.chat.variety',
} as const;

// --- Draft conversion -------------------------------------------------------

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeOrder(value: unknown): PartyOrderMode {
  return value === 'random' ? value : 'roster';
}

function normalizeFallback(value: unknown): PartyFallback {
  return value === 'longest_waiting' ? value : 'none';
}

function normalizeResponseMode(value: unknown): PartyResponseMode {
  if (value === 'sequential' || value === 'grouped') return value;
  return 'parallel';
}

function normalizeUniverseReaction(value: unknown): PartyUniverseReaction {
  if (value === 'user' || value === 'grouped' || value === 'individual') return value;
  return 'off';
}

function normalizeTriggerMode(value: unknown): PartyTriggerMode {
  return value === 'sticky' ? 'sticky' : 'normal';
}

function buildDraftMember(raw: unknown, index: number): PartyDraftMember {
  const record = isRecord(raw) ? raw : {};
  const id = stringValue(record.id).trim();
  const togglesRaw = isRecord(record.toggles) ? record.toggles : {};
  const toggleStateRaw = isRecord(record.toggle_state) ? record.toggle_state : {};
  const overridesRaw = isRecord(record.overrides) ? record.overrides : {};
  const toggles: PartyDraftToggle[] = Object.keys(togglesRaw)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => {
      const defaultActive = togglesRaw[name] === true;
      const stateRaw = toggleStateRaw[name] ?? toggleStateRaw[name.trim()];
      const state = typeof stateRaw === 'boolean' ? stateRaw : defaultActive;
      return { key: `toggle:${name}`, name, defaultActive, state };
    });
  const triggersRaw = Array.isArray(record.triggers) ? record.triggers : [];
  return {
    key: id.length > 0 ? `existing:${id}` : `member:${index}`,
    id,
    name: stringValue(record.name),
    characterId: stringValue(record.character_id).trim(),
    connectionId: stringValue(record.connection_id).trim(),
    enabled: record.enabled !== false,
    present: record.present === true,
    triggerMode: normalizeTriggerMode(record.trigger_mode),
    triggers: triggersRaw.map((token) => stringValue(token)),
    toggles,
    matchTurns: typeof record.match_turns === 'number' ? record.match_turns : 1,
    fuzzy: record.fuzzy !== false,
    wordOrder: readWordOrder(record.word_order),
    cooldown: typeof record.cooldown === 'number' ? record.cooldown : 0,
    overrides: {
      responseConnectionId: stringValue(overridesRaw['response_connection_id']).trim(),
      generationConnectionId: stringValue(overridesRaw['generation_connection_id']).trim(),
      instructionAppend: stringValue(overridesRaw['instruction_append']),
    },
  };
}

/** Build the editable draft from a server party aggregate (empty defaults when absent). */
export function buildPartyDraft(party: Party | null | undefined): PartyDraft {
  if (!party) return emptyPartyDraft();
  const user: Record<string, unknown> = isRecord(party.user) ? party.user : {};
  const members = Array.isArray(party.members) ? party.members : [];
  return {
    user: {
      name: stringValue(user.name),
      characterId: stringValue(user.character_id).trim(),
    },
    members: members.map((member, index) => buildDraftMember(member, index)),
    fallback: normalizeFallback(party.fallback),
    order: normalizeOrder(party.order),
    responseMode: normalizeResponseMode(party.response_mode),
    universeReaction: normalizeUniverseReaction(party.universe_reaction),
  };
}

/** Party revision for CAS (`0` when absent). */
export function partyRevision(party: Party | null | undefined): number {
  const revision = party?.revision;
  if (typeof revision !== 'number' || !Number.isFinite(revision)) return 0;
  return Math.max(0, Math.trunc(revision));
}

/** New member draft defaults: blank server id, name from character display_name or ''. */
export function createMemberFromCharacter(
  character: { id: string; display_name?: string | null; name?: string | null },
  key: string,
): PartyDraftMember {
  const display = typeof character.display_name === 'string' ? character.display_name.trim() : '';
  return {
    key,
    id: '',
    name: display,
    characterId: typeof character.id === 'string' ? character.id.trim() : '',
    connectionId: '',
    enabled: true,
    present: false,
    triggerMode: 'normal',
    triggers: [],
    toggles: [],
    matchTurns: 1,
    fuzzy: true,
    wordOrder: 'any_order',
    cooldown: 0,
    overrides: { responseConnectionId: '', generationConnectionId: '', instructionAppend: '' },
  };
}

// --- Strict PUT body --------------------------------------------------------

function buildTogglesMap(toggles: readonly PartyDraftToggle[]): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const toggle of toggles) {
    const name = toggle.name.trim();
    if (!name) continue;
    out[name] = toggle.defaultActive;
  }
  return out;
}

function buildToggleStateMap(toggles: readonly PartyDraftToggle[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const toggle of toggles) {
    const name = toggle.name.trim();
    if (!name) continue;
    out[name] = toggle.state;
  }
  return out;
}

function buildOverrides(overrides: PartyMemberOverridesDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const response = overrides.responseConnectionId.trim();
  if (response.length > 0) out['response_connection_id'] = response;
  const generation = overrides.generationConnectionId.trim();
  if (generation.length > 0) out['generation_connection_id'] = generation;
  const instruction = overrides.instructionAppend.trim();
  if (instruction.length > 0) out['instruction_append'] = instruction;
  return out;
}

function toMemberInput(member: PartyDraftMember): PartyMemberInputStrict {
  return {
    id: member.id.trim(),
    name: member.name.trim(),
    character_id: member.characterId.trim(),
    connection_id: member.connectionId.trim(),
    enabled: member.enabled,
    present: member.present,
    trigger_mode: member.triggerMode,
    triggers: member.triggers.map((token) => token.trim()),
    toggles: buildTogglesMap(member.toggles),
    toggle_state: buildToggleStateMap(member.toggles),
    match_turns: member.matchTurns,
    fuzzy: member.fuzzy,
    word_order: member.wordOrder,
    cooldown: member.cooldown,
    overrides: buildOverrides(member.overrides),
  };
}

/** Build the strict whole-roster PUT body with aggregate expected_revision CAS. */
export function buildPartyPutBody(
  party: PartyDraft,
  expectedRevision: number,
): PartyPutRequestStrict {
  return {
    expected_revision: expectedRevision,
    fallback: party.fallback,
    order: party.order,
    response_mode: party.responseMode,
    universe_reaction: party.universeReaction,
    user: {
      name: party.user.name.trim(),
      character_id: party.user.characterId.trim(),
    },
    members: party.members.map(toMemberInput),
  };
}

/** What the closed settings section says, such as "Individual (parallel); As listed; World reacts: Off". */
export function partySettingsSummary(
  party: Pick<PartyDraft, 'fallback' | 'order' | 'responseMode' | 'universeReaction'>,
  settings: PartySettingsDraft,
): string {
  const label = (options: readonly PartySelectOption[], value: string): string =>
    options.find((option) => option.value === value)?.label ?? value;
  const parts = [
    label(PARTY_RESPONSE_MODE_OPTIONS, party.responseMode),
    label(PARTY_ORDER_OPTIONS, party.order),
    `World reacts: ${label(PARTY_UNIVERSE_REACTION_OPTIONS, party.universeReaction)}`,
  ];
  if (worldRepliesToParty(party.universeReaction)) {
    parts.push(`Scene moves: ${label(SCENE_ADVANCE_OPTIONS, settings.worldAdvance)}`);
  }
  if (party.fallback !== 'none') parts.push('Longest waiting as backup');
  if (settings.responseConnectionId || settings.generationConnectionId) parts.push('Own connections');
  return parts.join('; ');
}

/** True when the party draft differs from its baseline (canonical strict body diff). */
export function partyDraftDirty(draft: PartyDraft, baseline: PartyDraft): boolean {
  return !jsonEqual(buildPartyPutBody(draft, 0), buildPartyPutBody(baseline, 0));
}

// --- The world of a free-form party ------------------------------------------

export interface WorldTurnsDraft {
  on: boolean;
  triggers: string[];
}

/** Whether and when the world takes turns: the chat's own values, else the profile's. */
export function worldTurnsOf(values: Record<string, unknown>, profileDefault: (path: string) => unknown): WorldTurnsDraft {
  const read = (key: string): unknown => values[key] ?? profileDefault(key);
  const triggers = read(WORLD_SETTINGS.triggers);
  return {
    on: read(WORLD_SETTINGS.on) === true,
    triggers: Array.isArray(triggers) ? triggers.map(stringValue) : [...WORLD_DEFAULT_TRIGGERS],
  };
}

/** Messages between two turns of the world when it counts in rounds; the server keeps two as the least. */
export function worldRoundMessages(rounds: number, members: number): number {
  return rounds * Math.max(2, members);
}

/** How often the world comes, such as "Auto 1x: every 4 messages; storm, rain". */
export function worldSummary(triggers: readonly string[], members?: number): string {
  const parts = triggers.map((token) => {
    const parsed = parseTriggerToken(token);
    if (parsed?.kind === 'keyword') return parsed.keywords.join(', ');
    if (parsed?.kind !== 'turn') return triggerText(token);
    if (parsed.basis !== 'party') return parsed.every === 1 ? 'Every message' : `Every ${parsed.every} messages`;
    const often = members
      ? `every ${worldRoundMessages(parsed.every, members)} messages`
      : parsed.every === 1 ? 'once per round of the party' : `every ${parsed.every} rounds of the party`;
    return `Auto ${parsed.every}x: ${often}`;
  });
  return parts.join('; ') || 'Never';
}

/** Why the world cannot be saved like this; keys as for a member. */
export function worldTriggerErrors(on: boolean, triggers: readonly string[]): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!on) return errors;
  triggers.forEach((token, index) => {
    const error = validateTriggerToken(token);
    if (error) errors[`members.${WORLD_ID}.triggers.${index}`] = error;
  });
  if (triggers.length === 0) {
    errors[`members.${WORLD_ID}.triggers`] = 'Switch on at least one, or the world never takes a turn.';
  }
  return errors;
}

// --- Settings draft / patch / clear ----------------------------------------

function normalizeAdvance(raw: unknown): string {
  return SCENE_ADVANCE_OPTIONS.find((option) => option.value === raw)?.value ?? 'none';
}

/** Whether the world answers the party with a reply of its own, which the limit is for. */
export function worldRepliesToParty(reaction: PartyUniverseReaction): boolean {
  return reaction === 'grouped' || reaction === 'individual';
}

function settingConnectionString(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Read party.* chat settings keys; absent `party.enabled` defaults enabled
 * (true), and a value the chat does not hold yet is the profile's.
 */
export function buildPartySettingsDraft(
  settings: ChatSettings | null | undefined,
  profileDefault: (path: string) => unknown = () => undefined,
): PartySettingsDraft {
  const values = settings && isRecord(settings.values) ? settings.values : {};
  const rawEnabled = values[PARTY_SETTING_KEYS.enabled];
  const world = worldTurnsOf(values, profileDefault);
  const weight = (key: string, fallback: number): number =>
    typeof values[key] === 'number' ? values[key] : fallback;
  return {
    enabled: typeof rawEnabled === 'boolean' ? rawEnabled : true,
    responseConnectionId: settingConnectionString(
      values[PARTY_SETTING_KEYS.responseConnectionId] ??
        profileDefault('party.role.response_connection_id'),
    ),
    generationConnectionId: settingConnectionString(
      values[PARTY_SETTING_KEYS.generationConnectionId] ??
        profileDefault('party.role.generation_connection_id'),
    ),
    worldAdvance: normalizeAdvance(
      values[PARTY_SETTING_KEYS.worldAdvance] ?? profileDefault(PARTY_SETTING_KEYS.worldAdvance),
    ),
    world: world.on,
    worldTriggers: world.triggers,
    mentions: weight(PARTY_SETTING_KEYS.mentions, ORDER_DEFAULTS.mentions),
    variety: weight(PARTY_SETTING_KEYS.variety, ORDER_DEFAULTS.variety),
  };
}

/**
 * Diff settings draft vs baseline into a chat-settings patch of the changed
 * party.* values. An empty connection is stored too: it means the chat's own.
 */
export function buildPartySettingsPatch(
  draft: PartySettingsDraft,
  baseline: PartySettingsDraft,
): PartySettingsPatchPlan {
  const patch: JsonObject = {};
  if (draft.enabled !== baseline.enabled) {
    patch[PARTY_SETTING_KEYS.enabled] = draft.enabled;
  }
  const response = draft.responseConnectionId.trim();
  if (response !== baseline.responseConnectionId.trim()) {
    patch[PARTY_SETTING_KEYS.responseConnectionId] = response;
  }
  const generation = draft.generationConnectionId.trim();
  if (generation !== baseline.generationConnectionId.trim()) {
    patch[PARTY_SETTING_KEYS.generationConnectionId] = generation;
  }
  if (draft.worldAdvance !== baseline.worldAdvance) {
    patch[PARTY_SETTING_KEYS.worldAdvance] = draft.worldAdvance;
  }
  for (const key of ['mentions', 'variety'] as const) {
    if (draft[key] !== baseline[key]) patch[PARTY_SETTING_KEYS[key]] = draft[key];
  }
  if (draft.world !== baseline.world) patch[PARTY_SETTING_KEYS.world] = draft.world;
  if (!jsonEqual(draft.worldTriggers, baseline.worldTriggers)) {
    patch[PARTY_SETTING_KEYS.worldTriggers] = [...draft.worldTriggers];
  }
  return { patch, dirty: Object.keys(patch).length > 0 };
}

// --- Trigger grammar --------------------------------------------------------

export type ParsedPartyTrigger =
  | { kind: 'always'; token: string }
  | { kind: 'keyword'; token: string; keywords: string[] }
  | { kind: 'turn'; token: string; basis: PartyTriggerTurnBasis; every: number }
  | { kind: 'probability'; token: string; chance: number }
  | { kind: 'toggle'; token: string; toggle: string }
  | { kind: 'label'; token: string; label: string };

const TRIGGER_PREFIXES = new Set(['keyword', 'turn', 'probability', 'toggle']);
const PROBABILITY_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER_RE = /^[+-]?\d+$/;

/**
 * Parse one trigger token per the server grammar:
 * `always`, `keyword:<non-empty csv>`, `turn:(universe|round|any|party):<N>=1>`,
 * `probability:<finite 0..1>`, `toggle:<toggle name>`, or an unprefixed
 * active label. Returns null for malformed/unknown-prefix tokens.
 */
export function parseTriggerToken(raw: string): ParsedPartyTrigger | null {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (token.length === 0) return null;
  if (token === 'always') return { kind: 'always', token };
  const colon = token.indexOf(':');
  if (colon < 0) return { kind: 'label', token, label: token };
  const prefix = token.slice(0, colon);
  const payload = token.slice(colon + 1);
  switch (prefix) {
    case 'keyword': {
      const keywords: string[] = [];
      for (const part of payload.split(',')) {
        const keyword = part.trim();
        if (keyword.length === 0) return null;
        keywords.push(keyword);
      }
      if (keywords.length === 0) return null;
      return { kind: 'keyword', token, keywords };
    }
    case 'turn': {
      const parts = payload.split(':');
      if (parts.length !== 2) return null;
      const basis = (parts[0] ?? '').trim();
      if (basis !== 'universe' && basis !== 'round' && basis !== 'any' && basis !== 'party') return null;
      const everyRaw = (parts[1] ?? '').trim();
      if (!INTEGER_RE.test(everyRaw)) return null;
      const every = Number(everyRaw);
      if (!Number.isSafeInteger(every) || every < 1) return null;
      return { kind: 'turn', token, basis, every };
    }
    case 'probability': {
      const rest = payload.trim();
      if (rest.length === 0 || !PROBABILITY_RE.test(rest)) return null;
      const chance = Number(rest);
      if (!Number.isFinite(chance) || chance < 0 || chance > 1) return null;
      return { kind: 'probability', token, chance };
    }
    case 'toggle': {
      const name = payload.trim();
      if (name.length === 0) return null;
      return { kind: 'toggle', token, toggle: name };
    }
    default:
      return null;
  }
}

/** Declared toggle names (trimmed, non-empty, first-seen unique order). */
export function declaredToggleNames(toggles: readonly PartyDraftToggle[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const toggle of toggles) {
    const name = toggle.name.trim();
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/**
 * Validate one trigger token (grammar + declared toggle reference). Returns an
 * inline UX message or null when valid; the server remains authoritative.
 */
export function validateTriggerToken(raw: string, declaredToggles: readonly string[] = []): string | null {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (token.length === 0) return 'Trigger cannot be blank.';
  const parsed = parseTriggerToken(token);
  if (!parsed) {
    const colon = token.indexOf(':');
    if (colon >= 0) {
      const prefix = token.slice(0, colon);
      if (!TRIGGER_PREFIXES.has(prefix)) return `Unknown trigger prefix "${prefix}".`;
      if (prefix === 'keyword') return 'Add at least one keyword.';
      if (prefix === 'turn') return 'Turn trigger must be turn:<universe|round|any>:<N> with N >= 1.';
      if (prefix === 'probability') return 'Probability must be a number from 0 to 1.';
      if (prefix === 'toggle') return 'Toggle trigger requires a toggle name.';
    }
    return 'Invalid trigger token.';
  }
  if (parsed.kind === 'toggle' && !declaredToggles.includes(parsed.toggle)) {
    return `There is no switch called "${parsed.toggle}".`;
  }
  return null;
}

/** One trigger in words, such as "every 3 turns"; what the app cannot read shows as it is. */
export function triggerText(token: string): string {
  const parsed = parseTriggerToken(token);
  switch (parsed?.kind) {
    case 'always':
      return 'every turn';
    case 'keyword':
      return `keywords: ${parsed.keywords.join(', ')}`;
    case 'turn':
      return parsed.every === 1 ? 'every turn' : `every ${parsed.every} turns`;
    case 'probability':
      return `${Math.round(parsed.chance * 1000) / 10}% chance`;
    case 'toggle':
      return `while "${parsed.toggle}" is on`;
    default:
      return token.trim();
  }
}

/** When a member replies by themself, in plain words, such as "Keywords: storm, ship or 30% chance". */
export function memberRepliesWhen(
  member: Pick<PartyDraftMember, 'present' | 'triggerMode' | 'triggers' | 'toggles' | 'cooldown'>,
): string {
  const parts: string[] = [];
  const add = (part: string): void => {
    if (part && !parts.includes(part)) parts.push(part);
  };
  const switches = member.toggles.filter((toggle) => toggle.name.trim());
  const on = switches.find((toggle) => toggle.state);
  const staying = member.triggerMode === 'sticky' && member.present;
  if (staying) add('every turn while in the scene');
  else if (on) add(`every turn while "${on.name.trim()}" is on`);
  else if (member.triggers.length === 0 && switches.length === 0) add('every turn');
  else {
    member.triggers.forEach((token) => add(triggerText(token)));
    for (const toggle of switches) add(`while "${toggle.name.trim()}" is on`);
    if (parts.includes('every turn')) parts.splice(0, parts.length, 'every turn');
  }
  let text = parts.join(' or ');
  if (member.cooldown > 0 && !staying) text += `; cooldown ${member.cooldown} ${member.cooldown === 1 ? 'turn' : 'turns'}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// --- Draft validation -------------------------------------------------------

export interface PartyValidationOptions {
  /** Known chat connection ids when loaded; null/undefined skips existence checks. */
  connectionIds?: readonly string[] | null;
}

function connectionMissing(id: string, connectionIds: readonly string[] | null | undefined): boolean {
  const trimmed = id.trim();
  if (trimmed.length === 0 || !connectionIds) return false;
  return !connectionIds.includes(trimmed);
}

function connectionErrorMessage(id: string): string {
  return `Connection "${id.trim()}" not found.`;
}

/**
 * Validate a party draft. Error keys are stable field paths:
 * - `members.<memberKey>.connectionId`
 * - `members.<memberKey>.triggers.<index>` / `members.<memberKey>.triggers`
 * - `members.<memberKey>.toggles.<toggleKey>`
 * - `members.<memberKey>.overrides.responseConnectionId`
 * - `members.<memberKey>.overrides.generationConnectionId`
 * Blank user/member names are allowed (the server resolves from the character).
 */
export function validatePartyDraft(
  draft: PartyDraft,
  options: PartyValidationOptions = {},
): Record<string, string> {
  const errors: Record<string, string> = {};
  const connectionIds = options.connectionIds ?? null;
  for (const member of draft.members) {
    const prefix = `members.${member.key}`;
    if (connectionMissing(member.connectionId, connectionIds)) {
      errors[`${prefix}.connectionId`] = connectionErrorMessage(member.connectionId);
    }
    if (connectionMissing(member.overrides.responseConnectionId, connectionIds)) {
      errors[`${prefix}.overrides.responseConnectionId`] = connectionErrorMessage(
        member.overrides.responseConnectionId,
      );
    }
    if (connectionMissing(member.overrides.generationConnectionId, connectionIds)) {
      errors[`${prefix}.overrides.generationConnectionId`] = connectionErrorMessage(
        member.overrides.generationConnectionId,
      );
    }

    const seenToggleNames = new Set<string>();
    for (const toggle of member.toggles) {
      const key = `${prefix}.toggles.${toggle.key}`;
      const name = toggle.name.trim();
      if (name.length === 0) {
        errors[key] = 'Give the switch a name.';
        continue;
      }
      if (seenToggleNames.has(name)) {
        errors[key] = `Two switches are called "${name}".`;
        continue;
      }
      seenToggleNames.add(name);
    }

    if (member.triggers.length > MAX_PARTY_TRIGGERS) {
      errors[`${prefix}.triggers`] = `At most ${MAX_PARTY_TRIGGERS} triggers are allowed.`;
    }
    const declared = declaredToggleNames(member.toggles);
    const seenTokens = new Set<string>();
    member.triggers.forEach((raw, index) => {
      const key = `${prefix}.triggers.${index}`;
      const grammarError = validateTriggerToken(raw, declared);
      if (grammarError) {
        errors[key] = grammarError;
        return;
      }
      const token = raw.trim();
      if (seenTokens.has(token)) {
        errors[key] = `Duplicate trigger "${token}".`;
        return;
      }
      seenTokens.add(token);
    });
  }
  return errors;
}

/**
 * The party as it can be saved: a member with a trigger or switch that is not
 * complete yet keeps the ones it had, and one just added goes without it.
 */
export function savableParty(draft: PartyDraft, baseline: PartyDraft): PartyDraft {
  const errors = Object.keys(validatePartyDraft(draft));
  if (errors.length === 0) return draft;
  const before = new Map(baseline.members.map((member) => [member.key, member]));
  return {
    ...draft,
    members: draft.members.map((member) => {
      if (!errors.some((path) => path.startsWith(`members.${member.key}.`))) return member;
      const { triggers, toggles } = before.get(member.key) ?? { triggers: [], toggles: [] };
      return { ...member, triggers, toggles };
    }),
  };
}

/** The settings as they can be saved: the world keeps its triggers until the new ones are complete. */
export function savablePartySettings(draft: PartySettingsDraft, baseline: PartySettingsDraft): PartySettingsDraft {
  if (Object.keys(worldTriggerErrors(draft.world, draft.worldTriggers)).length === 0) return draft;
  return { ...draft, world: baseline.world, worldTriggers: baseline.worldTriggers };
}

/**
 * Validate chat-level party settings connection overrides. Error keys:
 * `settings.responseConnectionId`, `settings.generationConnectionId`.
 */
export function validatePartySettingsDraft(
  draft: PartySettingsDraft,
  options: PartyValidationOptions = {},
): Record<string, string> {
  const errors: Record<string, string> = {};
  const connectionIds = options.connectionIds ?? null;
  if (connectionMissing(draft.responseConnectionId, connectionIds)) {
    errors['settings.responseConnectionId'] = connectionErrorMessage(draft.responseConnectionId);
  }
  if (connectionMissing(draft.generationConnectionId, connectionIds)) {
    errors['settings.generationConnectionId'] = connectionErrorMessage(
      draft.generationConnectionId,
    );
  }
  return { ...errors, ...worldTriggerErrors(draft.world, draft.worldTriggers) };
}

// --- Display / option helpers ----------------------------------------------

/** Character sheet display label: display_name, else name, else id. */
export function characterLabel(
  character: { id: string; name?: string | null; display_name?: string | null } | null | undefined,
): string {
  if (!character) return '';
  const display = typeof character.display_name === 'string' ? character.display_name.trim() : '';
  if (display.length > 0) return display;
  const name = typeof character.name === 'string' ? character.name.trim() : '';
  if (name.length > 0) return name;
  return typeof character.id === 'string' ? character.id : '';
}

/** Characters not already used by the user persona or another roster member. */
export function addableCharacters(
  characters: readonly Sheet[],
  party: Pick<PartyDraft, 'user' | 'members'>,
): Sheet[] {
  const used = new Set<string>();
  const userId = party.user.characterId.trim();
  if (userId.length > 0) used.add(userId);
  for (const member of party.members) {
    const id = member.characterId.trim();
    if (id.length > 0) used.add(id);
  }
  return characters.filter((character) => !used.has(character.id));
}

/** Connection select items: blank/inherit sentinel first, then chat connections. */
export function connectionSelectItems(
  connections: readonly ConnectionDTO[],
  blankLabel: string,
  currentId?: string | null,
): PartySelectOption[] {
  const items: PartySelectOption[] = [{ label: blankLabel, value: INHERIT_CONNECTION_VALUE }];
  const seen = new Set<string>();
  for (const connection of connections) {
    const id = typeof connection.id === 'string' ? connection.id : '';
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    items.push({ label: chatConnectionLabel(connection), value: id });
  }
  const current = typeof currentId === 'string' ? currentId.trim() : '';
  if (current.length > 0 && !seen.has(current)) {
    items.push({ label: `${current} (unavailable)`, value: current });
  }
  return items;
}

/** Select value for a connection id: id when set, else the inherit sentinel. */
export function connectionSelectValue(id: string | null | undefined): string {
  const trimmed = typeof id === 'string' ? id.trim() : '';
  return trimmed.length > 0 ? trimmed : INHERIT_CONNECTION_VALUE;
}

/** Map a connection select emission back to a connection id ('' = inherit/none). */
export function connectionValueFromSelect(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed === INHERIT_CONNECTION_VALUE ? '' : trimmed;
}

/** Character select items: blank/no-character sentinel first, then characters. */
export function characterSelectItems(
  characters: readonly Sheet[],
  blankLabel: string,
  currentId?: string | null,
): PartySelectOption[] {
  const items: PartySelectOption[] = [{ label: blankLabel, value: NO_CHARACTER_VALUE }];
  const seen = new Set<string>();
  for (const character of characters) {
    if (typeof character.id !== 'string' || character.id.length === 0 || seen.has(character.id)) {
      continue;
    }
    seen.add(character.id);
    items.push({ label: characterLabel(character), value: character.id, description: creatorsNotes(character) });
  }
  const current = typeof currentId === 'string' ? currentId.trim() : '';
  if (current.length > 0 && !seen.has(current)) {
    items.push({ label: `${current} (unavailable)`, value: current });
  }
  return items;
}

/** Select value for a character id: id when set, else the no-character sentinel. */
export function characterSelectValue(id: string | null | undefined): string {
  const trimmed = typeof id === 'string' ? id.trim() : '';
  return trimmed.length > 0 ? trimmed : NO_CHARACTER_VALUE;
}

/** Map a character select emission back to a character id ('' = none). */
export function characterValueFromSelect(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed === NO_CHARACTER_VALUE ? '' : trimmed;
}
