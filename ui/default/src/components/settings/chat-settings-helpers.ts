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

export const CHAT_GENERAL_KEYS = [
  'context.settings.max_tokens',
  'context.settings.rebuild_turns',
  'toggles.instructions',
  'toggles.promptbook',
  'actions.toggles.db',
] as const;

export const CHAT_IMAGE_KEYS = [
  'image.connection_id',
  'image.max_tokens',
  'image.max_turns',
  'image.width',
  'image.height',
  'image.steps',
  'image.cfg',
] as const;

export const CHAT_HISTORY_KEYS = [
  'history.main_turns',
  'history.older_turns',
  'history.main_images',
  'history.older_images',
] as const;

export const CHAT_PARTY_KEYS = [
  'party.enabled',
  'party.response_connection_id',
  'party.generation_connection_id',
] as const;

/** Image override field keys (flat chat settings keys). */
export const IMAGE_OVERRIDE_FIELDS: readonly string[] = CHAT_IMAGE_KEYS;

const RESERVED_CHAT_KEYS = new Set([
  'connection_id',
  'promptbook.refs',
  'regex.disabled',
]);

export interface ChatSettingsDraft {
  connectionId: string;
  promptbookRefs: string[] | null;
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
    promptbookRefs: stringArray(values['promptbook.refs']),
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
  const refs = listOverridePatch(baseValues['promptbook.refs'] as string[] | undefined, draft.promptbookRefs);
  if (refs === null) clear.push('promptbook.refs');
  else if (refs !== undefined) patch['promptbook.refs'] = refs;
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
