// Pure registry, draft/diff, validation, and regex-rule helpers for the
// `chat.settings` dialog. Only keys explicitly declared in CHAT_SETTING_DEFS
// are rendered, validated, or diffed; reserved/creation-only/unknown keys are
// never exposed as editable fields.
//
// Draft model: values are typed baseline values from the server (`numbers`,
// `booleans`, arrays, bool-map objects) while in-progress text inputs may hold
// raw strings. Parsing/validation normalize both forms, so a numeric string
// equal to a numeric baseline is not dirty.
import { tokenPicks, type NumberPick } from '@/shared/number-picks';
import type { ChatStyle } from '@/shared/chat-style';
import { scopeFitsStyle } from '@/shared/instruction-scope';
import type { JsonObject, JsonValue } from '@/contracts/common';
import type { ConnectionDTO, RuleSet } from '@/contracts/wire.generated';
import { connectionTypeWord } from '@/stores/connections-core';
import { EXAMPLE_MODE_OPTIONS, INTERNET_PICTURE_OPTIONS, SPEECH_READ_OPTIONS } from '@/stores/profile-config-core';
import { MUSIC_MODE_OPTIONS } from '@/shared/music';
import { cloneValue, isRecord, jsonEqual } from '@/stores/helpers';
import { hasOwnRuleId } from './regex-core';
import { ownedId } from '@/composables/chat-characters';
import type { ChatCharacter } from '@/composables/chat-characters';

export type ChatSettingsTab = 'general' | 'prompts' | 'history' | 'images' | 'sound' | 'regex';

export const CHAT_SETTINGS_TABS: readonly ChatSettingsTab[] = [
  'general',
  'prompts',
  'history',
  'images',
  'sound',
  'regex',
] as const;

export const CHAT_SETTING_TAB_LABELS: Record<ChatSettingsTab, string> = {
  general: 'General',
  prompts: 'Prompts',
  history: 'History',
  images: 'Images',
  sound: 'Sound',
  regex: 'Regex',
};

export const CHAT_NAME_MAX_LENGTH = 200;

// Reka Select/Combobox forbids empty-string item values, so "None" has a name.
export const NO_CONNECTION_VALUE = '__none__';

export type ChatSettingValueType =
  | 'string-array'
  | 'int'
  | 'float-positive'
  | 'bool'
  | 'string';

export interface ChatSettingDef {
  key: string;
  section: ChatSettingsTab;
  type: ChatSettingValueType;
  label: string;
  hint: string;
  /** Common values offered under a number. */
  picks?: readonly NumberPick[];
  /** Integer bounds for `int` settings. */
  min?: number;
  max?: number;
  /** What 0 means: offered as the first pick, and said for a default of 0. */
  zero?: string;
  /**
   * The chat got its value from Settings when it was made and holds it; without
   * it the field is an override of a value read from Settings or the connection.
   */
  copied?: boolean;
  /** Which connections a connection setting takes. */
  connectionKind?: 'any' | 'chat' | 'tts' | 'music';
  /** Choices of a `string` setting shown as a select. */
  choices?: readonly { label: string; value: string }[];
}

/** Explicit registry mirroring the server-supported chat settings keys. */
export const CHAT_SETTING_DEFS: readonly ChatSettingDef[] = Object.freeze([
  // General (name and connection are owned by the dialog).
  {
    key: 'scroll.lore.percent',
    copied: true,
    section: 'general',
    type: 'int',
    label: 'Lore, percent of the context',
    hint: 'Grows with the context size of the connection.',
    zero: 'No limit',
    picks: [10, 20, 30, 50].map((value) => ({ label: `${value}%`, value })),
    min: 0,
    max: 80,
  },
  {
    key: 'scroll.lore.tokens',
    copied: true,
    section: 'general',
    type: 'int',
    label: 'Lore, tokens at most',
    hint: 'Stays the same with every connection.',
    zero: 'No limit',
    picks: tokenPicks([1024, 2048, 4096, 8192, 16384]),
    min: 0,
    max: 64000,
  },
  {
    key: 'scroll.recall.max_tokens',
    copied: true,
    section: 'general',
    type: 'int',
    label: 'Recall of old turns, tokens at most',
    hint: 'Quotes old turns that left the prompt when a new message touches on them.',
    zero: 'Off',
    picks: tokenPicks([1000, 2000, 4000, 8000]),
    min: 0,
    max: 64000,
  },
  {
    key: 'scroll.examples.mode',
    copied: true,
    section: 'general',
    type: 'string',
    label: 'Example messages',
    hint: 'How long the examples of the universe and of party members stay in the prompt.',
    choices: EXAMPLE_MODE_OPTIONS,
  },
  {
    key: 'scroll.examples.turns',
    copied: true,
    section: 'general',
    type: 'int',
    label: 'Repeat after, turns',
    hint: 'Automatic waits until one whole context size of story has passed.',
    zero: 'Automatic',
    min: 0,
  },
  {
    key: 'actions.toggles.db',
    section: 'general',
    type: 'bool',
    label: 'Let the AI change records',
    hint: 'Lets /db commands in replies change what this chat keeps, such as summaries.',
  },
  {
    key: 'actions.toggles.texts',
    section: 'general',
    type: 'bool',
    label: 'Let cards and the AI reword or shorten messages',
    hint: 'For /reword and compressed texts that a card or a reply asks for. What you type and your own rules always work.',
  },

  // History (no branch settings exist; branch creation starts in the timeline).
  {
    key: 'history.main_turns',
    section: 'history',
    type: 'int',
    label: 'Turns shown when a chat opens',
    hint: 'Only what the page loads. The prompt does not depend on it.',
    min: 1,
  },
  {
    key: 'history.older_turns',
    section: 'history',
    type: 'int',
    label: 'Turns added when scrolling back',
    hint: 'More loads further at once and takes a little longer.',
    min: 1,
  },
  {
    key: 'history.main_images',
    section: 'history',
    type: 'int',
    label: 'Pictures shown when a chat opens',
    hint: 'Only what the page loads.',
    min: 1,
  },
  {
    key: 'history.older_images',
    section: 'history',
    type: 'int',
    label: 'Pictures added when scrolling back',
    hint: 'Only what the page loads.',
    min: 1,
  },

  // Images.
  {
    key: 'expressions.mode',
    copied: true,
    section: 'general',
    type: 'string',
    label: 'Expression pictures',
    hint: 'Who picks the picture shown beside a reply.',
    choices: [
      { label: 'Model, else keywords', value: 'auto' },
      { label: 'Model only', value: 'model' },
      { label: 'Keywords only', value: 'keywords' },
      { label: 'Off (by hand only)', value: 'off' },
    ],
  },
  {
    key: 'chat.internet_pictures',
    copied: true,
    section: 'general',
    type: 'string',
    label: 'Pictures from the internet',
    hint: 'Pictures in messages that are not part of the app. Loading one tells its address that you read it.',
    choices: INTERNET_PICTURE_OPTIONS,
  },
  {
    key: 'image.connection_id',
    copied: true,
    section: 'images',
    type: 'string',
    label: 'Connection for pictures',
    hint: 'The service that makes the pictures of this chat.',
    connectionKind: 'any',
  },
  {
    key: 'image.text_connection_id',
    copied: true,
    section: 'images',
    type: 'string',
    label: 'Connection for descriptions',
    hint: 'The text model that describes the scene for a picture.',
    connectionKind: 'chat',
  },
  {
    key: 'image.style',
    section: 'images',
    type: 'string',
    label: 'Image style',
    hint: 'Added to every picture description of this chat, such as "watercolour, soft light".',
  },
  {
    key: 'image.auto_every',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Replies per picture',
    hint: 'Makes a picture after every this many replies. Each one costs a text call and an image.',
    zero: 'Off',
    min: 0,
  },
  {
    key: 'image.auto_max',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'At most',
    hint: 'Pictures you ask for yourself always work and do not count.',
    zero: 'No limit',
    min: 0,
  },
  {
    key: 'image.auto_turns',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'In this many turns',
    hint: 'In a chat of the party alone, every message is a turn.',
    min: 1,
  },
  {
    key: 'image.auto_rest',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Rest in turns',
    hint: 'No automatic picture in the next turns after one.',
    zero: 'No rest',
    min: 0,
  },
  {
    key: 'image.auto_per_speaker',
    copied: true,
    section: 'images',
    type: 'bool',
    label: 'Count each speaker alone',
    hint: 'The universe and each party member get a limit of their own. Off counts the whole chat.',
  },
  {
    key: 'image.scene_backgrounds',
    copied: true,
    section: 'images',
    type: 'bool',
    label: 'Make backgrounds of new places',
    hint: "When the card names a place that has no picture yet. Uses both connections above, and the limit counts them. They show with Settings > Appearance > Pictures > Pictures behind the messages.",
  },
  {
    key: 'image.scenes_per_place',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Backgrounds per place',
    hint: 'With more than one, each return to a place adds a view until there are this many, and they take turns.',
    zero: 'No limit',
    min: 0,
  },
  {
    key: 'image.max_tokens',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Longest description (tokens)',
    hint: 'Raise it when a thinking model returns nothing.',
    picks: tokenPicks([1024, 2048, 4096, 8192]),
    min: 1,
  },
  {
    key: 'image.max_turns',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Turns read for the description',
    hint: 'More gives more context and costs more.',
    min: 1,
  },
  {
    key: 'image.width',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Width',
    hint: 'In pixels. The model may round it.',
    min: 1,
  },
  {
    key: 'image.height',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Height',
    hint: 'In pixels. The model may round it.',
    min: 1,
  },
  {
    key: 'image.steps',
    copied: true,
    section: 'images',
    type: 'int',
    label: 'Steps',
    hint: 'More steps take longer and add detail, up to a point. For picture programs on your computer; a cloud model picks its own.',
    min: 1,
  },
  {
    key: 'image.cfg',
    copied: true,
    section: 'images',
    type: 'float-positive',
    label: 'CFG scale',
    hint: 'How closely the picture follows the description. Higher is stricter and can look harsh; must be more than 0. For picture programs on your computer; a cloud model picks its own.',
  },

  // Speech.
  {
    key: 'speech.connection_id',
    copied: true,
    section: 'sound',
    type: 'string',
    label: 'Speech connection',
    hint: 'The speech service that reads this chat aloud.',
    connectionKind: 'tts',
  },
  {
    key: 'speech.auto',
    copied: true,
    section: 'sound',
    type: 'bool',
    label: 'Read new replies aloud',
    hint: 'Each new reply is read as soon as it is written, in the order of the story; older ones never are. With a paid speech service every reply costs. The voices of your browser are free.',
  },
  {
    key: 'speech.read',
    copied: true,
    section: 'sound',
    type: 'string',
    label: 'What to read',
    hint: 'Everything, or only the text in quotes.',
    choices: SPEECH_READ_OPTIONS,
  },
  {
    key: 'speech.narrator_voice',
    copied: true,
    section: 'sound',
    type: 'string',
    label: 'Narrator voice',
    hint: 'Voice for text outside quotes. Empty: the speaker reads everything.',
  },

  {
    key: 'music.mode',
    copied: true,
    section: 'sound',
    type: 'string',
    label: 'Who chooses the music',
    hint: 'The story chooses by the feeling of a reply, or by a music tag that a card or the promptbook entry Music trigger asks for. While music is on, a note beside the message field opens the player.',
    choices: MUSIC_MODE_OPTIONS,
  },
  {
    key: 'music.categories',
    copied: true,
    section: 'sound',
    type: 'string-array',
    label: 'From your music',
    hint: 'Which of your own tracks this chat plays. None chosen: all of them. Tracks of the universe always count.',
  },
  {
    key: 'music.connection_id',
    copied: true,
    section: 'sound',
    type: 'string',
    label: 'Connection for music',
    hint: 'The model that makes new tracks for this chat.',
    connectionKind: 'music',
  },
  {
    key: 'music.per_mood',
    copied: true,
    section: 'sound',
    type: 'int',
    label: 'Tracks of a mood',
    hint: 'While there are this many of a mood, no new one is made for it. They take turns.',
    zero: 'No limit',
    min: 0,
  },
  {
    key: 'music.auto_max',
    copied: true,
    section: 'sound',
    type: 'int',
    label: 'Most new tracks',
    hint: 'Tracks you ask for yourself always work and do not count.',
    zero: 'No limit',
    min: 0,
  },
  {
    key: 'music.auto_turns',
    copied: true,
    section: 'sound',
    type: 'int',
    label: 'In this many turns',
    hint: 'The turns that the number of new tracks counts in.',
    min: 1,
  },
  {
    key: 'music.auto_rest',
    copied: true,
    section: 'sound',
    type: 'int',
    label: 'Turns of rest',
    hint: 'No track is made by itself in the next turns after one.',
    zero: 'None',
    min: 0,
  },

  // Regex (per-chat enable/disable switches; authoring lives in Settings > Regex).
  {
    key: 'regex.disabled',
    section: 'regex',
    type: 'string-array',
    label: 'Disabled regex rules',
    hint: 'Rules turned off in this chat only.',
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

export interface SelectOption {
  label: string;
  value: string;
  /** What a look at it shows. */
  text?: string;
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

/**
 * Copied settings whose value in the chat is not the one a new chat gets now.
 * Setting them back is a clear: the server copies the current default again.
 */
export function changedFromDefaults(
  values: ChatSettingsValues | null | undefined,
  defaultOf: (key: string) => unknown,
): string[] {
  return CHAT_SETTING_DEFS.filter(({ key, copied, type }) => {
    if (!copied || !hasOverride(key, values)) return false;
    const now = defaultOf(key) ?? (type === 'string' ? '' : undefined);
    return isSettingDirty(key, { [key]: now }, values);
  }).map(({ key }) => key);
}

/** Return a new draft map with the key removed (clear). */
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

/** One switchable instruction set of the chat's universe card. */
export interface InstructionToggle {
  name: string;
  /** What the card says when the chat does not. */
  initial: boolean;
  /** What to show for it when that is not the name. */
  label?: string;
  text?: string;
}

/** What the card says about a set; the server leaves `default_toggle` out when it is off. */
export function instructionInitial(set: { default_toggle?: boolean | null }): boolean {
  return set.default_toggle === true;
}

export function instructionToggles(
  sets: readonly { name?: string; label?: string; instructions?: string; default_toggle?: boolean | null; required?: boolean | null; scope?: string[] | null }[],
  style: ChatStyle,
): InstructionToggle[] {
  const byName = new Map<string, InstructionToggle>();
  for (const set of sets) {
    if (set.name && !set.required && scopeFitsStyle(set.scope, style)) {
      byName.set(set.name, { name: set.name, initial: instructionInitial(set), ...(set.label && { label: set.label }), ...(set.instructions && { text: set.instructions }) });
    }
  }
  return [...byName.values()];
}

/** The map with these names switched; a value equal to the default is not kept. */
export function withToggles(
  value: unknown,
  sets: readonly { name: string; initial: boolean }[],
  on: boolean,
): Record<string, boolean> {
  const next = { ...parseBooleanMapInput(value) };
  for (const { name, initial } of sets) {
    if (on === initial) delete next[name];
    else next[name] = on;
  }
  return next;
}

/** `withToggles` for one name; null when nothing is left to keep. */
export function withToggle(
  value: unknown,
  name: string,
  on: boolean,
  initial: boolean,
): Record<string, boolean> | null {
  const next = withToggles(value, [{ name, initial }], on);
  return Object.keys(next).length > 0 ? next : null;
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
      if (def.max !== undefined && parsed > def.max) {
        return invalid(def, `must be at most ${def.max}.`);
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
  /** Switched off where it is written, so a chat cannot run it. */
  off?: boolean;
  /** The character whose card has it. */
  owner?: string;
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
  character?: ChatCharacter,
): void {
  if (!Array.isArray(source)) return;
  for (const entry of source) {
    if (!isRecord(entry)) continue;
    if (!hasOwnRuleId(entry.id)) continue;
    const id = character ? ownedId(character.id, entry.id.trim()) : entry.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const rawName = entry.name;
    const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : id;
    const rule: ChatRegexRule = { id, name, set };
    const summary = previewRuleSummary(entry);
    if (summary) rule.summary = summary;
    if (entry.enabled === false) rule.off = true;
    if (character) rule.owner = character.name;
    out.push(rule);
  }
}

/**
 * Extract ordered per-chat regex rule switches. Universe card rules merge
 * before those of the characters, then profile rules; within each source rules are ordered request then
 * response, in declaration order. Blank ids, non-string ids, and `legacy:*`
 * ids are skipped; duplicate ids keep the first occurrence. Card regex is
 * validated structurally because `Card.data.regex` is `unknown`.
 */
export function extractChatRegexRules(
  profileRules?: RuleSet | null,
  cardRegex?: unknown,
  characters: readonly ChatCharacter[] = [],
): ChatRegexRule[] {
  const out: ChatRegexRule[] = [];
  const seen = new Set<string>();
  if (isRecord(cardRegex)) {
    collectRuleEntries(cardRegex.request, 'request', out, seen);
    collectRuleEntries(cardRegex.response, 'response', out, seen);
    collectRuleEntries(cardRegex.display, 'display', out, seen);
  }
  for (const character of characters) {
    const { regex } = character.data;
    if (!isRecord(regex)) continue;
    for (const set of ['request', 'response', 'display'] as const) {
      collectRuleEntries(regex[set], set, out, seen, character);
    }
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
