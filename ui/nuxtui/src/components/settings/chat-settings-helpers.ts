// Pure registry, draft/diff, validation, and regex-rule helpers for the
// `chat.settings` dialog. Only keys explicitly declared in CHAT_SETTING_DEFS
// are rendered, validated, or diffed; reserved/creation-only/unknown keys are
// never exposed as editable fields.
//
// Draft model: values are typed baseline values from the server (`numbers`,
// `booleans`, arrays, bool-map objects) while in-progress text inputs may hold
// raw strings. Parsing/validation normalize both forms, so a numeric string
// equal to a numeric baseline is not dirty.
import type { JsonObject, JsonValue } from '@/contracts/common';
import type { ConnectionDTO, RuleSet } from '@/contracts/wire.generated';
import { connectionTypeWord } from '@/stores/connections-core';
import { SPEECH_READ_OPTIONS } from '@/stores/profile-config-core';
import { cloneValue, isRecord, jsonEqual } from '@/stores/helpers';

export type ChatSettingsTab = 'general' | 'history' | 'images' | 'speech' | 'regex';

export const CHAT_SETTINGS_TABS: readonly ChatSettingsTab[] = [
  'general',
  'history',
  'images',
  'speech',
  'regex',
] as const;

export const CHAT_SETTING_TAB_LABELS: Record<ChatSettingsTab, string> = {
  general: 'General',
  history: 'History',
  images: 'Images',
  speech: 'Speech',
  regex: 'Regex',
};

export const CHAT_NAME_MAX_LENGTH = 200;

// Reka Select/Combobox forbids empty-string item values; selects use a
// non-empty sentinel for the "Inherit" (unset override) choice.
export const INHERIT_SELECT_VALUE = '__inherit__';

export type ChatSettingValueType =
  | 'ref-array'
  | 'string-array'
  | 'int'
  | 'float-positive'
  | 'bool'
  | 'bool-map'
  | 'string';

export interface ChatSettingDef {
  key: string;
  section: ChatSettingsTab;
  type: ChatSettingValueType;
  label: string;
  hint: string;
  /** Minimum integer bound for `int` settings. */
  min?: number;
  /** Which connections a connection setting takes. */
  connectionKind?: 'any' | 'chat' | 'tts';
  /** Choices of a `string` setting shown as a select. */
  choices?: readonly { label: string; value: string }[];
  /** Suggestion catalog for ref-array keys. */
  optionSource?: 'promptbook';
}

/** Explicit registry mirroring the server-supported chat settings keys. */
export const CHAT_SETTING_DEFS: readonly ChatSettingDef[] = Object.freeze([
  // General (name + read-only connection summary are owned by the dialog).
  {
    key: 'promptbook.refs',
    section: 'general',
    type: 'ref-array',
    label: 'Promptbook extras',
    hint: 'Extra promptbook entries for this chat. Absent inherits profile promptbook defaults.',
    optionSource: 'promptbook',
  },
  {
    key: 'context.settings.max_tokens',
    section: 'general',
    type: 'int',
    label: 'Max tokens',
    hint: 'Maximum context tokens for chat prompts.',
    min: 1,
  },
  {
    key: 'context.settings.rebuild_turns',
    section: 'general',
    type: 'int',
    label: 'Rebuild turns',
    hint: 'Recent turns kept unsummarized when rebuilding context.',
    min: 0,
  },
  {
    key: 'toggles.instructions',
    section: 'general',
    type: 'bool-map',
    label: 'Instruction toggles',
    hint: 'JSON map of named booleans for instruction set toggles.',
  },
  {
    key: 'toggles.promptbook',
    section: 'general',
    type: 'bool-map',
    label: 'Promptbook toggles',
    hint: 'JSON map of named booleans for promptbook entry toggles.',
  },
  {
    key: 'actions.toggles.db',
    section: 'general',
    type: 'bool',
    label: 'DB action toggle',
    hint: 'Allow DB commands to update extension records for this chat.',
  },

  // History (no branch settings exist; branch creation starts in the timeline).
  {
    key: 'history.main_turns',
    section: 'history',
    type: 'int',
    label: 'Main turns',
    hint: 'Whole turns included in the main prompt context.',
    min: 1,
  },
  {
    key: 'history.older_turns',
    section: 'history',
    type: 'int',
    label: 'Older turns',
    hint: 'Additional older turns included in prompt context.',
    min: 1,
  },
  {
    key: 'history.main_images',
    section: 'history',
    type: 'int',
    label: 'Main images',
    hint: 'Images included from recent turns.',
    min: 1,
  },
  {
    key: 'history.older_images',
    section: 'history',
    type: 'int',
    label: 'Older images',
    hint: 'Images included from older turns.',
    min: 1,
  },

  // Images.
  {
    key: 'expressions.mode',
    section: 'general',
    type: 'string',
    label: 'Expression pictures',
    hint: 'Who picks the expression of a reply.',
    choices: [
      { label: 'Model, else keywords', value: 'auto' },
      { label: 'Model only', value: 'model' },
      { label: 'Keywords only', value: 'keywords' },
      { label: 'Off (by hand only)', value: 'off' },
    ],
  },
  {
    key: 'image.connection_id',
    section: 'images',
    type: 'string',
    label: 'Image connection',
    hint: 'Connection used for image generation (any connection type).',
    connectionKind: 'any',
  },
  {
    key: 'image.text_connection_id',
    section: 'images',
    type: 'string',
    label: 'Image text connection',
    hint: 'Chat connection used to expand image prompts.',
    connectionKind: 'chat',
  },
  {
    key: 'image.style',
    section: 'images',
    type: 'string',
    label: 'Image style',
    hint: 'Default style prompt appended to chat image requests.',
  },
  {
    key: 'image.auto_every',
    section: 'images',
    type: 'int',
    label: 'Automatic scene pictures',
    hint: 'A picture after every this many replies (0 = off). Each one costs a text call and an image.',
    min: 0,
  },
  {
    key: 'image.max_tokens',
    section: 'images',
    type: 'int',
    label: 'Image max tokens',
    hint: 'Maximum tokens for image prompt expansion.',
    min: 1,
  },
  {
    key: 'image.max_turns',
    section: 'images',
    type: 'int',
    label: 'Image max turns',
    hint: 'Turns of context included in image prompts.',
    min: 1,
  },
  {
    key: 'image.width',
    section: 'images',
    type: 'int',
    label: 'Width',
    hint: 'Default image width in pixels.',
    min: 1,
  },
  {
    key: 'image.height',
    section: 'images',
    type: 'int',
    label: 'Height',
    hint: 'Default image height in pixels.',
    min: 1,
  },
  {
    key: 'image.steps',
    section: 'images',
    type: 'int',
    label: 'Steps',
    hint: 'Default diffusion steps.',
    min: 1,
  },
  {
    key: 'image.cfg',
    section: 'images',
    type: 'float-positive',
    label: 'CFG scale',
    hint: 'Default classifier-free guidance scale (greater than 0).',
  },

  // Speech.
  {
    key: 'speech.connection_id',
    section: 'speech',
    type: 'string',
    label: 'Speech connection',
    hint: 'Connection that reads messages aloud.',
    connectionKind: 'tts',
  },
  {
    key: 'speech.read',
    section: 'speech',
    type: 'string',
    label: 'What to read',
    hint: 'Dialogue is the text in quotes.',
    choices: SPEECH_READ_OPTIONS,
  },
  {
    key: 'speech.narrator_voice',
    section: 'speech',
    type: 'string',
    label: 'Narrator voice',
    hint: 'Voice for text outside quotes.',
  },

  // Regex (per-chat enable/disable switches; authoring lives in Settings > Regex).
  {
    key: 'regex.disabled',
    section: 'regex',
    type: 'string-array',
    label: 'Disabled regex rules',
    hint: 'Rule ids disabled for this chat. Clearing removes the chat override.',
  },
]);

const CHAT_SETTING_DEF_MAP: Readonly<Record<string, ChatSettingDef>> = Object.freeze(
  Object.fromEntries(CHAT_SETTING_DEFS.map((def) => [def.key, def])),
);

export function chatSettingDef(key: string): ChatSettingDef | undefined {
  return CHAT_SETTING_DEF_MAP[key];
}

export function chatTabDefs(tab: ChatSettingsTab): ChatSettingDef[] {
  return CHAT_SETTING_DEFS.filter((def) => def.section === tab);
}

export function chatTabKeys(tab: ChatSettingsTab): string[] {
  return chatTabDefs(tab).map((def) => def.key);
}

export type ChatSettingsValues = Record<string, unknown>;

export interface SettingValidationOptions {
  /** When provided, connection-reference keys are validated against this list. */
  connections?: readonly ConnectionDTO[] | null;
}

export interface ConnectionSummary {
  text: string;
  source?: 'override' | 'inherited';
  warning: boolean;
  loading: boolean;
}

export interface SelectOption {
  label: string;
  value: string;
}

function hasOwnKey(values: unknown, key: string): boolean {
  // Use the `in` check so Vue reactive proxies track new-key additions
  // (Object.prototype.hasOwnProperty does not trigger the reactive `has` trap).
  return isRecord(values) && key in values;
}

/** Deep-clone a draft/baseline values map (drops undefined entries). */
export function cloneSettingsValues(
  values: ChatSettingsValues | null | undefined,
): ChatSettingsValues {
  const out: ChatSettingsValues = {};
  if (!isRecord(values)) return out;
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    out[key] = cloneValue(value);
  }
  return out;
}

/** Copy only registered keys present in server settings values. */
export function initialSettingsDraft(
  settingsValues: ChatSettingsValues | null | undefined,
): ChatSettingsValues {
  const out: ChatSettingsValues = {};
  if (!isRecord(settingsValues)) return out;
  for (const def of CHAT_SETTING_DEFS) {
    if (!hasOwnKey(settingsValues, def.key)) continue;
    const value = settingsValues[def.key];
    if (value === undefined) continue;
    out[def.key] = cloneValue(value);
  }
  return out;
}

/** True when `values` carries an override (key present with a defined value). */
export function hasOverride(
  key: string,
  values: ChatSettingsValues | null | undefined,
): boolean {
  if (!hasOwnKey(values, key)) return false;
  return (values as ChatSettingsValues)[key] !== undefined;
}

/** Return a new draft map with the key removed (clear-to-inherit). */
export function clearSettingOverride(
  values: ChatSettingsValues,
  key: string,
): ChatSettingsValues {
  const out: ChatSettingsValues = { ...values };
  delete out[key];
  return out;
}

// --- Scalar input parsing / formatting ---------------------------------------

/** Parse a finite number from a number or trimmed non-empty string; null on failure. */
export function parseNumberInput(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Parse an integer from a number or strict digit string; null on failure. */
export function parseIntegerInput(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!/^[+-]?\d+$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** Parse a bool-map from an object or JSON string; null on invalid shape. */
export function parseBooleanMapInput(value: unknown): Record<string, boolean> | null {
  let candidate: unknown = value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.length === 0) return null;
    try {
      candidate = JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }
  if (!isRecord(candidate)) return null;
  const out: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(candidate)) {
    if (typeof entry !== 'boolean') return null;
    out[key] = entry;
  }
  return out;
}

/** Format a bool-map object or raw JSON string for a textarea (stable key order). */
export function formatBooleanMapInput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return '';
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = value[key];
  try {
    return JSON.stringify(sorted, null, 2);
  } catch {
    return '';
  }
}

/** Format a numeric draft value (number or raw input string) for an input. */
export function formatNumberInput(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'string') return value;
  return '';
}

/** Format a text draft value for an input/textarea. */
export function formatTextInput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

/** Normalize a ref array: trimmed, non-empty, deduped strings; null when not an array of strings. */
export function normalizeRefArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') return null;
    const ref = raw.trim();
    if (ref.length > 0 && !out.includes(ref)) out.push(ref);
  }
  return out;
}

/** Normalize a string array (trimmed, non-empty, deduped); null when not an array of strings. */
export function normalizeStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') return null;
    const entry = raw.trim();
    if (entry.length > 0 && !out.includes(entry)) out.push(entry);
  }
  return out;
}

// --- Name normalization / validation -----------------------------------------

export function normalizeChatName(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/** Validate a chat name: trimmed non-empty and at most CHAT_NAME_MAX_LENGTH chars. */
export function validateChatName(value: unknown): string | null {
  const trimmed = normalizeChatName(value);
  if (trimmed.length === 0) return 'Chat name is required';
  if (trimmed.length > CHAT_NAME_MAX_LENGTH) {
    return `Chat name must be ${CHAT_NAME_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}

// --- Per-setting normalize / validate / diff ---------------------------------

export type SettingParseResult =
  | { ok: true; value: JsonValue }
  | { ok: false; error: string };

function invalid(def: ChatSettingDef, reason: string): SettingParseResult {
  return { ok: false, error: `${def.label} ${reason}` };
}

function normalizeSettingValue(
  def: ChatSettingDef,
  raw: unknown,
  options?: SettingValidationOptions,
): SettingParseResult {
  switch (def.type) {
    case 'string': {
      if (typeof raw !== 'string') return invalid(def, 'must be text.');
      const value = raw.trim();
      if (def.connectionKind && value.length > 0 && Array.isArray(options?.connections)) {
        const connection = options.connections.find((entry) => entry.id === value);
        if (!connection) return invalid(def, 'references a connection that is not available.');
        if (def.connectionKind !== 'any' && connection.type !== def.connectionKind) {
          return invalid(def, `must reference a ${connectionTypeWord(def.connectionKind)} connection.`);
        }
      }
      return { ok: true, value };
    }
    case 'ref-array': {
      const parsed = normalizeRefArray(raw);
      if (parsed === null) return invalid(def, 'must be a list of strings.');
      return { ok: true, value: parsed };
    }
    case 'string-array': {
      const parsed = normalizeStringArray(raw);
      if (parsed === null) return invalid(def, 'must be a list of strings.');
      return { ok: true, value: parsed };
    }
    case 'int': {
      const parsed = parseIntegerInput(raw);
      if (parsed === null) return invalid(def, 'must be a whole number.');
      if (def.min !== undefined && parsed < def.min) {
        return invalid(def, `must be at least ${def.min}.`);
      }
      return { ok: true, value: parsed };
    }
    case 'float-positive': {
      const parsed = parseNumberInput(raw);
      if (parsed === null) return invalid(def, 'must be a number.');
      if (parsed <= 0) return invalid(def, 'must be greater than 0.');
      return { ok: true, value: parsed };
    }
    case 'bool': {
      if (typeof raw !== 'boolean') return invalid(def, 'must be true or false.');
      return { ok: true, value: raw };
    }
    case 'bool-map': {
      const parsed = parseBooleanMapInput(raw);
      if (parsed === null) {
        return invalid(def, 'must be a JSON object mapping names to true or false.');
      }
      return { ok: true, value: parsed as JsonValue };
    }
    default:
      return { ok: false, error: `${def.label} uses an unsupported setting type.` };
  }
}

/** Parse a draft value for a registered key; validates type/range (plus refs when given). */
export function parseSettingDraftValue(
  key: string,
  raw: unknown,
  options?: SettingValidationOptions,
): SettingParseResult {
  const def = chatSettingDef(key);
  if (!def) return { ok: false, error: `Unknown setting "${key}".` };
  return normalizeSettingValue(def, raw, options);
}

/** Validate one registered key value; returns an error string or null when valid. */
export function validateSettingValue(
  key: string,
  raw: unknown,
  options?: SettingValidationOptions,
): string | null {
  const result = parseSettingDraftValue(key, raw, options);
  return result.ok ? null : result.error;
}

/** Validate every registered key present in the draft; returns errors keyed by setting key. */
export function validateSettingsDraft(
  draft: ChatSettingsValues | null | undefined,
  options?: SettingValidationOptions,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!isRecord(draft)) return errors;
  for (const def of CHAT_SETTING_DEFS) {
    if (!hasOverride(def.key, draft)) continue;
    const error = validateSettingValue(def.key, draft[def.key], options);
    if (error) errors[def.key] = error;
  }
  return errors;
}

/** True when the draft value for `key` differs from baseline (presence or canonical value). */
export function isSettingDirty(
  key: string,
  baseline: ChatSettingsValues | null | undefined,
  draft: ChatSettingsValues | null | undefined,
): boolean {
  const def = chatSettingDef(key);
  if (!def) return false;
  const baseHas = hasOverride(key, baseline);
  const draftHas = hasOverride(key, draft);
  if (!baseHas && !draftHas) return false;
  if (baseHas !== draftHas) return true;
  const baseParsed = normalizeSettingValue(def, (baseline as ChatSettingsValues)[key]);
  const draftParsed = normalizeSettingValue(def, (draft as ChatSettingsValues)[key]);
  if (baseParsed.ok && draftParsed.ok) return !jsonEqual(baseParsed.value, draftParsed.value);
  if (baseParsed.ok !== draftParsed.ok) return true;
  return !jsonEqual((baseline as ChatSettingsValues)[key], (draft as ChatSettingsValues)[key]);
}

/** Registered keys whose draft value differs from baseline (invalid values count as dirty). */
export function dirtySettingKeys(
  baseline: ChatSettingsValues | null | undefined,
  draft: ChatSettingsValues | null | undefined,
): string[] {
  return CHAT_SETTING_DEFS.filter((def) => isSettingDirty(def.key, baseline, draft)).map(
    (def) => def.key,
  );
}

export interface SettingsDraftDiff {
  patch: JsonObject;
  clear: string[];
}

/**
 * Diff a draft against the baseline over registered keys only:
 * - key removed from draft while baseline had it -> `clear`
 * - key present with a valid changed value -> `patch` (normalized typed value)
 * - equal to baseline (after normalization) -> omitted
 * - invalid draft values -> omitted here (field validation gates Save)
 */
export function settingsDraftDiff(
  baseline: ChatSettingsValues | null | undefined,
  draft: ChatSettingsValues | null | undefined,
): SettingsDraftDiff {
  const patch: JsonObject = {};
  const clear: string[] = [];
  for (const def of CHAT_SETTING_DEFS) {
    const baseHas = hasOverride(def.key, baseline);
    const draftHas = hasOverride(def.key, draft);
    if (!draftHas) {
      if (baseHas) clear.push(def.key);
      continue;
    }
    const parsed = normalizeSettingValue(def, (draft as ChatSettingsValues)[def.key]);
    if (!parsed.ok) continue;
    if (baseHas) {
      const baseParsed = normalizeSettingValue(def, (baseline as ChatSettingsValues)[def.key]);
      if (baseParsed.ok && jsonEqual(baseParsed.value, parsed.value)) continue;
    }
    patch[def.key] = parsed.value;
  }
  return { patch, clear };
}

/** Max of the supplied revision numbers (treats missing/invalid as 0). */
export function nextSettingsExpectedRevision(
  ...revisions: Array<number | null | undefined>
): number {
  let max = 0;
  for (const raw of revisions) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const value = Math.trunc(raw);
    if (value > max) max = value;
  }
  return max;
}

// --- Regex rule extraction ---------------------------------------------------

export type ChatRegexRuleSetName = 'request' | 'response' | 'display';

export interface ChatRegexRule {
  id: string;
  name: string;
  set: ChatRegexRuleSetName;
  summary?: string;
}

function previewRuleSummary(rule: Record<string, unknown>): string | undefined {
  const note = typeof rule.note === 'string' ? rule.note.trim() : '';
  if (note.length > 0) return note;
  const find = typeof rule.find === 'string' ? rule.find.trim() : '';
  if (find.length === 0) return undefined;
  return find.length > 48 ? `${find.slice(0, 45)}...` : find;
}

function collectRuleEntries(
  source: unknown,
  set: ChatRegexRuleSetName,
  out: ChatRegexRule[],
  seen: Set<string>,
): void {
  if (!Array.isArray(source)) return;
  for (const entry of source) {
    if (!isRecord(entry)) continue;
    const rawId = entry.id;
    if (typeof rawId !== 'string') continue;
    const id = rawId.trim();
    if (id.length === 0 || id.startsWith('legacy:')) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const rawName = entry.name;
    const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : id;
    const rule: ChatRegexRule = { id, name, set };
    const summary = previewRuleSummary(entry);
    if (summary) rule.summary = summary;
    out.push(rule);
  }
}

/**
 * Extract ordered per-chat regex rule switches. Universe card rules merge
 * before profile rules; within each source rules are ordered request then
 * response, in declaration order. Blank ids, non-string ids, and `legacy:*`
 * ids are skipped; duplicate ids keep the first occurrence. Card regex is
 * validated structurally because `Card.data.regex` is `unknown`.
 */
export function extractChatRegexRules(
  profileRules?: RuleSet | null,
  cardRegex?: unknown,
): ChatRegexRule[] {
  const out: ChatRegexRule[] = [];
  const seen = new Set<string>();
  if (isRecord(cardRegex)) {
    collectRuleEntries(cardRegex.request, 'request', out, seen);
    collectRuleEntries(cardRegex.response, 'response', out, seen);
    collectRuleEntries(cardRegex.display, 'display', out, seen);
  }
  if (isRecord(profileRules)) {
    collectRuleEntries(profileRules.request, 'request', out, seen);
    collectRuleEntries(profileRules.response, 'response', out, seen);
    collectRuleEntries(profileRules.display, 'display', out, seen);
  }
  return out;
}

/** Normalized disabled-rule ids from a draft/baseline values map. */
export function regexDisabledIds(values: ChatSettingsValues | null | undefined): string[] {
  if (!isRecord(values)) return [];
  const raw = values['regex.disabled'];
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const id = entry.trim();
    if (id.length > 0 && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Toggle one rule id in the disabled list (returns the next normalized list). */
export function toggleRegexRuleDisabled(
  currentDisabled: readonly string[] | null | undefined,
  ruleId: string,
  disabled: boolean,
): string[] {
  const id = typeof ruleId === 'string' ? ruleId.trim() : '';
  const current: string[] = [];
  for (const entry of currentDisabled ?? []) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed.length > 0 && !current.includes(trimmed)) current.push(trimmed);
  }
  if (id.length === 0) return current;
  if (disabled) {
    if (!current.includes(id)) current.push(id);
    return current;
  }
  return current.filter((entry) => entry !== id);
}
