import type { ConnectionDTO, ProfileConfigPatchRequestStrict } from '../contracts/wire.generated';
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
  | 'string-list'
  | 'keyword-list'
  | 'voice'
  | 'engines';

export interface ProfileFieldOption {
  label: string;
  value: string;
}

export interface ProfileFieldDef {
  path: string;
  tab: ProfileFormTab;
  section: string;
  label: string;
  control: ProfileFieldControl;
  help?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  options?: readonly ProfileFieldOption[];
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
  /** This browser can run the compression worker. */
  browserSupported: boolean;
}

export type ManualCompressionChoice =
  /** `preview`: the server compresses (server engine or LLM method). */
  { method: 'preview' | 'browser'; hint: '' } | { method: null; hint: string };

/**
 * The method a manual compression uses: the first usable entry of
 * `compression.engines`, mirroring which engines the server would run. Unknown
 * (not yet loaded) settings leave the decision to the server.
 */
export function selectManualCompression(input: ManualCompressionInput): ManualCompressionChoice {
  const { values, serverAvailable } = input;
  const engines = parseCompressionEngines(getByPath(values, 'compression.engines'));
  if (serverAvailable === null || engines === null) return { method: 'preview', hint: '' };
  let hint = 'Turn a compression method on in Settings > Compression.';
  for (const { id, enabled } of engines) {
    if (!enabled) continue;
    if (id === 'browser') {
      if (input.browserSupported) return { method: 'browser', hint: '' };
      hint = 'This browser cannot run the browser engine. Turn another method on in Settings > Compression.';
    } else if (id === 'llm') {
      const connection = getByPath(values, COMPRESSION_LLM_CONNECTION_PATH);
      if (typeof connection === 'string' && connection.trim()) return { method: 'preview', hint: '' };
      hint = 'Pick a connection for the LLM method in Settings > Compression.';
    } else if (!serverAvailable) {
      hint =
        'Server compression is turned off by the administrator. Turn another method on in Settings > Compression.';
    } else if (
      getByPath(values, 'compression.use_server') === false ||
      getByPath(values, 'compression.server_profile') === 'off'
    ) {
      hint = 'Turn server compression or another method on in Settings > Compression.';
    } else if (input.serverReady === false) {
      hint =
        'Server compression is not working right now. Try again later, or turn another method on in Settings > Compression.';
    } else {
      return { method: 'preview', hint: '' };
    }
  }
  return { method: null, hint };
}

export const COMPRESSION_PROFILE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Off', value: 'off' },
  { label: 'Light', value: 'light' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'Strong', value: 'strong' },
  { label: 'Custom', value: 'custom' },
];

export const SCROLL_TURN_GROUPING_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Full round', value: 'full_round' },
  { label: 'Party rows', value: 'party_rows' },
];

export const SCROLL_BUDGET_MODE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Simple', value: 'simple' },
  { label: 'Advanced', value: 'advanced' },
];

export const SCROLL_BUDGET_PRESET_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Balanced', value: 'balanced' },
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

export const SCROLL_CACHE_KEEPALIVE_OPTIONS: readonly ProfileFieldOption[] = [
  { label: 'Auto', value: 'auto' },
  { label: 'Off', value: 'off' },
];

export const BUDGET_SHARE_PATHS = [
  'scroll.connection.budget.shares.reserved',
  'scroll.connection.budget.shares.verbatim',
  'scroll.connection.budget.shares.compression',
] as const;

export const BUDGET_SHARES_SUM_MESSAGE = 'Budget shares must total at most 100.';

const ROLE_FIELD_DEFS: ProfileFieldDef[] = ROLE_DEFAULT_DEFS.map((def) => ({
  path: def.key,
  tab: 'defaults',
  section: 'Role defaults',
  label: def.label,
  control: 'connection',
  help: def.description,
  roleKind: def.kind,
  ...(def.pairGroup === 'party' ? { pair: true } : {}),
}));

const GUIDED_OVERRIDE_KINDS = ['universe', 'scenario', 'greeting', 'character'] as const;
const GUIDED_OVERRIDE_LABELS: Record<(typeof GUIDED_OVERRIDE_KINDS)[number], string> = {
  universe: 'Universe',
  scenario: 'Scenario',
  greeting: 'Greeting',
  character: 'Character',
};
const GUIDED_OVERRIDE_FIELDS: ProfileFieldDef[] = GUIDED_OVERRIDE_KINDS.flatMap((kind) => [
  {
    path: `guided.${kind}.template`,
    tab: 'defaults' as const,
    section: 'Guided overrides',
    label: `${GUIDED_OVERRIDE_LABELS[kind]} template`,
    control: 'textarea' as const,
    help: 'Empty uses the shipped define.',
  },
  {
    path: `guided.${kind}.schema`,
    tab: 'defaults' as const,
    section: 'Guided overrides',
    label: `${GUIDED_OVERRIDE_LABELS[kind]} schema`,
    control: 'textarea' as const,
    help: 'Empty uses the shipped define.',
  },
]);

const IMAGE_FOCUS_INSTRUCTION_FIELDS: ProfileFieldDef[] = IMAGE_FOCUS_OPTIONS.map((option) => ({
  path: `prompting.image.focus_instructions.${option.value}`,
  tab: 'images',
  section: 'Image prompt',
  label: `${option.label} focus instruction`,
  control: 'textarea',
}));

export const EXPRESSION_MODE_OPTIONS = [
  { label: 'Model, else keywords', value: 'auto' },
  { label: 'Model only', value: 'model' },
  { label: 'Keywords only', value: 'keywords' },
  { label: 'Off (by hand only)', value: 'off' },
];

export const SPEECH_READ_OPTIONS = [
  { label: 'Everything', value: 'all' },
  { label: 'Dialogue only', value: 'dialogue' },
];

const RAW_PROFILE_FIELD_DEFS: ProfileFieldDef[] = [
  // Defaults tab -------------------------------------------------------------
  ...ROLE_FIELD_DEFS,
  {
    path: 'prompting.promptbook',
    tab: 'defaults',
    section: 'Profile attachments',
    label: 'Default promptbook entries',
    control: 'promptbook-refs',
    help: 'Promptbook entry IDs applied to new chats.',
  },
  {
    path: 'prompting.lorebook',
    tab: 'defaults',
    section: 'Profile attachments',
    label: 'Default lorebooks',
    control: 'lorebook-refs',
    help: 'Lorebook IDs applied to new chats.',
  },
  ...GUIDED_OVERRIDE_FIELDS,
  {
    path: 'party.user_character_id',
    tab: 'defaults',
    section: 'Party defaults',
    label: 'Party user persona',
    control: 'character',
    help: 'Character sheet ID used for the user row on chat create.',
  },
  {
    path: 'prompting.scene.action_writer_enabled',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Send action writer instruction',
    control: 'boolean',
    help: 'Off by default. Adds the instruction below to each reply prompt so the model can write turn summaries with /db commands.',
  },
  {
    path: 'prompting.scene.action_writer',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Action writer instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.scene.image_model',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Image prompt model',
    control: 'string',
  },
  {
    path: 'prompting.scene.final_instruction',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Final instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.scene.final_role',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Final instruction role',
    control: 'select',
    options: FINAL_ROLE_OPTIONS,
  },
  {
    path: 'prompting.scene.continue_instruction',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Continue instruction',
    control: 'textarea',
    help: 'Sent as your message when you continue a reply.',
  },
  {
    path: 'prompting.scene.draft_instruction',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Draft instruction',
    control: 'textarea',
    help: 'Asks the model for "Draft my next message" in the composer.',
  },
  {
    path: 'prompting.scene.expression_writer',
    tab: 'defaults',
    section: 'Scene prompt',
    label: 'Expression instruction',
    control: 'textarea',
    help: 'Added when a speaker has expression pictures. {{expressions}} lists what each one can show.',
  },
  {
    path: 'speech.read',
    tab: 'defaults',
    section: 'Reading aloud',
    label: 'What to read',
    control: 'select',
    options: SPEECH_READ_OPTIONS,
    help: 'Dialogue is the text in quotes.',
  },
  {
    path: 'speech.narrator_voice',
    tab: 'defaults',
    section: 'Reading aloud',
    label: 'Narrator voice',
    control: 'voice',
    help: 'Voice for text outside quotes. Empty: the speaker reads everything.',
  },
  {
    path: 'expressions.mode',
    tab: 'defaults',
    section: 'Expressions',
    label: 'Who picks the expression',
    control: 'select',
    options: EXPRESSION_MODE_OPTIONS,
    help: 'Pictures are gallery pictures of a character or universe card with an expression name.',
  },
  {
    path: 'expressions.keywords',
    tab: 'defaults',
    section: 'Expressions',
    label: 'Expression keywords',
    control: 'keyword-list',
    help: 'One feeling per line: "joy: smile*, grin". A trailing * matches the start of a word.',
  },
  {
    path: 'prompting.universe.reactions',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Universe reactions',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_header',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party header',
    control: 'string',
  },
  {
    path: 'prompting.universe.party_footer',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party footer',
    control: 'string',
  },
  {
    path: 'prompting.universe.party_post',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party post instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_post_name',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party post name',
    control: 'string',
  },
  {
    path: 'prompting.universe.party_final',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party final instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.universe.party_final_name',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party final name',
    control: 'string',
  },
  {
    path: 'prompting.universe.party_pacing',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party pacing options',
    control: 'string-list',
    help: 'Allowed scene advancement levels.',
  },
  {
    path: 'prompting.universe.party_pacing_index',
    tab: 'defaults',
    section: 'Universe prompt',
    label: 'Party pacing index',
    control: 'integer',
    min: 0,
    help: 'Out of range reads as index 0.',
  },
  {
    path: 'prompting.party.single',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Single response instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.party.single_sticky',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Single sticky response instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.party.group',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Group response instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.party.group_sticky',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Group sticky response instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.party.post',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Party post instruction',
    control: 'textarea',
  },
  {
    path: 'prompting.party.post_piggyback',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Party post piggyback',
    control: 'textarea',
  },
  {
    path: 'prompting.party.example',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Party example',
    control: 'textarea',
  },
  {
    path: 'prompting.party.member_info',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Party member info',
    control: 'textarea',
  },
  {
    path: 'prompting.party.instruction_append',
    tab: 'defaults',
    section: 'Party prompt',
    label: 'Party instruction append',
    control: 'textarea',
  },

  // Global queue tab ---------------------------------------------------------
  {
    path: 'generation.api_slots',
    tab: 'global-queue',
    section: 'Generation capacity',
    label: 'Profile-wide call limit (0 = none)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.connection_slots',
    tab: 'global-queue',
    section: 'Generation capacity',
    label: 'Per-connection ceiling (0 = none)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.max_global_jobs',
    tab: 'global-queue',
    section: 'Generation capacity',
    label: 'Max global jobs',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.max_chat_jobs',
    tab: 'global-queue',
    section: 'Generation capacity',
    label: 'Max chat jobs',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.adaptive.enabled',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Adaptive concurrency',
    control: 'boolean',
  },
  {
    path: 'generation.adaptive.min_concurrency',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Minimum concurrency',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.adaptive.pool_max',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Pool maximum (0 = no limit)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.increment_timer_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Increment timer (seconds)',
    control: 'integer',
    min: 1,
  },
  {
    path: 'generation.adaptive.initial_cooldown_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Initial cooldown (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.max_cooldown_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Max cooldown (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.max_retry_wait_secs',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Max retry wait (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'generation.adaptive.max_attempts',
    tab: 'global-queue',
    section: 'Adaptive concurrency',
    label: 'Max attempts',
    control: 'integer',
    min: 1,
  },

  // Images tab ---------------------------------------------------------------
  {
    path: 'image.auto_every',
    tab: 'images',
    section: 'Image defaults',
    label: 'Automatic scene pictures',
    control: 'integer',
    min: 0,
    help: 'A picture after every this many replies (0 = off). Each one costs a text call and an image.',
  },
  {
    path: 'image.max_tokens',
    tab: 'images',
    section: 'Image defaults',
    label: 'Image text max tokens',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.max_turns',
    tab: 'images',
    section: 'Image defaults',
    label: 'Image text max turns',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.width',
    tab: 'images',
    section: 'Image defaults',
    label: 'Image width',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.height',
    tab: 'images',
    section: 'Image defaults',
    label: 'Image height',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.steps',
    tab: 'images',
    section: 'Image defaults',
    label: 'Image steps',
    control: 'integer',
    min: 1,
  },
  {
    path: 'image.cfg',
    tab: 'images',
    section: 'Image defaults',
    label: 'Image CFG scale',
    control: 'number',
    min: 0,
    help: 'Must be greater than 0.',
  },
  {
    path: 'prompting.image.focus',
    tab: 'images',
    section: 'Image prompt',
    label: 'Image prompt focus',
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
    label: 'Image prompt pre-instructions',
    control: 'textarea',
  },
  {
    path: 'prompting.image.textgen_post',
    tab: 'images',
    section: 'Image prompt',
    label: 'Image prompt post-instructions',
    control: 'textarea',
  },

  // Scroll tab ---------------------------------------------------------------
  {
    path: 'scroll.turn_grouping',
    tab: 'scroll',
    section: 'Turn grouping',
    label: 'Turn grouping',
    control: 'select',
    options: SCROLL_TURN_GROUPING_OPTIONS,
  },
  {
    path: 'scroll.party_turn_grouping',
    tab: 'scroll',
    section: 'Turn grouping',
    label: 'Party turn grouping',
    control: 'select',
    options: SCROLL_TURN_GROUPING_OPTIONS,
  },
  {
    path: 'scroll.lore.allow_overage',
    tab: 'scroll',
    section: 'Lore budget',
    label: 'Allow lore overage',
    control: 'boolean',
  },
  {
    path: 'scroll.lore.percent',
    tab: 'scroll',
    section: 'Lore budget',
    label: 'Lore budget percent',
    control: 'integer',
    min: 0,
    max: 80,
  },
  {
    path: 'scroll.lore.tokens',
    tab: 'scroll',
    section: 'Lore budget',
    label: 'Lore budget tokens',
    control: 'integer',
    min: 0,
    max: 64000,
  },
  {
    path: 'scroll.lore.append_percent',
    tab: 'scroll',
    section: 'Lore budget',
    label: 'Lore append percent',
    control: 'integer',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.lore.append_tokens',
    tab: 'scroll',
    section: 'Lore budget',
    label: 'Lore append tokens',
    control: 'integer',
    min: 0,
    max: 64000,
  },
  {
    path: 'scroll.lore.transient_percent',
    tab: 'scroll',
    section: 'Lore budget',
    label: 'Transient lore percent',
    control: 'integer',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.recall.max_tokens',
    tab: 'scroll',
    section: 'Recall',
    label: 'Recall budget (tokens)',
    control: 'integer',
    min: 0,
    max: 64000,
    help: 'Quotes old turns that left the prompt when a new message touches on them. 0 is off; 1000 is a sensible start.',
  },
  {
    path: 'scroll.connection.budget.mode',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Budget mode',
    control: 'select',
    options: SCROLL_BUDGET_MODE_OPTIONS,
  },
  {
    path: 'scroll.connection.budget.preset',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Budget preset',
    control: 'select',
    options: SCROLL_BUDGET_PRESET_OPTIONS,
  },
  {
    path: 'scroll.connection.budget.compression',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Compression profile',
    control: 'select',
    options: COMPRESSION_PROFILE_OPTIONS,
  },
  {
    path: 'scroll.connection.budget.current_turn_percent',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Current turn percent',
    control: 'integer',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.connection.budget.current_turn_tokens',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Current turn tokens',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.budget.recent_rounds',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Recent rounds',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.budget.rebuild_turns',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Rebuild turns',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.budget.ramp_min',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Ramp minimum',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.budget.ramp_max',
    tab: 'scroll',
    section: 'Connection budget',
    label: 'Ramp maximum',
    control: 'integer',
    min: 1,
  },
  {
    path: 'scroll.connection.budget.shares.reserved',
    tab: 'scroll',
    section: 'Budget shares',
    label: 'Reserved share',
    control: 'number',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.connection.budget.shares.verbatim',
    tab: 'scroll',
    section: 'Budget shares',
    label: 'Verbatim share',
    control: 'number',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.connection.budget.shares.compression',
    tab: 'scroll',
    section: 'Budget shares',
    label: 'Compression share',
    control: 'number',
    min: 0,
    max: 100,
  },
  {
    path: 'scroll.connection.cache.ttl_secs',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Cache TTL (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.cache.death_secs',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Cache expiry (seconds)',
    control: 'integer',
    min: 0,
  },
  {
    path: 'scroll.connection.cache.previous_response_id',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Previous response id',
    control: 'select',
    options: [
      { label: 'Auto (sends nothing)', value: 'auto' },
      { label: 'On', value: 'on' },
      { label: 'Off', value: 'off' },
    ],
    help: 'Auto currently sends nothing because every provider protocol is completions-style. Choose On only for an endpoint that accepts previous_response_id.',
  },
  {
    path: 'scroll.connection.cache.prompt_cache_key',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Prompt cache key',
    control: 'select',
    options: SCROLL_CACHE_MODE_OPTIONS,
  },
  {
    path: 'scroll.connection.cache.breakpoints',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Cache breakpoints',
    control: 'select',
    options: SCROLL_CACHE_MODE_OPTIONS,
    help: 'Claude caches only what the request marks. Auto marks Claude models on OpenRouter and NanoGPT. Choose On only for another OpenAI-compatible endpoint that accepts cache_control.',
  },
  {
    path: 'scroll.connection.cache.breakpoint_ttl',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Breakpoint lifetime',
    control: 'select',
    options: [
      { label: '5 minutes', value: '5m' },
      { label: '1 hour', value: '1h' },
    ],
    help: 'Each use renews the lifetime. One hour costs more to write (2x input price instead of 1.25x) and pays off when turns are often more than 5 minutes apart.',
  },
  {
    path: 'scroll.connection.cache.billing_mode',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Billing mode',
    control: 'select',
    options: SCROLL_CACHE_BILLING_MODE_OPTIONS,
    help: 'Subscription/credit plans that bill cached tokens as full input disable keepalive/probes.',
  },
  {
    path: 'scroll.connection.cache.keepalive',
    tab: 'scroll',
    section: 'Prompt cache',
    label: 'Cache keepalive',
    control: 'select',
    options: SCROLL_CACHE_KEEPALIVE_OPTIONS,
    help: 'Off sends no probe/refresh keepalive calls.',
  },

  // Compression tab -----------------------------------------------------------
  {
    path: 'compression.engines',
    tab: 'compression',
    section: 'Engines',
    label: 'Compression engines',
    control: 'engines',
    help: 'The first enabled engine compresses eligible turns; the next one is the fallback.',
  },
  {
    path: COMPRESSION_LLM_CONNECTION_PATH,
    tab: 'compression',
    section: 'LLM method',
    label: 'LLM method connection',
    control: 'connection',
    help: 'Its own chat connection. A cheap or local model fits best.',
  },
  {
    path: 'compression.llm.mode',
    tab: 'compression',
    section: 'LLM method',
    label: 'LLM method mode',
    control: 'select',
    options: COMPRESSION_LLM_MODE_OPTIONS,
    help: 'Trim drops filler and reads the turn alone. Summary also reads the messages before it.',
  },
  {
    path: 'compression.llm.min_chars',
    tab: 'compression',
    section: 'LLM method',
    label: 'LLM method minimum chars',
    control: 'integer',
    min: 0,
    help: 'Shorter turns are not sent to the model.',
  },
  {
    path: 'compression.llm.context_rows',
    tab: 'compression',
    section: 'LLM method',
    label: 'Context messages',
    control: 'integer',
    min: 0,
    max: 50,
    help: 'Summary mode only: how many earlier messages the model reads.',
  },
  {
    path: 'compression.llm.trim_prompt',
    tab: 'compression',
    section: 'LLM method',
    label: 'Trim prompt',
    control: 'textarea',
  },
  {
    path: 'compression.llm.summary_prompt',
    tab: 'compression',
    section: 'LLM method',
    label: 'Summary prompt',
    control: 'textarea',
  },
  {
    path: 'compression.keep_turns',
    tab: 'compression',
    section: 'Compression defaults',
    label: 'Keep turns',
    control: 'integer',
    min: 0,
  },
  {
    path: 'compression.min_chars',
    tab: 'compression',
    section: 'Compression defaults',
    label: 'Minimum chars',
    control: 'integer',
    min: 0,
  },
  {
    path: 'compression.use_server',
    tab: 'compression',
    section: 'Server compression',
    label: 'Use compression server',
    control: 'boolean',
    help: 'Opt in to the server engine offered by the administrator.',
  },
  {
    path: 'compression.server_profile',
    tab: 'compression',
    section: 'Server compression',
    label: 'Server profile',
    control: 'select',
    options: COMPRESSION_PROFILE_OPTIONS,
  },
  {
    path: 'compression.server_rate',
    tab: 'compression',
    section: 'Server compression',
    label: 'Server rate',
    control: 'number',
    min: 0,
    max: 1,
  },
];

export const PROFILE_FIELD_DEFS: readonly ProfileFieldDef[] = RAW_PROFILE_FIELD_DEFS.map((def) =>
  def.control === 'integer' ? { ...def, integer: true } : def,
);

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

function validateLeafValue(def: ProfileFieldDef, value: unknown): string | null {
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
    case 'string-list':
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
        !options.some((option) => option.value === value)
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
      if (total > 100) {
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
