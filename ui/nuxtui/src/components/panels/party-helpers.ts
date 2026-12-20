// Pure party panel model: draft conversion from server observables, strict
// PUT body construction, chat party-settings patch/clear planning, trigger
// grammar parsing/validation (UX-only; the server is authoritative),
// toggle/override validation, dirty diffs, and select option helpers. No
// stores/DOM/network access here so the logic is testable in Node.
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

export type PartyTriggerMode = 'normal' | 'sticky';
export type PartyOrderMode = 'roster' | 'random';
export type PartyResponseMode = 'individual' | 'individual-turn' | 'grouped';
export type PartyUniverseReaction = 'off' | 'user' | 'grouped' | 'individual';
export type PartyTriggerTurnBasis = 'universe' | 'round' | 'any';

export interface PartySelectOption<Value extends string = string> {
  label: string;
  value: Value;
}

/** Non-empty sentinel for USelect's inherit/none connection option (Reka forbids '' values). */
export const INHERIT_CONNECTION_VALUE = '__inherit_connection__';
/** Non-empty sentinel for USelect's "No character" option. */
export const NO_CHARACTER_VALUE = '__no_character__';
/** Server cap for member trigger entries. */
export const MAX_PARTY_TRIGGERS = 64;

export const PARTY_ORDER_OPTIONS: PartySelectOption<PartyOrderMode>[] = [
  { label: 'Roster order', value: 'roster' },
  { label: 'Random order', value: 'random' },
];

export const PARTY_RESPONSE_MODE_OPTIONS: PartySelectOption<PartyResponseMode>[] = [
  { label: 'Individual (one call per member)', value: 'individual' },
  { label: 'Individual turn (one member per turn)', value: 'individual-turn' },
  { label: 'Grouped (one call for the party)', value: 'grouped' },
];

export const PARTY_UNIVERSE_REACTION_OPTIONS: PartySelectOption<PartyUniverseReaction>[] = [
  { label: 'Off', value: 'off' },
  { label: 'User (deferred notice)', value: 'user' },
  { label: 'Grouped', value: 'grouped' },
  { label: 'Individual', value: 'individual' },
];

export const PARTY_TRIGGER_MODE_OPTIONS: PartySelectOption<PartyTriggerMode>[] = [
  { label: 'Normal (triggers and toggles)', value: 'normal' },
  { label: 'Sticky (stays while present)', value: 'sticky' },
];

export const PARTY_TRIGGER_TURN_BASIS_OPTIONS: PartySelectOption<PartyTriggerTurnBasis>[] = [
  { label: 'Universe turns', value: 'universe' },
  { label: 'Rounds', value: 'round' },
  { label: 'Any turns', value: 'any' },
];

export function emptyPartyDraft(): PartyDraft {
  return {
    user: { name: '', characterId: '' },
    members: [],
    order: 'roster',
    responseMode: 'individual',
    universeReaction: 'off',
  };
}

export function emptyPartySettingsDraft(): PartySettingsDraft {
  return { enabled: true, responseConnectionId: '', generationConnectionId: '' };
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
  /** Existing members preserve `last_spoke_turn`; omitted for new members. */
  lastSpokeTurn?: number;
  overrides: PartyMemberOverridesDraft;
}

export interface PartyDraft {
  user: PartyDraftUser;
  members: PartyDraftMember[];
  order: PartyOrderMode;
  responseMode: PartyResponseMode;
  universeReaction: PartyUniverseReaction;
}

export interface PartySettingsDraft {
  enabled: boolean;
  responseConnectionId: string;
  generationConnectionId: string;
}

export interface PartySettingsPatchPlan {
  patch: JsonObject;
  clear: string[];
  dirty: boolean;
}

export const PARTY_SETTING_KEYS = {
  enabled: 'party.enabled',
  responseConnectionId: 'party.response_connection_id',
  generationConnectionId: 'party.generation_connection_id',
} as const;

// --- Draft conversion -------------------------------------------------------

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeOrder(value: unknown): PartyOrderMode {
  return value === 'random' ? 'random' : 'roster';
}

function normalizeResponseMode(value: unknown): PartyResponseMode {
  if (value === 'individual-turn' || value === 'grouped') return value;
  return 'individual';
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
  const member: PartyDraftMember = {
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
    overrides: {
      responseConnectionId: stringValue(overridesRaw['response_connection_id']).trim(),
      generationConnectionId: stringValue(overridesRaw['generation_connection_id']).trim(),
      instructionAppend: stringValue(overridesRaw['instruction_append']),
    },
  };
  if (typeof record.last_spoke_turn === 'number' && Number.isFinite(record.last_spoke_turn)) {
    member.lastSpokeTurn = Math.trunc(record.last_spoke_turn);
  }
  return member;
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
  const id = member.id.trim();
  const input: PartyMemberInputStrict = {
    id,
    name: member.name.trim(),
    character_id: member.characterId.trim(),
    connection_id: member.connectionId.trim(),
    enabled: member.enabled,
    present: member.present,
    trigger_mode: member.triggerMode,
    triggers: member.triggers.map((token) => token.trim()),
    toggles: buildTogglesMap(member.toggles),
    toggle_state: buildToggleStateMap(member.toggles),
    overrides: buildOverrides(member.overrides),
  };
  if (id.length > 0 && typeof member.lastSpokeTurn === 'number' && Number.isFinite(member.lastSpokeTurn)) {
    input.last_spoke_turn = Math.trunc(member.lastSpokeTurn);
  }
  return input;
}

/** Build the strict whole-roster PUT body with aggregate expected_revision CAS. */
export function buildPartyPutBody(
  party: PartyDraft,
  expectedRevision: number,
): PartyPutRequestStrict {
  return {
    expected_revision: expectedRevision,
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

/** True when the party draft differs from its baseline (canonical strict body diff). */
export function partyDraftDirty(draft: PartyDraft, baseline: PartyDraft): boolean {
  return !jsonEqual(buildPartyPutBody(draft, 0), buildPartyPutBody(baseline, 0));
}

// --- Settings draft / patch / clear ----------------------------------------

function settingConnectionString(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Read party.* chat settings keys; absent `party.enabled` defaults enabled (true). */
export function buildPartySettingsDraft(settings: ChatSettings | null | undefined): PartySettingsDraft {
  const values = settings && isRecord(settings.values) ? settings.values : {};
  const rawEnabled = values[PARTY_SETTING_KEYS.enabled];
  return {
    enabled: typeof rawEnabled === 'boolean' ? rawEnabled : true,
    responseConnectionId: settingConnectionString(values[PARTY_SETTING_KEYS.responseConnectionId]),
    generationConnectionId: settingConnectionString(
      values[PARTY_SETTING_KEYS.generationConnectionId],
    ),
  };
}

/**
 * Diff settings draft vs baseline into a chat-settings patch/clear: changed
 * party.* values patch, changed connection keys that became blank/inherit
 * clear back to the profile role. Only dirty keys are emitted.
 */
export function buildPartySettingsPatch(
  draft: PartySettingsDraft,
  baseline: PartySettingsDraft,
): PartySettingsPatchPlan {
  const patch: JsonObject = {};
  const clear: string[] = [];
  if (draft.enabled !== baseline.enabled) {
    patch[PARTY_SETTING_KEYS.enabled] = draft.enabled;
  }
  const response = draft.responseConnectionId.trim();
  const baseResponse = baseline.responseConnectionId.trim();
  if (response !== baseResponse) {
    if (response.length > 0) patch[PARTY_SETTING_KEYS.responseConnectionId] = response;
    else clear.push(PARTY_SETTING_KEYS.responseConnectionId);
  }
  const generation = draft.generationConnectionId.trim();
  const baseGeneration = baseline.generationConnectionId.trim();
  if (generation !== baseGeneration) {
    if (generation.length > 0) patch[PARTY_SETTING_KEYS.generationConnectionId] = generation;
    else clear.push(PARTY_SETTING_KEYS.generationConnectionId);
  }
  return { patch, clear, dirty: Object.keys(patch).length > 0 || clear.length > 0 };
}

/** True when the party-settings draft differs from its baseline. */
export function partySettingsDirty(
  draft: PartySettingsDraft,
  baseline: PartySettingsDraft,
): boolean {
  return buildPartySettingsPatch(draft, baseline).dirty;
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
 * `always`, `keyword:<non-empty csv>`, `turn:(universe|round|any):<N>=1>`,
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
      if (basis !== 'universe' && basis !== 'round' && basis !== 'any') return null;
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
      if (prefix === 'keyword') return 'Keyword trigger requires at least one non-empty keyword.';
      if (prefix === 'turn') return 'Turn trigger must be turn:<universe|round|any>:<N> with N >= 1.';
      if (prefix === 'probability') return 'Probability must be a number from 0 to 1.';
      if (prefix === 'toggle') return 'Toggle trigger requires a toggle name.';
    }
    return 'Invalid trigger token.';
  }
  if (parsed.kind === 'toggle' && !declaredToggles.includes(parsed.toggle)) {
    return `Undeclared toggle "${parsed.toggle}".`;
  }
  return null;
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
        errors[key] = 'Toggle name is required.';
        continue;
      }
      if (seenToggleNames.has(name)) {
        errors[key] = `Duplicate toggle name "${name}".`;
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
  return errors;
}

// --- Display / option helpers ----------------------------------------------

/** Up to two uppercase initials from a name; '?' when blank. */
export function initialsForName(name: string | null | undefined): string {
  const text = typeof name === 'string' ? name.trim() : '';
  if (text.length === 0) return '?';
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const second = words.length > 1 ? (Array.from(words[1] ?? '')[0] ?? '') : '';
  const initials = `${first}${second}`.toUpperCase();
  return initials.length > 0 ? initials : '?';
}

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
    items.push({ label: characterLabel(character), value: character.id });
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
