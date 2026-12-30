import { MUSIC_MODE_OPTIONS } from '../shared/music';
import { PROFILE_HELP } from './profile-config-help';
import { AUTO_PICTURE_GROUP } from './auto-pictures';
import type { ConnectionDTO, ProfileConfigPatchRequestStrict } from '../contracts/wire.generated';
import { tokenPicks, type NumberPick } from '@/shared/number-picks';
import type { UnitKind } from '@/shared/units';
import { cloneValue, deleteByPath, getByPath, isRecord, jsonEqual, setByPath } from './helpers';
import {
  CONNECTION_ROLE_KEYS,
  PARTY_ROLE_PAIR_MESSAGE,
  ROLE_DEFAULT_DEFS,
  overlayDraftOnEffective,
  validateRoleValues,
} from './settings-core';
import type { RoleKind } from './settings-core';
import type { FieldIssue } from './types';

export type { FieldIssue };

// Pure profile form configuration model: tab-owned leaf catalog, sparse stored
// draft helpers, patch/clear builder, validation, conflict snapshot
// normalization, provenance helpers, effective summaries, and advanced raw JSON
// ownership checks. No Vue/sync/Dexie imports.

export const PROFILE_FORM_TABS = [
  'defaults',
  'new-chats',
  'prompts',
  'global-queue',
  'images',
  'scroll',
  'compression',
] as const;
export type ProfileFormTab = (typeof PROFILE_FORM_TABS)[number];

export const PROFILE_CONFIG_DRAFT_KIND = 'profile_config';

export type ProfileFieldControl =
  | 'string'
  | 'textarea'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'select'
  | 'connection'
  | 'character'
  | 'promptbook-refs'
  | 'lorebook-refs'
  | 'keyword-list'
  | 'mood-list'
  | 'world-triggers'
  | 'music-categories'
  | 'voice'
  | 'engines';

export interface ProfileFieldOption {
  label: string;
  value: string;
  /** Other saved values that mean this option. */
  also?: readonly string[];
}

export interface ProfileFieldDef {
  path: string;
  tab: ProfileFormTab;
  section: string;
  /** Title of the group of fields it sits in inside its section. */
  subgroup?: string;
  /** Full name, used where no title is in view: errors, summaries, screen readers. */
  label: string;
  /** What shows under that title: the label without the words the title says. */
  groupLabel?: string;
  control: ProfileFieldControl;
  help?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  /** A select of few options shown as buttons. */
  quick?: boolean;
  /** A text whose default stands in the field to be edited; '' stores nothing. */
  prefill?: boolean;
  /** Common values offered under a number field. */
  picks?: readonly NumberPick[];
  /** Shown and entered in a fitting unit; stored in seconds or bytes. */
  unit?: UnitKind;
  options?: readonly ProfileFieldOption[];
  /** A select that only turns something on or off, shown as a switch. */
  toggle?: { on: string; off: string };
  roleKind?: RoleKind;
  pair?: boolean;
}

export const FINAL_ROLE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'System', value: 'system' },
  { label: 'User', value: 'user' },
  { label: 'Assistant', value: 'assistant' },
];

export const IMAGE_FOCUS_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Free', value: 'free' },
  { label: 'Blank', value: 'blank' },
  { label: 'Environment', value: 'env' },
  { label: 'User', value: 'user' },
  { label: 'NPC', value: 'npc' },
  { label: 'Active', value: 'active' },
];

export const COMPRESSION_ENGINE_IDS = ['server', 'browser', 'llm'] as const;
export type CompressionEngineId = (typeof COMPRESSION_ENGINE_IDS)[number];

export interface CompressionEngineEntry {
  id: CompressionEngineId;
  enabled: boolean;
}

/**
 * Strict `compression.engines` validation mirroring server `reqEngines`:
 * an array of `{id, enabled}` objects only, ids server|browser|llm, no
 * duplicates. Returns an error message or null.
 */
export function compressionEnginesError(value: unknown): string | null {
  if (!Array.isArray(value)) return 'Compression engines must be a list of engines.';
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const entry: unknown = value[index];
    if (!isRecord(entry)) return `Compression engines[${index}] must be an engine object.`;
    for (const key of Object.keys(entry)) {
      if (key !== 'id' && key !== 'enabled') {
        return `Compression engines[${index}].${key} is not a known engine key.`;
      }
    }
    const id = entry.id;
    if (!(COMPRESSION_ENGINE_IDS as readonly unknown[]).includes(id)) {
      return `Compression engines[${index}].id must be one of: ${COMPRESSION_ENGINE_IDS.join(', ')}.`;
    }
    const engine = id as CompressionEngineId;
    if (seen.has(engine)) return `Compression engines[${index}].id duplicates engine ${engine}.`;
    seen.add(engine);
    if (typeof entry.enabled !== 'boolean') {
      return `Compression engines[${index}].enabled must be true or false.`;
    }
  }
  return null;
}

export const COMPRESSION_LLM_CONNECTION_PATH = 'compression.llm.connection_id';

export const COMPRESSION_LLM_MODE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Trim (keeps the wording)', value: 'trim' },
  { label: 'Summary (rewrites the turn)', value: 'summary' },
];

/** Parse a candidate engines leaf into typed entries; null when malformed. */
export function parseCompressionEngines(value: unknown): CompressionEngineEntry[] | null {
  if (compressionEnginesError(value) !== null) return null;
  return (value as CompressionEngineEntry[]).map((entry) => ({
    id: entry.id,
    enabled: entry.enabled,
  }));
}

/**
 * True when the browser engine is on in these values. Order does not matter
 * here: behind a server engine the browser still polls, and the server hands it
 * work only while its own engine cannot compress.
 */
export function browserEngineEnabled(
  values: Record<string, unknown> | null | undefined,
): boolean {
  const engines = parseCompressionEngines(getByPath(values ?? {}, 'compression.engines'));
  return engines?.some((entry) => entry.id === 'browser' && entry.enabled) ?? false;
}

export interface ManualCompressionInput {
  /** Effective profile values. */
  values: Record<string, unknown>;
  /** Administrator's server switch and server readiness; null until loaded. */
  serverAvailable: boolean | null;
  serverReady: boolean | null;
  /** What somebody has to change first, '' for nothing: `server_compression_block`. */
  serverBlock: string;
  /** This browser can run the compression worker. */
  browserSupported: boolean;
}

export type ManualCompressionChoice =
  /** `preview`: the server compresses (server engine or LLM method). */
  { method: 'preview' | 'browser'; hint: ''; block: '' } | { method: null; hint: string; block: string };

/**
 * The method a manual compression uses: the first usable entry of
 * `compression.engines`, mirroring which engines the server would run. Unknown
 * (not yet loaded) settings leave the decision to the server.
 */
export function selectManualCompression(input: ManualCompressionInput): ManualCompressionChoice {
  const { values, serverAvailable } = input;
  const engines = parseCompressionEngines(getByPath(values, 'compression.engines'));
  const use = (method: 'preview' | 'browser'): ManualCompressionChoice => ({ method, hint: '', block: '' });
  if (serverAvailable === null || engines === null) return use('preview');
  let block = '';
  let hint = 'Turn a compression method on in Settings > Compression.';
  for (const { id, enabled } of engines) {
    if (!enabled) continue;
    if (id === 'browser') {
      if (input.browserSupported) return use('browser');
      hint = 'This browser cannot run the browser engine. Turn another method on in Settings > Compression.';
    } else if (id === 'llm') {
      const connection = getByPath(values, COMPRESSION_LLM_CONNECTION_PATH);
      if (typeof connection === 'string' && connection.trim()) return use('preview');
      hint = 'Pick a connection for the LLM method in Settings > Compression.';
    } else if (!serverAvailable) {
      hint =
        'Server compression is turned off by the administrator. Turn another method on in Settings > Compression.';
    } else if (
      getByPath(values, 'compression.use_server') === false ||
      getByPath(values, 'compression.server_profile') === 'off'
    ) {
      hint = 'Turn server compression or another method on in Settings > Compression.';
    } else if (input.serverReady === false && input.serverBlock === 'not_installed') {
      block = input.serverBlock;
      hint =
        'The server compresses with the companion, an optional program that is not installed. Install it, or turn another method on in Settings > Compression.';
    } else if (input.serverReady === false && input.serverBlock === 'off') {
      block = input.serverBlock;
      hint =
        'The server compresses with the companion, an optional program that an administrator has switched off. Turn another method on in Settings > Compression.';
    } else if (input.serverReady === false) {
      hint =
        'Server compression is not working right now. Try again later, or turn another method on in Settings > Compression.';
    } else {
      return use('preview');
    }
  }
  return { method: null, hint, block };
}

export const COMPRESSION_PROFILE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Off', value: 'off' },
  { label: 'Light', value: 'light' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'Strong', value: 'strong' },
  { label: 'Custom', value: 'custom' },
];

/**
 * For a connection's prompt budget shortened turns are only in or out; how much
 * a turn is shortened is the compression settings' strength.
 */
const SCROLL_COMPRESSION_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Off', value: 'off' },
  { label: 'On', value: 'balanced', also: ['light', 'strong', 'custom'] },
];

export const SCROLL_TURN_GROUPING_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'A message and all its replies', value: 'full_round' },
  { label: 'Your message with the party, the main reply apart', value: 'party_rows' },
];

export const SCROLL_BUDGET_MODE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Simple', value: 'simple' },
  { label: 'Advanced', value: 'advanced' },
];

export const SCROLL_BUDGET_PRESET_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Auto', value: 'balanced' },
  { label: 'Traditional', value: 'traditional' },
];

export const SCROLL_CACHE_MODE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Auto', value: 'auto' },
  { label: 'On', value: 'on' },
  { label: 'Off', value: 'off' },
];

export const SCROLL_CACHE_BILLING_MODE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Pay as you go', value: 'payg' },
  { label: 'Subscription / credit', value: 'subscription' },
];

const SCROLL_CACHE_KEEPALIVE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'On', value: 'auto' },
  { label: 'Off', value: 'off' },
];

export const BUDGET_SHARE_PATHS = [
  'scroll.connection.budget.shares.reserved',
  'scroll.connection.budget.shares.verbatim',
  'scroll.connection.budget.shares.compression',
] as const;

export const BUDGET_SHARES_SUM_MESSAGE = 'The three percentages must total at most 100.';

const ROLE_FIELD_DEFS: ProfileFieldDef[] = ROLE_DEFAULT_DEFS.map((def) => ({
  path: def.key,
  tab: 'defaults',
  section: 'Default connections',
  label: def.label,
  control: 'connection',
  help: def.description,
  roleKind: def.kind,
  ...(def.pairGroup === 'party' ? { pair: true } : {}),
}));

export const GUIDED_OVERRIDE_KINDS = ['universe', 'scenario', 'greeting', 'character', 'lorebook', 'lore_entry', 'document', 'music'] as const;
export const GUIDED_OVERRIDE_LABELS: Record<(typeof GUIDED_OVERRIDE_KINDS)[number], string> = {
  universe: 'Universe',
  scenario: 'Scenario',
  greeting: 'Greeting',
  character: 'Character',
  lorebook: 'Lorebook',
  lore_entry: 'Lore entry',
  document: 'Lorebook from a document',
  music: 'Music tracks',
};
const GUIDED_OVERRIDE_FIELDS: ProfileFieldDef[] = GUIDED_OVERRIDE_KINDS.flatMap((kind) => [
  {
    path: `guided.${kind}.template`,
    tab: 'prompts' as const,
    section: 'Guided add',
    label: `${GUIDED_OVERRIDE_LABELS[kind]}: instruction`,
    groupLabel: 'Instruction',
    control: 'textarea' as const,
    prefill: true,
    help: 'What guided add asks the AI for. The text shown is what is used now. {{SCHEMA}} stands for the fields below; without it they are added at the end. Reset, or an empty field, brings the original back.',
  },
  {
    path: `guided.${kind}.schema`,
    tab: 'prompts' as const,
    section: 'Guided add',
    label: `${GUIDED_OVERRIDE_LABELS[kind]}: fields`,
    groupLabel: 'Fields',
    control: 'textarea' as const,
    prefill: true,
    help: 'Which fields the AI fills in, as a JSON schema. Change it only if you know the format. Reset, or an empty field, brings the original back.',
  },
]);

const IMAGE_FOCUS_INSTRUCTION_FIELDS: ProfileFieldDef[] = IMAGE_FOCUS_OPTIONS.map((option) => ({
  path: `prompting.image.focus_instructions.${option.value}`,
  tab: 'images',
  section: 'Image prompt',
  subgroup: 'What each choice tells the model',
  label: `Focus "${option.label}"`,
  control: 'textarea',
  help: 'What the text model is told about this choice.',
}));

export const EXPRESSION_MODE_OPTIONS = [
  { label: 'Model, else keywords', value: 'auto' },
  { label: 'Model only', value: 'model' },
  { label: 'Keywords only', value: 'keywords' },
  { label: 'Off (by hand only)', value: 'off' },
];

/** How long a card's example messages stay in the prompt. */
export const EXAMPLE_MODE_OPTIONS = [
  { label: 'Once', value: 'once' },
  { label: 'Always', value: 'always' },
  { label: 'Periodic', value: 'periodic' },
];

/** Limits on how far one reply may move the scene, from least to most. */
export const SCENE_ADVANCE_OPTIONS = [
  { label: 'None', value: 'none' },
  { label: 'Micro-beat', value: 'micro_beat' },
  { label: 'Half-beat', value: 'half_beat' },
  { label: 'Beat', value: 'beat' },
  { label: 'Full turn', value: 'full_turn' },
];

/** Pictures in messages that lie outside the app. */
export const INTERNET_PICTURE_OPTIONS = [
  { label: 'Ask first', value: 'ask' },
  { label: 'Always show', value: 'always' },
  { label: 'Never show', value: 'never' },
];

export const SPEECH_READ_OPTIONS = [
  { label: 'Everything', value: 'all' },
  { label: 'Dialogue only', value: 'dialogue' },
];

const RAW_PROFILE_FIELD_DEFS: ProfileFieldDef[] = [
  // Defaults, New chats and Prompts tabs --------------------------------------
  ...ROLE_FIELD_DEFS,
  {
    path: 'prompting.promptbook',
    tab: 'new-chats',
    section: 'Promptbook and lorebooks',
    label: 'Default promptbook entries',
    control: 'promptbook-refs',
  },
  {
    path: 'prompting.lorebook',
    tab: 'new-chats',
    section: 'Promptbook and lorebooks',
    label: 'Default lorebooks',
    control: 'lorebook-refs',
  },
  ...GUIDED_OVERRIDE_FIELDS,
  {
    path: 'chat.new_type',
    tab: 'new-chats',
    section: 'Start of a chat',
    label: 'Style of a new chat',
    control: 'select',
    options: [
      { label: 'Auto select', value: 'auto' },
      { label: 'Always narrative', value: 'story' },
      { label: 'Always free-form', value: 'party' },
    ],
  },
  {
    path: 'chat.internet_pictures',
    tab: 'new-chats',
    section: 'Start of a chat',
    label: 'Pictures from the internet',
    control: 'select',
    options: INTERNET_PICTURE_OPTIONS,
  },
  {
    path: 'party.chat.reading_speed',
    tab: 'new-chats',
    section: 'Start of a chat',
    label: 'Reading speed in a free-form party',
    groupLabel: 'Words a minute',
    control: 'number',
    min: 0,
  },
  {
    path: 'party.chat.world',
    tab: 'new-chats',
    section: 'Start of a chat',
    label: 'World in a free-form party',
    control: 'boolean',
  },
  {
    path: 'party.chat.world_triggers',
    tab: 'new-chats',
    section: 'Start of a chat',
    label: 'When the world takes a turn',
    control: 'world-triggers',
  },
  {
    path: 'party.user_character_id',
    tab: 'new-chats',
    section: 'Start of a chat',
    label: 'Your persona',
    control: 'character',
  },
  {
    path: 'prompting.scene.action_writer_enabled',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'Stored values the AI keeps',
    label: 'Let the AI add and change stored values',
    groupLabel: 'Let the AI edit them',
    control: 'boolean',
  },
  {
    path: 'prompting.scene.action_writer',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'Stored values the AI keeps',
    label: 'Text that teaches the /db commands',
    control: 'textarea',
  },
  {
    path: 'prompting.scene.image_model',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'Other texts',
    label: 'Image model name for prompts',
    control: 'string',
  },
  {
    path: 'prompting.scene.cot_instruction',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'End of the prompt',
    label: 'COT instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.scene.final_instruction',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'End of the prompt',
    label: 'Final instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.scene.final_role',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'End of the prompt',
    label: 'Final instruction role',
    groupLabel: 'Role',
    control: 'select',
    options: FINAL_ROLE_OPTIONS,
  },
  {
    path: 'prompting.scene.continue_instruction',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'Other texts',
    label: 'Continue instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.scene.draft_instruction',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'Other texts',
    label: 'Draft instruction',
    control: 'textarea',
  },
  {
    path: 'reword.instruction',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'Other texts',
    label: 'Rewording instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.scene.expression_writer',
    tab: 'prompts',
    section: 'Scene prompt',
    subgroup: 'Other texts',
    label: 'Expression instruction',
    control: 'textarea',
  },
  {
    path: 'speech.auto',
    tab: 'new-chats',
    section: 'Reading aloud',
    label: 'Read new replies aloud',
    control: 'boolean',
  },
  {
    path: 'speech.read',
    tab: 'new-chats',
    section: 'Reading aloud',
    label: 'What to read',
    control: 'select',
    options: SPEECH_READ_OPTIONS,
  },
  {
    path: 'speech.narrator_voice',
    tab: 'new-chats',
    section: 'Reading aloud',
    label: 'Narrator voice',
    control: 'voice',
  },
  {
    path: 'music.mode',
    tab: 'new-chats',
    section: 'Music',
    label: 'Who chooses the music',
    control: 'select',
    options: MUSIC_MODE_OPTIONS,
  },
  {
    path: 'music.categories',
    tab: 'new-chats',
    section: 'Music',
    label: 'From your music',
    control: 'music-categories',
  },
  {
    path: 'music.per_mood',
    tab: 'new-chats',
    section: 'Music',
    label: 'Tracks of a mood',
    control: 'integer',
    min: 0,
  },
  {
    path: 'music.auto_max',
    tab: 'new-chats',
    section: 'Music',
    label: 'Most new tracks',
    control: 'integer',
    min: 0,
  },
  {
    path: 'music.auto_turns',
    tab: 'new-chats',
    section: 'Music',
    label: 'In this many turns',
    control: 'integer',
    min: 1,
  },
  {
    path: 'music.auto_rest',
    tab: 'new-chats',
    section: 'Music',
    label: 'Turns of rest after a new track',
    control: 'integer',
    min: 0,
  },
  {
    path: 'prompting.music.moods',
    tab: 'prompts',
    section: 'Music prompt',
    label: 'Moods and how they sound',
    control: 'mood-list',
  },
  {
    path: 'prompting.music.style',
    tab: 'prompts',
    section: 'Music prompt',
    label: 'Music style',
    control: 'textarea',
  },
  {
    path: 'expressions.mode',
    tab: 'new-chats',
    section: 'Expressions',
    label: 'Who picks the expression',
    control: 'select',
    options: EXPRESSION_MODE_OPTIONS,
  },
  {
    path: 'expressions.several',
    tab: 'new-chats',
    section: 'Expressions',
    label: 'Several pictures of one expression',
    control: 'select',
    options: [
      { label: 'Show the first', value: 'first' },
      { label: 'Show a random one', value: 'random' },
    ],
  },
  {
    path: 'expressions.keywords',
    tab: 'new-chats',
    section: 'Expressions',
    label: 'Expression keywords',
    groupLabel: 'Keywords',
    control: 'keyword-list',
  },
  {
    path: 'prompting.universe.reactions',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'Reactions',
    label: 'Extra rules for reactions',
    groupLabel: 'Extra rules',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_header',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'Around the party replies',
    label: 'Line before the party replies',
    groupLabel: 'Line before',
    control: 'string',
  },
  {
    path: 'prompting.universe.party_footer',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'Around the party replies',
    label: 'Line after the party replies',
    groupLabel: 'Line after',
    control: 'string',
  },
  {
    path: 'prompting.universe.party_post',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'Reactions',
    label: 'Instruction for reactions',
    groupLabel: 'Instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_post_name',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'Reactions',
    label: 'Heading of the instruction for reactions',
    groupLabel: 'Heading',
    control: 'string',
  },
  {
    path: 'prompting.universe.chat_turn',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'Reactions',
    label: 'Instruction for a turn in a free-form party',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_cot',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'End of the prompt',
    label: 'COT instruction for reactions',
    groupLabel: 'COT instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_final',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'End of the prompt',
    label: 'Final instruction for reactions',
    groupLabel: 'Final instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_final_name',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'End of the prompt',
    label: 'Heading of the final instruction',
    groupLabel: 'Heading',
    control: 'string',
  },
  {
    path: 'party.world_advance',
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'How far a reaction may move the scene',
    label: 'How far a reaction may move the scene',
    groupLabel: 'At most',
    control: 'select',
    options: SCENE_ADVANCE_OPTIONS,
  },
  ...SCENE_ADVANCE_OPTIONS.map(({ label, value }): ProfileFieldDef => ({
    path: `prompting.advance.${value}`,
    tab: 'prompts',
    section: 'Universe prompt',
    subgroup: 'How far a reaction may move the scene',
    label: `Instruction for ${label}`,
    groupLabel: label,
    control: 'textarea',
  })),
  {
    path: 'prompting.party.single',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Instruction for one member',
    control: 'textarea',
  },
  {
    path: 'prompting.party.single_sticky',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Instruction for one who stays',
    control: 'textarea',
  },
  {
    path: 'prompting.party.single_asked',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Instruction for Reply now',
    control: 'textarea',
  },
  {
    path: 'prompting.party.narrator',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'For the narrator: whose lines to leave out',
    control: 'textarea',
  },
  {
    path: 'prompting.party.single_chat',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Instruction in a free-form party',
    control: 'textarea',
  },
  {
    path: 'prompting.party.chat_answer',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Free-form party: somebody has to answer',
    control: 'textarea',
  },
  {
    path: 'prompting.party.chat_pass',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Free-form party: silence is allowed',
    control: 'textarea',
  },
  {
    path: 'prompting.party.chat_leave',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Free-form party: leaving the stage',
    control: 'textarea',
  },
  {
    path: 'prompting.party.group',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Instruction for the whole party',
    control: 'textarea',
  },
  {
    path: 'prompting.party.group_sticky',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Whose turn it is',
    label: 'Instruction for a party that stays',
    control: 'textarea',
  },
  {
    path: 'prompting.party.cot',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Before the reply',
    label: 'COT instruction for party members',
    groupLabel: 'COT instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.party.post',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Reminder',
    label: 'Reminder at the end',
    groupLabel: 'At the end',
    control: 'textarea',
  },
  {
    path: 'prompting.party.post_piggyback',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Reminder',
    label: 'Reminder when the connection is shared',
    groupLabel: 'When the connection is shared',
    control: 'textarea',
  },
  {
    path: 'prompting.party.example',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Background',
    label: 'Party example',
    control: 'textarea',
  },
  {
    path: 'prompting.party.member_info',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Background',
    label: 'Line before the descriptions',
    control: 'textarea',
  },
  {
    path: 'prompting.party.instruction_append',
    tab: 'prompts',
    section: 'Party prompt',
    subgroup: 'Background',
    label: 'Extra party instructions',
    control: 'textarea',
  },

  // Global queue tab ---------------------------------------------------------
  {
    path: 'generation.api_slots',
    tab: 'global-queue',
    section: 'Generation capacity',
    subgroup: 'Calls at once',
    label: 'Calls at once, in total (0 = no limit)',
    groupLabel: 'In total (0 = no limit)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.connection_slots',
    tab: 'global-queue',
    section: 'Generation capacity',
    subgroup: 'Calls at once',
    label: 'Calls at once per connection (0 = no limit)',
    groupLabel: 'Per connection (0 = no limit)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.max_global_jobs',
    tab: 'global-queue',
    section: 'Generation capacity',
    subgroup: 'Tasks at once',
    label: 'Tasks at once, in total',
    groupLabel: 'In total',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.max_chat_jobs',
    tab: 'global-queue',
    section: 'Generation capacity',
    subgroup: 'Tasks at once',
    label: 'Tasks at once per chat',
    groupLabel: 'Per chat',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.adaptive.enabled',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Slow down at rate limits',
    control: 'boolean',
  },
  {
    path: 'generation.adaptive.min_concurrency',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    subgroup: 'How many calls',
    label: 'Minimum calls at once',
    groupLabel: 'Minimum',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.adaptive.pool_max',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    subgroup: 'How many calls',
    label: 'Maximum calls at once (0 = no limit)',
    groupLabel: 'Maximum (0 = no limit)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.increment_timer_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    subgroup: 'How many calls',
    label: 'Try one more call after (seconds)',
    groupLabel: 'Try one more after (seconds)',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.adaptive.initial_cooldown_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    subgroup: 'After a refusal',
    label: 'First cooldown (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.max_cooldown_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    subgroup: 'After a refusal',
    label: 'Longest cooldown (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.max_retry_wait_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    subgroup: 'After a refusal',
    label: 'Longest wait asked for (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.max_attempts',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    subgroup: 'After a refusal',
    label: 'Tries per call',
    control: 'integer',
    min: 1,
  },

  // Images tab ---------------------------------------------------------------
  {
    path: 'image.auto_every',
    tab: 'images',
    section: 'Image defaults',
    subgroup: AUTO_PICTURE_GROUP,
    label: 'Automatic picture after this many replies',
    groupLabel: 'Replies per picture',
    control: 'integer',
    min: 0,
  },
  {
    path: 'image.auto_max',
    tab: 'images',
    section: 'Image defaults',
    subgroup: AUTO_PICTURE_GROUP,
    label: 'Most automatic pictures',
    groupLabel: 'At most',
    control: 'integer',
    min: 0,
  },
  {
    path: 'image.auto_turns',
    tab: 'images',
    section: 'Image defaults',
    subgroup: AUTO_PICTURE_GROUP,
    label: 'Turns the picture limit covers',
    groupLabel: 'In this many turns',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.auto_rest',
    tab: 'images',
    section: 'Image defaults',
    subgroup: AUTO_PICTURE_GROUP,
    label: 'Turns of rest after an automatic picture',
    groupLabel: 'Rest in turns',
    control: 'integer',
    min: 0,
  },
  {
    path: 'image.auto_per_speaker',
    tab: 'images',
    section: 'Image defaults',
    subgroup: AUTO_PICTURE_GROUP,
    label: 'Limit automatic pictures for each speaker',
    groupLabel: 'Count each speaker alone',
    control: 'boolean',
  },
  {
    path: 'image.scene_backgrounds',
    tab: 'images',
    section: 'Image defaults',
    subgroup: AUTO_PICTURE_GROUP,
    label: 'Make backgrounds of new places',
    control: 'boolean',
  },
  {
    path: 'image.scenes_per_place',
    tab: 'images',
    section: 'Image defaults',
    subgroup: AUTO_PICTURE_GROUP,
    label: 'Backgrounds per place',
    control: 'integer',
    min: 0,
  },
  {
    path: 'image.max_tokens',
    tab: 'images',
    section: 'Image defaults',
    subgroup: 'Picture description',
    label: 'Longest picture description (tokens)',
    groupLabel: 'Longest (tokens)',
    control: 'integer',
    picks: tokenPicks([1024, 2048, 4096, 8192]),
    min: 1,
  },
  {
    path: 'image.max_turns',
    tab: 'images',
    section: 'Image defaults',
    subgroup: 'Picture description',
    label: 'Turns read for the description',
    groupLabel: 'Turns read',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.width',
    tab: 'images',
    section: 'Image defaults',
    subgroup: 'Size and quality',
    label: 'Image width',
    groupLabel: 'Width',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.height',
    tab: 'images',
    section: 'Image defaults',
    subgroup: 'Size and quality',
    label: 'Image height',
    groupLabel: 'Height',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.steps',
    tab: 'images',
    section: 'Image defaults',
    subgroup: 'Size and quality',
    label: 'Image steps',
    groupLabel: 'Steps',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.cfg',
    tab: 'images',
    section: 'Image defaults',
    subgroup: 'Size and quality',
    label: 'Image CFG scale',
    groupLabel: 'CFG scale',
    control: 'number',
    min: 0,
  },
  {
    path: 'prompting.image.focus',
    tab: 'images',
    section: 'Image prompt',
    label: 'What pictures show',
    control: 'select',
    options: IMAGE_FOCUS_OPTIONS,
  },
  ...IMAGE_FOCUS_INSTRUCTION_FIELDS,
  {
    path: 'prompting.image.style',
    tab: 'images',
    section: 'Image prompt',
    label: 'Image style',
    control: 'textarea',
  },
  {
    path: 'prompting.image.textgen_pre',
    tab: 'images',
    section: 'Image prompt',
    subgroup: 'Around the scene',
    label: 'Instruction before the scene',
    groupLabel: 'Instruction before',
    control: 'textarea',
  },
  {
    path: 'prompting.image.textgen_post',
    tab: 'images',
    section: 'Image prompt',
    subgroup: 'Around the scene',
    label: 'Instruction after the scene',
    groupLabel: 'Instruction after',
    control: 'textarea',
  },
  {
    path: 'prompting.image.background',
    tab: 'images',
    section: 'Image prompt',
    subgroup: 'Around the scene',
    label: 'What a background shows',
    control: 'textarea',
  },

  // Scroll tab ---------------------------------------------------------------
  {
    path: 'scroll.turn_grouping',
    tab: 'scroll',
    section: 'Turn grouping',
    label: 'What counts as one turn',
    control: 'select',
    options: SCROLL_TURN_GROUPING_OPTIONS,
  },
  {
    path: 'scroll.party_turn_grouping',
    tab: 'scroll',
    section: 'Turn grouping',
    label: 'What counts as one turn, for the party',
    control: 'select',
    options: SCROLL_TURN_GROUPING_OPTIONS,
  },
  {
    path: 'scroll.lore.percent',
    tab: 'scroll',
    section: 'Lore budget',
    subgroup: 'All lore',
    label: 'Lore, percent of the context',
    groupLabel: 'Percent of the context',
    control: 'integer',
    min: 0,
    max: 80,
  },
  {
    path: 'scroll.lore.tokens',
    tab: 'scroll',
    section: 'Lore budget',
    subgroup: 'All lore',
    label: 'Lore, tokens at most',
    groupLabel: 'Tokens at most',
    control: 'integer',
    picks: tokenPicks([1024, 2048, 4096, 8192, 16384]),
    min: 0,
    max: 64000,
  },
  {
    path: 'scroll.lore.append_percent',
    tab: 'scroll',
    section: 'Lore budget',
    subgroup: 'Lore joining mid-chat',
    label: 'Lore joining mid-chat, percent',
    groupLabel: 'Percent',
    control: 'integer',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.lore.append_tokens',
    tab: 'scroll',
    section: 'Lore budget',
    subgroup: 'Lore joining mid-chat',
    label: 'Lore joining mid-chat, tokens',
    groupLabel: 'Tokens',
    control: 'integer',
    picks: tokenPicks([1024, 2048, 4096, 8192]),
    min: 0,
    max: 64000,
  },
  {
    path: 'scroll.lore.transient_percent',
    tab: 'scroll',
    section: 'Lore budget',
    subgroup: 'Use of the budget',
    label: 'Share for transient lore',
    control: 'integer',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.lore.allow_overage',
    tab: 'scroll',
    section: 'Lore budget',
    subgroup: 'Use of the budget',
    label: 'Let lore exceed its budget',
    groupLabel: 'Let lore exceed it',
    control: 'boolean',
  },
  {
    path: 'scroll.recall.max_tokens',
    tab: 'scroll',
    section: 'Recall',
    label: 'Recall of old turns, tokens at most',
    groupLabel: 'Tokens at most',
    control: 'integer',
    picks: [{ label: 'Off', value: 0 }, ...tokenPicks([1000, 2000, 4000, 8000])],
    min: 0,
    max: 64000,
  },
  {
    path: 'scroll.examples.mode',
    tab: 'scroll',
    section: 'Example messages',
    label: 'Example messages',
    groupLabel: 'Keep in the prompt',
    control: 'select',
    options: EXAMPLE_MODE_OPTIONS,
  },
  {
    path: 'scroll.examples.turns',
    tab: 'scroll',
    section: 'Example messages',
    label: 'Periodic: repeat after, turns',
    control: 'integer',
    picks: [{ label: 'Automatic', value: 0 }],
    min: 0,
  },
  {
    path: 'scroll.connection.budget.mode',
    tab: 'scroll',
    section: 'Context split',
    label: 'Context split',
    control: 'select',
    options: SCROLL_BUDGET_MODE_OPTIONS,
    quick: true,
  },
  {
    path: 'scroll.connection.budget.preset',
    tab: 'scroll',
    section: 'Context split',
    label: 'Preset',
    control: 'select',
    options: SCROLL_BUDGET_PRESET_OPTIONS,
    quick: true,
  },
  {
    path: 'scroll.connection.budget.cot',
    tab: 'scroll',
    section: 'Context split',
    label: 'COT',
    control: 'boolean',
  },
  {
    path: 'scroll.connection.budget.compression',
    tab: 'scroll',
    section: 'Context split',
    label: 'Compressed',
    control: 'select',
    options: SCROLL_COMPRESSION_OPTIONS,
  },
  {
    path: 'scroll.connection.budget.recent_rounds',
    tab: 'scroll',
    section: 'Context split',
    label: 'Recent verbatim turns',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.budget.rebuild_turns',
    tab: 'scroll',
    section: 'Context split',
    label: 'Rebuild after (turns)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.budget.shares.reserved',
    tab: 'scroll',
    section: 'Context split',
    label: 'Kept free, percent',
    groupLabel: 'Kept free',
    control: 'number',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.connection.budget.shares.verbatim',
    tab: 'scroll',
    section: 'Context split',
    label: 'Verbatim, percent',
    groupLabel: 'Verbatim',
    control: 'number',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.connection.budget.shares.compression',
    tab: 'scroll',
    section: 'Context split',
    label: 'Compressed, percent',
    groupLabel: 'Compressed',
    control: 'number',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.connection.cache.ttl_secs',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'How long it lasts',
    label: 'Provider cache lifetime (TTL)',
    unit: 'time',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.cache.death_secs',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'How long it lasts',
    label: 'Forget the built prompt after',
    unit: 'time',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.cache.previous_response_id',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'What the provider is sent',
    label: 'Send previous_response_id',
    control: 'select',
    options: [
      { label: 'Auto (sends nothing)', value: 'auto' },
      { label: 'On', value: 'on' },
      { label: 'Off', value: 'off' },
    ],
  },
  {
    path: 'scroll.connection.cache.prompt_cache_key',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'What the provider is sent',
    label: 'Send a prompt cache key',
    control: 'select',
    options: SCROLL_CACHE_MODE_OPTIONS,
  },
  {
    path: 'scroll.connection.cache.breakpoints',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'What the provider is sent',
    label: 'Cache breakpoints',
    control: 'select',
    options: SCROLL_CACHE_MODE_OPTIONS,
  },
  {
    path: 'scroll.connection.cache.breakpoint_ttl',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'What the provider is sent',
    label: 'Breakpoint lifetime (TTL)',
    control: 'select',
    options: [
      { label: '5 minutes', value: '5m' },
      { label: '1 hour', value: '1h' },
    ],
  },
  {
    path: 'scroll.connection.cache.billing_mode',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'How long it lasts',
    label: 'How the plan charges',
    control: 'select',
    options: SCROLL_CACHE_BILLING_MODE_OPTIONS,
  },
  {
    path: 'scroll.connection.cache.keepalive',
    tab: 'scroll',
    section: 'Prompt cache',
    subgroup: 'How long it lasts',
    label: 'Keep the cache alive',
    control: 'select',
    options: SCROLL_CACHE_KEEPALIVE_OPTIONS,
    toggle: { on: 'auto', off: 'off' },
  },

  // Compression tab -----------------------------------------------------------
  {
    path: 'compression.engines',
    tab: 'compression',
    section: 'Engines',
    label: 'Compression methods',
    control: 'engines',
  },
  {
    path: COMPRESSION_LLM_CONNECTION_PATH,
    tab: 'compression',
    section: 'LLM method',
    subgroup: 'Model',
    label: 'Connection',
    control: 'connection',
  },
  {
    path: 'compression.llm.mode',
    tab: 'compression',
    section: 'LLM method',
    subgroup: 'Model',
    label: 'Compression mode',
    groupLabel: 'Mode',
    control: 'select',
    options: COMPRESSION_LLM_MODE_OPTIONS,
  },
  {
    path: 'compression.llm.min_chars',
    tab: 'compression',
    section: 'LLM method',
    subgroup: 'Which messages',
    label: 'Minimum length (characters)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'compression.llm.context_rows',
    tab: 'compression',
    section: 'LLM method',
    subgroup: 'Which messages',
    label: 'Earlier messages as context',
    control: 'integer',
    min: 0,
    max: 50,
  },
  {
    path: 'compression.llm.trim_prompt',
    tab: 'compression',
    section: 'LLM method',
    subgroup: 'Instructions',
    label: 'Instruction for Trim',
    groupLabel: 'For Trim',
    control: 'textarea',
  },
  {
    path: 'compression.llm.summary_prompt',
    tab: 'compression',
    section: 'LLM method',
    subgroup: 'Instructions',
    label: 'Instruction for Summary',
    groupLabel: 'For Summary',
    control: 'textarea',
  },
  {
    path: 'compression.keep_turns',
    tab: 'compression',
    section: 'Compression defaults',
    label: 'Newest messages not compressed',
    control: 'integer',
    min: 0,
  },
  {
    path: 'compression.min_chars',
    tab: 'compression',
    section: 'Compression defaults',
    label: 'Skip messages under (characters)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'compression.use_server',
    tab: 'compression',
    section: 'Server compression',
    label: 'Use the server',
    control: 'boolean',
  },
  {
    path: 'compression.server_profile',
    tab: 'compression',
    section: 'Server compression',
    label: 'Strength',
    control: 'select',
    options: COMPRESSION_PROFILE_OPTIONS,
  },
  {
    path: 'compression.server_rate',
    tab: 'compression',
    section: 'Server compression',
    label: 'Compression rate (share kept)',
    control: 'number',
    min: 0,
    max: 1,
  },
];

export const PROFILE_FIELD_DEFS: readonly ProfileFieldDef[] = RAW_PROFILE_FIELD_DEFS.map((def) => ({
  ...def,
  help: def.help ?? PROFILE_HELP[def.path],
  ...(def.control === 'integer' ? { integer: true } : {}),
}));

const PROFILE_FIELD_BY_PATH = new Map<string, ProfileFieldDef>();
for (const def of PROFILE_FIELD_DEFS) {
  if (PROFILE_FIELD_BY_PATH.has(def.path)) {
    throw new Error(`Duplicate profile field path: ${def.path}`);
  }
  PROFILE_FIELD_BY_PATH.set(def.path, def);
}

/** Field definitions owned by one profile form tab. */
export function profileFieldDefs(tab: ProfileFormTab): ProfileFieldDef[] {
  return PROFILE_FIELD_DEFS.filter((def) => def.tab === tab);
}

// --- Sparse stored draft helpers --------------------------------------------

function pruneEmptyContainers(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (isRecord(entry)) {
      const pruned = pruneEmptyContainers(entry);
      if (Object.keys(pruned).length > 0) out[key] = pruned;
    } else if (entry !== undefined) {
      out[key] = entry;
    }
  }
  return out;
}

export function removeDraftLeaf(
  draft: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const base = isRecord(draft) ? cloneValue(draft) : {};
  if (!path) return base;
  const next = deleteByPath(base, path);
  return pruneEmptyContainers(next);
}

export function setDraftLeaf(
  draft: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  if (value === undefined || value === null) return removeDraftLeaf(draft, path);
  const base = isRecord(draft) ? cloneValue(draft) : {};
  if (!path) return base;
  const next = setByPath(base, path, cloneValue(value));
  return pruneEmptyContainers(next);
}

function presentLeaf(
  values: Record<string, unknown> | null | undefined,
  path: string,
): { present: boolean; value: unknown } {
  if (!values || !path) return { present: false, value: undefined };
  const raw = getByPath(values, path);
  if (raw === undefined || raw === null) return { present: false, value: undefined };
  return { present: true, value: raw };
}

/** True when the stored values contain a non-null leaf at the dotted path. */
export function isLeafStored(
  storedValues: Record<string, unknown> | null | undefined,
  path: string,
): boolean {
  return presentLeaf(storedValues, path).present;
}

/**
 * Sparse stored draft for one tab: only non-null owned leaves present in
 * `values`, nested by dotted path.
 */
export function profileTabDraftFromValues(
  values: Record<string, unknown> | null | undefined,
  tab: ProfileFormTab,
): Record<string, unknown> {
  let draft: Record<string, unknown> = {};
  for (const def of profileFieldDefs(tab)) {
    const leaf = presentLeaf(values, def.path);
    if (!leaf.present) continue;
    draft = setDraftLeaf(draft, def.path, leaf.value);
  }
  return draft;
}

/** Prospective effective values = effective values overlaid with the draft. */
export function profileProspectiveValues(
  effectiveValues: Record<string, unknown> | null | undefined,
  draft: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return overlayDraftOnEffective(effectiveValues, draft);
}

/**
 * Diff baseline -> draft for one tab and build the strict profile config
 * patch body: nested `patch` for set/changed owned leaves, absolute dotted
 * `clear` for leaves present in baseline but absent in draft.
 */
export function buildProfileTabPatch(
  tab: ProfileFormTab,
  baseline: Record<string, unknown> | null | undefined,
  draft: Record<string, unknown> | null | undefined,
  expectedRevision: number,
): ProfileConfigPatchRequestStrict {
  let patch: Record<string, unknown> = {};
  const clear: string[] = [];
  for (const def of profileFieldDefs(tab)) {
    const base = presentLeaf(baseline, def.path);
    const next = presentLeaf(draft, def.path);
    if (next.present) {
      if (!base.present || !jsonEqual(base.value, next.value)) {
        patch = setByPath(patch, def.path, cloneValue(next.value));
      }
    } else if (base.present) {
      clear.push(def.path);
    }
  }
  const body: ProfileConfigPatchRequestStrict = { expected_revision: expectedRevision };
  if (Object.keys(patch).length > 0) body.patch = patch;
  if (clear.length > 0) body.clear = clear;
  return body;
}

// --- Validation -------------------------------------------------------------

function changedPathsForTab(
  tab: ProfileFormTab,
  baseline: Record<string, unknown> | null | undefined,
  draft: Record<string, unknown> | null | undefined,
): Set<string> {
  const changed = new Set<string>();
  for (const def of profileFieldDefs(tab)) {
    const base = presentLeaf(baseline, def.path);
    const next = presentLeaf(draft, def.path);
    if (base.present !== next.present) {
      changed.add(def.path);
    } else if (base.present && !jsonEqual(base.value, next.value)) {
      changed.add(def.path);
    }
  }
  return changed;
}

/** Error of one authored leaf, or null. */
export function validateLeafValue(def: ProfileFieldDef, value: unknown): string | null {
  switch (def.control) {
    case 'string':
    case 'textarea':
    case 'voice':
    case 'connection':
    case 'character':
      if (typeof value !== 'string') return `${def.label} must be a string.`;
      return null;
    case 'promptbook-refs':
    case 'lorebook-refs':
    case 'world-triggers':
    case 'music-categories':
      if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
        return `${def.label} must be a list of strings.`;
      }
      return null;
    case 'keyword-list':
      if (
        !Array.isArray(value) ||
        !value.every(
          (entry) => typeof entry?.name === 'string' && Array.isArray(entry.words),
        )
      ) {
        return `${def.label} must be a list of names with words.`;
      }
      return null;
    case 'mood-list':
      if (
        !Array.isArray(value) ||
        !value.every((entry) => typeof entry?.name === 'string' && typeof entry.sound === 'string')
      ) {
        return `${def.label} must be a list of moods with their sound.`;
      }
      return null;
    case 'engines':
      return compressionEnginesError(value);
    case 'boolean':
      if (typeof value !== 'boolean') return `${def.label} must be true or false.`;
      return null;
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
        return `${def.label} must be an integer.`;
      }
      if (typeof def.min === 'number' && value < def.min) {
        return `${def.label} must be at least ${def.min}.`;
      }
      if (typeof def.max === 'number' && value > def.max) {
        return `${def.label} must be at most ${def.max}.`;
      }
      return null;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `${def.label} must be a number.`;
      }
      if (def.path === 'image.cfg') {
        if (value <= 0) return `${def.label} must be greater than 0.`;
        return null;
      }
      if (typeof def.min === 'number' && value < def.min) {
        return `${def.label} must be at least ${def.min}.`;
      }
      if (typeof def.max === 'number' && value > def.max) {
        return `${def.label} must be at most ${def.max}.`;
      }
      return null;
    }
    case 'select': {
      const options = def.options ?? [];
      if (
        typeof value !== 'string' ||
        !options.some((option) => option.value === value || option.also?.includes(value))
      ) {
        return `${def.label} must be one of: ${options.map((option) => option.value).join(', ')}.`;
      }
      return null;
    }
  }
}

export interface ProfileTabValidationInput {
  draft: Record<string, unknown>;
  baseline: Record<string, unknown>;
  effectiveValues?: Record<string, unknown> | null;
  connections?: readonly ConnectionDTO[] | null;
}

/**
 * Validate one tab's changed leaves only: value types/bounds, select options,
 * list checks, and role references via settings-core (party pair checked when
 * either half changed). Unchanged inherited defaults never block.
 */
export function validateProfileTab(
  tab: ProfileFormTab,
  input: ProfileTabValidationInput,
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const changed = changedPathsForTab(tab, input.baseline, input.draft);
  for (const def of profileFieldDefs(tab)) {
    if (!changed.has(def.path)) continue;
    const leaf = presentLeaf(input.draft, def.path);
    if (!leaf.present) continue;
    const message = validateLeafValue(def, leaf.value);
    if (message) issues.push({ path: def.path, message });
  }
  if (tab === 'defaults') {
    const changedRolePaths = new Set(
      CONNECTION_ROLE_KEYS.filter((key) => changed.has(key)) as string[],
    );
    if (changedRolePaths.size > 0) {
      let prospective = profileProspectiveValues(input.effectiveValues ?? {}, input.draft);
      for (const key of CONNECTION_ROLE_KEYS) {
        if (presentLeaf(input.baseline, key).present && !presentLeaf(input.draft, key).present) {
          prospective = deleteByPath(prospective, key);
        }
      }
      const pairChanged =
        changedRolePaths.has('party.role.response_connection_id') ||
        changedRolePaths.has('party.role.generation_connection_id');
      for (const issue of validateRoleValues(prospective, input.connections ?? [])) {
        if (issue.message === PARTY_ROLE_PAIR_MESSAGE) {
          if (pairChanged) issues.push(issue);
        } else if (changedRolePaths.has(issue.path)) {
          issues.push(issue);
        }
      }
    }
  }
  if (tab === 'compression' && changed.has(COMPRESSION_LLM_CONNECTION_PATH)) {
    const leaf = presentLeaf(input.draft, COMPRESSION_LLM_CONNECTION_PATH);
    const id = leaf.present && typeof leaf.value === 'string' ? leaf.value.trim() : '';
    const connection = (input.connections ?? []).find((candidate) => candidate.id === id);
    if (id && connection?.type !== 'chat') {
      issues.push({
        path: COMPRESSION_LLM_CONNECTION_PATH,
        message: `${COMPRESSION_LLM_CONNECTION_PATH}: ${connection ? 'must reference a chat connection' : 'connection not found'}`,
      });
    }
  }
  if (tab === 'scroll') {
    const changedSharePaths = BUDGET_SHARE_PATHS.filter((path) => changed.has(path));
    if (changedSharePaths.length > 0) {
      const base = overlayDraftOnEffective(input.effectiveValues ?? {}, input.baseline);
      let prospective = profileProspectiveValues(base, input.draft);
      for (const path of BUDGET_SHARE_PATHS) {
        if (presentLeaf(input.baseline, path).present && !presentLeaf(input.draft, path).present) {
          prospective = deleteByPath(prospective, path);
        }
      }
      let total = 0;
      for (const path of BUDGET_SHARE_PATHS) {
        const leaf = presentLeaf(prospective, path);
        if (leaf.present && typeof leaf.value === 'number' && Number.isFinite(leaf.value)) {
          total += leaf.value;
        }
      }
      const mode = presentLeaf(prospective, 'scroll.connection.budget.mode').value;
      if (mode === 'advanced' && total > 100) {
        for (const path of changedSharePaths) {
          issues.push({ path, message: BUDGET_SHARES_SUM_MESSAGE });
        }
      }
    }
  }
  return issues;
}

// --- Conflict snapshot normalization ----------------------------------------

export interface ProfileSnapshot {
  values: Record<string, unknown>;
  revision: number;
}

/** Safely extract `{values, revision}` from a profile ConfigSnapshot conflict `current`. */
export function profileSnapshotFromCurrent(current: unknown): ProfileSnapshot | null {
  if (!isRecord(current)) return null;
  const values = current.values;
  const revision = current.revision;
  if (!isRecord(values)) return null;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) return null;
  return { values: cloneValue(values), revision };
}

export interface ProfileConflictDraft {
  values: Record<string, unknown>;
  baseline: Record<string, unknown>;
  revision: number;
}

/**
 * Map a 409 profile config conflict `current` into a clean sparse tab draft
 * with its server revision (accepts either argument order: tab, current).
 */
export function profileDraftFromConflictCurrent(
  tab: ProfileFormTab,
  current: unknown,
): ProfileConflictDraft | null;
export function profileDraftFromConflictCurrent(
  current: unknown,
  tab: ProfileFormTab,
): ProfileConflictDraft | null;
export function profileDraftFromConflictCurrent(
  first: unknown,
  second: unknown,
): ProfileConflictDraft | null {
  const isTab = (value: unknown): value is ProfileFormTab =>
    typeof value === 'string' && (PROFILE_FORM_TABS as readonly string[]).includes(value);
  let tab: ProfileFormTab;
  let current: unknown;
  if (isTab(first)) {
    tab = first;
    current = second;
  } else if (isTab(second)) {
    tab = second;
    current = first;
  } else {
    return null;
  }
  const snapshot = profileSnapshotFromCurrent(current);
  if (!snapshot) return null;
  const draft = profileTabDraftFromValues(snapshot.values, tab);
  return { values: draft, baseline: cloneValue(draft), revision: snapshot.revision };
}

// --- Provenance / badges ----------------------------------------------------

export function provenanceByPath<T extends { path: string }>(
  entries: readonly T[] | null | undefined,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const entry of entries ?? []) {
    if (typeof entry.path === 'string' && entry.path.length > 0) {
      out[entry.path] = entry;
    }
  }
  return out;
}

export function seedStatusForPath<T extends { path: string }>(
  entries: readonly T[] | Record<string, T> | null | undefined,
  path: string,
): T | null {
  if (!entries || !path) return null;
  if (Array.isArray(entries)) {
    return (entries as readonly T[]).find((entry) => entry.path === path) ?? null;
  }
  return (entries as Record<string, T>)[path] ?? null;
}

export const EFFECTIVE_SUMMARY_MAX_LENGTH = 60;

function truncateSummary(text: string): string {
  if (text.length <= EFFECTIVE_SUMMARY_MAX_LENGTH) return text;
  return `${text.slice(0, EFFECTIVE_SUMMARY_MAX_LENGTH - 3)}...`;
}

/** Short single-line ASCII summary of an effective value for badge display. */
export function formatEffectiveSummary(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return `[${value.length}]`;
  if (typeof value === 'string') {
    const collapsed = value.replace(/\s+/g, ' ').trim();
    return collapsed.length === 0 ? '' : truncateSummary(collapsed);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'object') {
    try {
      const json = JSON.stringify(value);
      if (typeof json === 'string') {
        const collapsed = json.replace(/\s+/g, ' ').trim();
        return collapsed.length === 0 ? '' : truncateSummary(collapsed);
      }
    } catch {
      // fall through
    }
  }
  return truncateSummary(String(value).trim());
}

// --- Advanced raw JSON ------------------------------------------------------

export type AdvancedProfileJsonResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; errors: string[] };

/**
 * Validate parsed Advanced raw JSON against a tab's owned leaves: parsed must
 * be a plain object; object containers are allowed only along owned path
 * prefixes; every leaf must resolve to an owned path; null leaves remove.
 */
export function normalizeAdvancedProfileJson(
  tab: ProfileFormTab,
  parsed: unknown,
): AdvancedProfileJsonResult {
  if (!isRecord(parsed)) {
    return { ok: false, errors: ['Advanced JSON must be a JSON object.'] };
  }
  const ownedPaths = new Set(profileFieldDefs(tab).map((def) => def.path));
  const containerPaths = new Set<string>();
  for (const path of ownedPaths) {
    const parts = path.split('.');
    for (let index = 1; index < parts.length; index++) {
      containerPaths.add(parts.slice(0, index).join('.'));
    }
  }
  const errors: string[] = [];
  let draft: Record<string, unknown> = {};
  const walk = (node: Record<string, unknown>, prefix: string): void => {
    for (const [key, raw] of Object.entries(node)) {
      if (key.trim().length === 0) {
        errors.push(prefix ? `${prefix}: key must not be empty.` : 'Top-level key must not be empty.');
        continue;
      }
      const path = prefix ? `${prefix}.${key}` : key;
      if (isRecord(raw)) {
        if (!containerPaths.has(path)) {
          errors.push(`Unknown path: ${path}`);
          continue;
        }
        walk(raw, path);
        continue;
      }
      if (!ownedPaths.has(path)) {
        errors.push(`Unknown path: ${path}`);
        continue;
      }
      if (raw === null) {
        draft = removeDraftLeaf(draft, path);
        continue;
      }
      draft = setDraftLeaf(draft, path, raw);
    }
  };
  walk(parsed, '');
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: draft };
}
