import type { JsonObject, JsonValue } from '@/contracts/common';
import type {
  ChatSettings,
  Party,
  PartyMemberInputStrict,
} from '@/contracts/wire.generated';
import type { PartyPutInput } from '@/stores';
import { cloneJson, deepEqual, isPlainObject } from './settings-helpers';

// Pure draft/patch helpers for the chat-scoped settings editor. Real chat
// settings are a flat sparse override map (`values`) keyed by dotted server
// keys; connection/promptbook/regex overrides are handled separately, and the
// party roster is a separate full-replace PUT aggregate.

export type ChatSettingKind =
  | 'string'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'boolmap'
  | 'string-array'
  | 'connection'
  | 'image-connection';

export type ChatSettingSection = 'general' | 'party' | 'images' | 'history';

export interface ChatSettingDef {
  key: string;
  kind: ChatSettingKind;
  label: string;
  help: string;
  section?: ChatSettingSection;
  editable: boolean;
  min?: number;
  exclusiveMin?: number;
  step?: number;
  connectionType?: 'chat' | 'image';
}

// Explicit registry mirroring the server chat settings registry
// (chat/settings.go built-ins, party/settings.go, space/images_hooks.go,
// space/generation_hooks.go). The editor never infers a value type from
// profile effective values; kinds come from this table so the first edit sends
// the correct JSON type.
export const CHAT_SETTING_DEFS: readonly ChatSettingDef[] = [
  // Lifecycle/reserved keys: registered server-side, owned by other chat seams.
  { key: 'universe_id', kind: 'string', editable: false, label: 'Universe id', help: 'Chat lifecycle key owned by chat creation.' },
  { key: 'scenario', kind: 'string', editable: false, label: 'Scenario', help: 'Chat lifecycle key owned by chat creation.' },
  { key: 'greetings', kind: 'string-array', editable: false, label: 'Greetings', help: 'Chat greeting snapshot owned by chat creation.' },
  { key: 'greeting_index', kind: 'integer', editable: false, label: 'Greeting index', help: 'Selected greeting index owned by greeting swipes.' },
  { key: 'connection_id', kind: 'connection', editable: false, connectionType: 'chat', label: 'Connection override', help: 'Chat connection override; clear to inherit the profile Normal chat role default (chat.connection_id).' },
  { key: 'promptbook.refs', kind: 'string-array', editable: false, label: 'Promptbook refs', help: 'Creation snapshot materialized from the profile prompting.promptbook default; later profile edits never rewrite this chat.' },
  { key: 'regex.disabled', kind: 'string-array', editable: false, label: 'Disabled regex ids', help: 'Disabled regex rule ids.' },
  // General overrides.
  { key: 'context.settings.max_tokens', kind: 'integer', section: 'general', editable: true, min: 1, label: 'Max tokens override', help: 'Chat token budget override (whole number >= 1); clear to inherit.' },
  { key: 'context.settings.rebuild_turns', kind: 'integer', section: 'general', editable: true, min: 0, label: 'Rebuild turns', help: 'History turns before a rebuild (whole number >= 0); clear to inherit.' },
  { key: 'toggles.instructions', kind: 'boolmap', section: 'general', editable: true, label: 'Instruction toggles', help: 'JSON object mapping instruction set names to booleans, e.g. {"core": false}.' },
  { key: 'toggles.promptbook', kind: 'boolmap', section: 'general', editable: true, label: 'Promptbook toggles', help: 'JSON object mapping promptbook entry ids to booleans, e.g. {"pb1": false}.' },
  { key: 'actions.toggles.db', kind: 'boolean', section: 'general', editable: true, label: 'DB command toggle', help: 'Enable or disable the /db action channel for this chat.' },
  // Party overrides.
  { key: 'party.enabled', kind: 'boolean', section: 'party', editable: true, label: 'Party enabled', help: 'Sparse opt-out: absent or true keeps party prompts enabled; false disables party prompts/calls.' },
  { key: 'party.response_connection_id', kind: 'connection', section: 'party', editable: true, connectionType: 'chat', label: 'Party response connection', help: 'Chat connection override for party replies; clear to inherit the profile party role default.' },
  { key: 'party.generation_connection_id', kind: 'connection', section: 'party', editable: true, connectionType: 'chat', label: 'Party generation connection', help: 'Chat connection override for party generation; clear to inherit the profile party role default.' },
  // Image overrides.
  { key: 'image.connection_id', kind: 'image-connection', section: 'images', editable: true, connectionType: 'image', label: 'Image connection', help: 'Image connection override for this chat; clear to inherit the profile image role default.' },
  { key: 'image.text_connection_id', kind: 'connection', section: 'images', editable: true, connectionType: 'chat', label: 'Image text connection', help: 'Chat connection override for image prompt-writing text calls; clear to inherit the profile image text role default.' },
  { key: 'image.style', kind: 'string', section: 'images', editable: true, label: 'Image style override', help: 'Chat-level image style bias override; clear to inherit the layered profile/scenario/connection style.' },
  { key: 'image.max_tokens', kind: 'integer', section: 'images', editable: true, min: 1, label: 'Image max tokens', help: 'Prompt-generation token cap for image jobs (>= 1).' },
  { key: 'image.max_turns', kind: 'integer', section: 'images', editable: true, min: 1, label: 'Image max turns', help: 'History turns scanned for image context (>= 1).' },
  { key: 'image.width', kind: 'integer', section: 'images', editable: true, min: 1, label: 'Image width', help: 'Generated image width in pixels (>= 1).' },
  { key: 'image.height', kind: 'integer', section: 'images', editable: true, min: 1, label: 'Image height', help: 'Generated image height in pixels (>= 1).' },
  { key: 'image.steps', kind: 'integer', section: 'images', editable: true, min: 1, label: 'Image steps', help: 'Diffusion steps (>= 1).' },
  { key: 'image.cfg', kind: 'number', section: 'images', editable: true, exclusiveMin: 0, step: 0.1, label: 'Image CFG', help: 'Classifier-free guidance scale (> 0).' },
  // History overrides.
  { key: 'history.main_turns', kind: 'integer', section: 'history', editable: true, min: 1, label: 'History main turns', help: 'Turns loaded on the main history page (>= 1).' },
  { key: 'history.older_turns', kind: 'integer', section: 'history', editable: true, min: 1, label: 'History older turns', help: 'Turns loaded per older history page (>= 1).' },
  { key: 'history.main_images', kind: 'integer', section: 'history', editable: true, min: 1, label: 'History main images', help: 'Images loaded on the main history page (>= 1).' },
  { key: 'history.older_images', kind: 'integer', section: 'history', editable: true, min: 1, label: 'History older images', help: 'Images loaded per older history page (>= 1).' },
];

const CHAT_SETTING_REGISTRY: ReadonlyMap<string, ChatSettingDef> = new Map(
  CHAT_SETTING_DEFS.map((def) => [def.key, def]),
);

export function chatSettingDef(key: string): ChatSettingDef | undefined {
  return CHAT_SETTING_REGISTRY.get(key);
}

export function chatSettingKind(key: string): ChatSettingKind | undefined {
  return CHAT_SETTING_REGISTRY.get(key)?.kind;
}

function editableKeysFor(section: ChatSettingSection): readonly string[] {
  return CHAT_SETTING_DEFS.filter((def) => def.editable && def.section === section).map(
    (def) => def.key,
  );
}

export const CHAT_GENERAL_KEYS: readonly string[] = editableKeysFor('general');
export const CHAT_IMAGE_KEYS: readonly string[] = editableKeysFor('images');
export const CHAT_HISTORY_KEYS: readonly string[] = editableKeysFor('history');
export const CHAT_PARTY_KEYS: readonly string[] = editableKeysFor('party');

/** Image override field keys (flat chat settings keys). */
export const IMAGE_OVERRIDE_FIELDS: readonly string[] = CHAT_IMAGE_KEYS;

const RESERVED_CHAT_KEYS = new Set(
  CHAT_SETTING_DEFS.filter((def) => !def.editable).map((def) => def.key),
);

export interface ChatSettingsDraft {
  connectionId: string;
  promptbookRefs: string[];
  disabledRegexIds: string[] | null;
  /** All other flat dotted chat setting overrides. */
  overrides: Record<string, JsonValue>;
}

function stringArray(value: unknown): string[] | null {
  return Array.isArray(value) ? value.map((entry) => String(entry)) : null;
}

export function createChatSettingsDraft(
  settings: ChatSettings | null | undefined,
): ChatSettingsDraft {
  const values = isPlainObject(settings?.values) ? settings?.values ?? {} : {};
  const overrides: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (RESERVED_CHAT_KEYS.has(key) || value === undefined) continue;
    overrides[key] = cloneJson(value as JsonValue);
  }
  const connectionId = typeof values.connection_id === 'string' ? values.connection_id : '';
  return {
    connectionId,
    promptbookRefs: stringArray(values['promptbook.refs']) ?? [],
    disabledRegexIds: stringArray(values['regex.disabled']),
    overrides,
  };
}

/** Effective values map from a ChatSettings document (plain flat key map). */
export function chatSettingValues(
  settings: ChatSettings | null | undefined,
): Record<string, unknown> {
  return isPlainObject(settings?.values) ? (settings?.values ?? {}) : {};
}

export function setOverrideField(
  overrides: Record<string, JsonValue>,
  field: string,
  value: JsonValue | undefined,
): Record<string, JsonValue> {
  const next = cloneJson(overrides);
  if (value === undefined) delete next[field];
  else next[field] = cloneJson(value);
  return next;
}

export function clearOverrideField(
  overrides: Record<string, JsonValue>,
  field: string,
): Record<string, JsonValue> {
  return setOverrideField(overrides, field, undefined);
}

/** Resolved hint for a chat override field (override -> effective profile value). */
export function resolvedSectionHint(
  field: string,
  draftOverrides: Record<string, JsonValue>,
  effectiveValues: Record<string, unknown> | null | undefined,
): JsonValue | undefined {
  if (field in draftOverrides) return cloneJson(draftOverrides[field]);
  const value = effectiveValues?.[field];
  if (value !== undefined) return cloneJson(value as JsonValue);
  return undefined;
}

export type FieldInputKind = 'string' | 'number' | 'boolean' | 'json';

export function fieldInputKind(value: unknown): FieldInputKind {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') return 'string';
  if (value === undefined || value === null) return 'string';
  return 'json';
}

export function inputValueToString(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

export type SectionInputParse =
  | { ok: true; value: JsonValue | undefined }
  | { ok: false; error: string };

/** Parse one text control into a JSON value; blank means clear override (undefined). */
export function parseSectionInput(kind: FieldInputKind, text: string): SectionInputParse {
  const trimmed = text.trim();
  if (kind === 'boolean') {
    if (trimmed === 'true') return { ok: true, value: true };
    if (trimmed === 'false') return { ok: true, value: false };
    if (trimmed === '') return { ok: true, value: undefined };
    return { ok: false, error: 'Expected true or false' };
  }
  if (kind === 'number') {
    if (trimmed === '') return { ok: true, value: undefined };
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return { ok: false, error: 'Expected a number' };
    return { ok: true, value: num };
  }
  if (kind === 'json') {
    if (trimmed === '') return { ok: true, value: undefined };
    try {
      return { ok: true, value: JSON.parse(trimmed) as JsonValue };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
    }
  }
  if (text.length === 0) return { ok: true, value: undefined };
  return { ok: true, value: text };
}

export type ChatSettingParseResult =
  | { ok: true; value: JsonValue | undefined }
  | { ok: false; error: string };

function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Parse/validate one chat override control value through the server key
 * registry. Blank input clears the override (undefined); types are never
 * guessed from profile values. Unregistered keys reject.
 */
export function parseChatSettingInput(key: string, raw: unknown): ChatSettingParseResult {
  const def = chatSettingDef(key);
  if (!def) return { ok: false, error: `Unregistered chat setting: ${key}` };
  const blank =
    raw === undefined ||
    raw === null ||
    (typeof raw === 'string' && raw.trim().length === 0);
  if (blank) return { ok: true, value: undefined };
  switch (def.kind) {
    case 'boolean': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      if (typeof raw === 'string') {
        const lowered = raw.trim().toLowerCase();
        if (lowered === 'true') return { ok: true, value: true };
        if (lowered === 'false') return { ok: true, value: false };
      }
      return { ok: false, error: 'Expected true or false' };
    }
    case 'integer': {
      const num = parseFiniteNumber(raw);
      if (num === null || !Number.isInteger(num)) {
        return { ok: false, error: 'Expected a whole number' };
      }
      if (def.min !== undefined && num < def.min) {
        return { ok: false, error: `Must be >= ${def.min}` };
      }
      if (def.exclusiveMin !== undefined && num <= def.exclusiveMin) {
        return { ok: false, error: `Must be > ${def.exclusiveMin}` };
      }
      return { ok: true, value: num };
    }
    case 'number': {
      const num = parseFiniteNumber(raw);
      if (num === null) return { ok: false, error: 'Expected a number' };
      if (def.min !== undefined && num < def.min) {
        return { ok: false, error: `Must be >= ${def.min}` };
      }
      if (def.exclusiveMin !== undefined && num <= def.exclusiveMin) {
        return { ok: false, error: `Must be > ${def.exclusiveMin}` };
      }
      return { ok: true, value: num };
    }
    case 'boolmap': {
      let parsed: unknown = raw;
      if (typeof raw === 'string') {
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
        }
      }
      if (!isPlainObject(parsed)) {
        return { ok: false, error: 'Expected a JSON object of booleans' };
      }
      for (const [name, value] of Object.entries(parsed)) {
        if (typeof value !== 'boolean') {
          return { ok: false, error: `Value for "${name}" must be true or false` };
        }
      }
      return { ok: true, value: { ...parsed } as JsonValue };
    }
    case 'string-array': {
      let parsed: unknown = raw;
      if (typeof raw === 'string') {
        try {
          parsed = JSON.parse(raw);
        } catch {
          return { ok: false, error: 'Expected a JSON array of strings' };
        }
      }
      if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string')) {
        return { ok: false, error: 'Expected an array of strings' };
      }
      return { ok: true, value: [...parsed] as JsonValue };
    }
    case 'connection':
    case 'image-connection':
    case 'string':
    default: {
      if (typeof raw !== 'string') return { ok: false, error: 'Expected a string' };
      const trimmed = raw.trim();
      if (trimmed.length === 0) return { ok: true, value: undefined };
      return { ok: true, value: trimmed };
    }
  }
}

function listOverridePatch(
  baseValue: string[] | null | undefined,
  draftValue: string[] | null,
): string[] | null | undefined {
  const base = Array.isArray(baseValue) ? baseValue : null;
  if (draftValue === null) {
    return base !== null ? null : undefined;
  }
  if (base !== null && deepEqual(base, draftValue)) return undefined;
  if (base === null && draftValue.length === 0) return [];
  return [...draftValue];
}

export interface ChatSettingsPatch {
  patch: JsonObject;
  clear: string[];
}

/** Accumulate all pending chat settings changes into one patch + clear list. */
export function buildChatSettingsPatch(
  baseline: ChatSettings | null | undefined,
  draft: ChatSettingsDraft,
): ChatSettingsPatch {
  const baseValues = chatSettingValues(baseline);
  const patch: JsonObject = {};
  const clear: string[] = [];
  const baseConnection = typeof baseValues.connection_id === 'string' ? baseValues.connection_id : '';
  if (draft.connectionId !== baseConnection) {
    if (draft.connectionId === '') {
      if (baseConnection) clear.push('connection_id');
      else patch.connection_id = '';
    } else {
      patch.connection_id = draft.connectionId;
    }
  }
  // promptbook.refs is a creation snapshot (normal chat value, not an
  // inherited override): edit it directly, never clear back to profile.
  const basePromptbook = Array.isArray(baseValues['promptbook.refs'])
    ? baseValues['promptbook.refs'].map(String)
    : [];
  if (!deepEqual(basePromptbook, draft.promptbookRefs)) {
    patch['promptbook.refs'] = [...draft.promptbookRefs];
  }
  const regexIds = listOverridePatch(
    baseValues['regex.disabled'] as string[] | undefined,
    draft.disabledRegexIds,
  );
  if (regexIds === null) clear.push('regex.disabled');
  else if (regexIds !== undefined) patch['regex.disabled'] = regexIds;

  const baseOverrides: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(baseValues)) {
    if (RESERVED_CHAT_KEYS.has(key) || value === undefined) continue;
    baseOverrides[key] = cloneJson(value as JsonValue);
  }
  for (const key of Object.keys(baseOverrides)) {
    if (!(key in draft.overrides)) {
      clear.push(key);
    } else if (!deepEqual(baseOverrides[key], draft.overrides[key])) {
      patch[key] = cloneJson(draft.overrides[key] as JsonValue);
    }
  }
  for (const key of Object.keys(draft.overrides)) {
    if (!(key in baseOverrides)) patch[key] = cloneJson(draft.overrides[key] as JsonValue);
  }
  return { patch, clear };
}

export function isChatSettingsDraftDirty(
  baseline: ChatSettings | null | undefined,
  draft: ChatSettingsDraft,
): boolean {
  const built = buildChatSettingsPatch(baseline, draft);
  return Object.keys(built.patch).length > 0 || built.clear.length > 0;
}

export function isChatSettingsPatchEmpty(patch: ChatSettingsPatch): boolean {
  return Object.keys(patch.patch).length === 0 && patch.clear.length === 0;
}

// --- Party roster draft ------------------------------------------------------

export type PartyOrder = 'roster' | 'random';
export type PartyResponseMode = 'individual' | 'individual-turn' | 'grouped';
export type UniverseReactionMode = 'off' | 'user' | 'grouped' | 'individual';

export interface PartyRosterDraft {
  user: { name: string; character_id: string };
  members: PartyMemberInputStrict[];
  order: PartyOrder;
  response_mode: PartyResponseMode;
  universe_reaction: UniverseReactionMode;
}

export const PARTY_RESPONSE_MODE_OPTIONS: Array<{ label: string; value: PartyResponseMode }> = [
  { label: 'Individual (one block per member)', value: 'individual' },
  { label: 'Individual turn (all members in a turn)', value: 'individual-turn' },
  { label: 'Grouped (shared party block)', value: 'grouped' },
];

export const UNIVERSE_REACTION_OPTIONS: Array<{ label: string; value: UniverseReactionMode }> = [
  { label: 'Off', value: 'off' },
  { label: 'After user turns', value: 'user' },
  { label: 'Grouped', value: 'grouped' },
  { label: 'Individual', value: 'individual' },
];

export const PARTY_ORDER_OPTIONS: Array<{ label: string; value: PartyOrder }> = [
  { label: 'Roster order', value: 'roster' },
  { label: 'Random order', value: 'random' },
];

export const PARTY_MEMBER_MODE_OPTIONS: Array<{ label: string; value: 'normal' | 'sticky' }> = [
  { label: 'Normal', value: 'normal' },
  { label: 'Sticky', value: 'sticky' },
];

function normalizeMember(member: PartyMemberInputStrict): PartyMemberInputStrict {
  return {
    id: member.id,
    character_id: member.character_id,
    connection_id: member.connection_id ?? '',
    name: member.name,
    trigger_mode: member.trigger_mode === 'sticky' ? 'sticky' : 'normal',
    triggers: Array.isArray(member.triggers) ? [...member.triggers] : [],
    toggles: isPlainObject(member.toggles) ? { ...member.toggles } : {},
    toggle_state: isPlainObject(member.toggle_state) ? cloneJson(member.toggle_state) : {},
    overrides: isPlainObject(member.overrides) ? cloneJson(member.overrides) : {},
    enabled: member.enabled ?? true,
    present: member.present ?? false,
  };
}

export function createPartyRosterDraft(roster: Party | null | undefined): PartyRosterDraft {
  return {
    user: {
      name: roster?.user?.name ?? '',
      character_id: roster?.user?.character_id ?? '',
    },
    members: Array.isArray(roster?.members)
      ? roster.members.map((member) => normalizeMember(member as unknown as PartyMemberInputStrict))
      : [],
    order: roster?.order === 'random' ? 'random' : 'roster',
    response_mode:
      roster?.response_mode === 'individual-turn' || roster?.response_mode === 'grouped'
        ? roster.response_mode
        : 'individual',
    universe_reaction:
      roster?.universe_reaction === 'off' ||
      roster?.universe_reaction === 'user' ||
      roster?.universe_reaction === 'individual'
        ? roster.universe_reaction
        : 'grouped',
  };
}

/** Full PUT body for the party roster aggregate (server requires all fields). */
export function buildPartyPutInput(
  draft: PartyRosterDraft,
  expectedRevision?: number,
): PartyPutInput {
  const body: PartyPutInput = {
    user: { name: draft.user.name, character_id: draft.user.character_id },
    members: draft.members.map((member) => normalizeMember(member)),
    order: draft.order,
    response_mode: draft.response_mode,
    universe_reaction: draft.universe_reaction,
  };
  if (expectedRevision !== undefined) body.expected_revision = expectedRevision;
  return body;
}

export function isPartyDraftDirty(
  baseline: Party | null | undefined,
  draft: PartyRosterDraft,
): boolean {
  const base = createPartyRosterDraft(baseline);
  const current: PartyRosterDraft = {
    user: { name: draft.user.name, character_id: draft.user.character_id },
    members: draft.members.map((member) => normalizeMember(member)),
    order: draft.order,
    response_mode: draft.response_mode,
    universe_reaction: draft.universe_reaction,
  };
  return !deepEqual(base, current);
}

export function parseTriggerList(text: string): string[] {
  return text
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function formatTriggerList(triggers: readonly string[] | undefined): string {
  return Array.isArray(triggers) ? triggers.join(', ') : '';
}

export function newPartyMemberId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `member-${Date.now().toString(36)}-${random}`;
}
