import { COMPRESSION_LABEL, COMPRESSION_TEXT, MEANING_LABEL, MEANING_TEXT } from '@/components/server-setup/server-setup';
import type { FieldIssue } from '@/stores';
import type { UnitKind } from '@/shared/units';
import { cloneValue, getByPath, jsonEqual, setByPath } from '@/stores/helpers';

// Owned leaf catalogs for the Admin System and Compression server sections:
// paths, types, bounds, enum options, and shipped defaults mirror the app
// catalog schema shipped in `docs/generated/defaults.json`;
// `admin-system-modules.test.ts` fails loud on any drift. No Vue or store
// runtime imports so unit tests run in Node.

const FORCE_TOKENS = [
  '\n', '"', '*', '!', '?', 'I', 'you', 'he', 'she', 'they', 'not', 'no', 'never', 'nor',
  'neither', 'none', 'nobody', 'nothing', 'without', 'Not', 'No', 'Never', 'Nor', 'Neither',
  'None', 'Nobody', 'Nothing', 'Without', 'NOT', 'NO', 'NEVER',
];

export type SystemSection = 'system' | 'compression-server';

export type SystemGroupId =
  | 'authentication'
  | 'server-limits'
  | 'sharing'
  /** Drawn by AdminInterfaces.vue. */
  | 'interfaces'
  | 'vectors'
  | 'policy'
  | 'limits'
  | 'scope'
  | 'compression-browser';

export type SystemLeafType = 'string' | 'integer' | 'number' | 'boolean' | 'string-array';

export interface SystemSelectOption {
  label: string;
  value: string;
}

export interface SystemLeafDef {
  path: string;
  section: SystemSection;
  group: SystemGroupId;
  /** Title of the group of fields it sits in inside its section. */
  subgroup?: string;
  /** `label` without the words the group title says (see FormField). */
  groupLabel?: string;
  label: string;
  help?: string;
  type: SystemLeafType;
  min?: number;
  max?: number;
  options?: readonly SystemSelectOption[];
  itemOptions?: readonly SystemSelectOption[];
  /** Shown and entered in a fitting unit; stored in seconds or bytes. */
  unit?: UnitKind;
  placeholder?: string;
  /** Trim string-array entries when normalizing/diffing (trusted proxies). */
  trimItems?: boolean;
  /** Shipped app-catalog default (explicit fallback when an override is absent). */
  defaultValue: unknown;
}

export interface SystemSectionGroup {
  id: SystemGroupId;
  label: string;
  /** Starts closed: rarely changed. */
  closed?: boolean;
  leaves: readonly SystemLeafDef[];
}

/** Flat draft keyed by owned dotted leaf path. */
export type SystemDraft = Record<string, unknown>;

export const SYSTEM_CONFIG_DRAFT_KIND = 'system_config';
export const SYSTEM_DRAFT_ID = 'system';
export const COMPRESSION_SERVER_DRAFT_ID = 'compression-server';

const QUANTIZE_OPTIONS: readonly SystemSelectOption[] = [
  { label: 'Auto', value: 'auto' },
  { label: 'INT8', value: 'int8' },
  { label: 'FP16', value: 'fp16' },
];

const BROWSER_MODEL_OPTIONS: readonly SystemSelectOption[] = [
  { label: 'Auto', value: 'auto' },
  { label: 'Base', value: 'base' },
  { label: 'Large', value: 'large' },
];

export const COMPRESSION_PROFILE_OPTIONS: readonly SystemSelectOption[] = [
  { label: 'Off', value: 'off' },
  { label: 'Light', value: 'light' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'Strong', value: 'strong' },
  { label: 'Custom', value: 'custom' },
];

// Owned System leaves: server.listen, http.*, auth.* policy limits. Companion
// and compression keys are owned by other sections; auth mode is derived from
// account rows and never configured.
export const SYSTEM_LEAF_DEFS: readonly SystemLeafDef[] = [
  {
    path: 'auth.password_min_length',
    section: 'system',
    group: 'authentication',
    subgroup: 'Accounts',
    label: 'Minimum password length',
    help: 'How many characters a new password needs. Existing passwords keep working.',
    type: 'integer',
    min: 1,
    defaultValue: 8,
  },
  {
    path: 'media.new_profile_limit_bytes',
    section: 'system',
    group: 'authentication',
    subgroup: 'Accounts',
    label: 'Media limit of new accounts',
    groupLabel: 'Media limit of new ones',
    unit: 'size',
    help: 'How much space the pictures and spoken audio of an account you add may take. 0 means no limit. Accounts that exist keep theirs; change those under Users > Edit.',
    type: 'integer',
    min: 0,
    defaultValue: 0,
  },
  {
    path: 'auth.access_ttl_seconds',
    section: 'system',
    group: 'authentication',
    subgroup: 'Sessions',
    label: 'Access token lifetime',
    unit: 'time',
    help: 'How long a browser may work before it renews its sign-in, which happens by itself. Shorter means a removed account loses access sooner.',
    type: 'integer',
    min: 1,
    defaultValue: 900,
  },
  {
    path: 'auth.refresh_ttl_seconds',
    section: 'system',
    group: 'authentication',
    subgroup: 'Sessions',
    label: 'Session lifetime',
    unit: 'time',
    help: 'How long someone stays signed in without opening the app. After that they sign in again.',
    type: 'integer',
    min: 1,
    defaultValue: 2592000,
  },
  {
    path: 'auth.refresh_grace_seconds',
    section: 'system',
    group: 'authentication',
    subgroup: 'Sessions',
    label: 'Renewal grace period',
    unit: 'time',
    help: 'For how long the previous sign-in still counts after a renewal, so two tabs renewing at once do not sign each other out. 0 allows none.',
    type: 'integer',
    min: 0,
    defaultValue: 30,
  },
  {
    path: 'auth.invite_ttl_seconds',
    section: 'system',
    group: 'authentication',
    subgroup: 'Accounts',
    label: 'Invite valid for',
    unit: 'time',
    help: 'An invite that was not used by then stops working.',
    type: 'integer',
    min: 1,
    defaultValue: 259200,
  },
  {
    path: 'auth.throttle.max_attempts',
    section: 'system',
    group: 'authentication',
    subgroup: 'Protection against guessing',
    label: 'Wrong passwords allowed',
    help: 'After this many wrong passwords within the window below, sign-in is blocked for a while.',
    type: 'integer',
    min: 1,
    defaultValue: 5,
  },
  {
    path: 'auth.throttle.window_seconds',
    section: 'system',
    group: 'authentication',
    subgroup: 'Protection against guessing',
    label: 'Failed sign-in window',
    unit: 'time',
    help: 'Wrong passwords older than this no longer count.',
    type: 'integer',
    min: 1,
    defaultValue: 300,
  },
  {
    path: 'auth.throttle.lockout_seconds',
    section: 'system',
    group: 'authentication',
    subgroup: 'Protection against guessing',
    label: 'Lockout time',
    unit: 'time',
    help: 'How long sign-in stays blocked after too many wrong passwords.',
    type: 'integer',
    min: 1,
    defaultValue: 900,
  },
  {
    path: 'server.listen',
    section: 'system',
    group: 'server-limits',
    label: 'Address and port',
    help: 'Where the app can be reached. 127.0.0.1 is this computer only; 0.0.0.0 lets other devices on the network in. Applies after a restart or with Use the saved address below.',
    type: 'string',
    defaultValue: '127.0.0.1:8080',
  },
  {
    path: 'http.max_body_bytes',
    section: 'system',
    group: 'server-limits',
    label: 'Largest upload',
    unit: 'size',
    help: 'Bigger uploads and imports are refused. Raise it when an import is too large.',
    type: 'integer',
    min: 1,
    defaultValue: 268435456,
  },
  {
    path: 'http.trusted_proxies',
    section: 'system',
    group: 'server-limits',
    label: 'Trusted proxies',
    placeholder: 'Address or range, then Enter',
    help: 'Only behind a reverse proxy: its address or range, so the app sees the real visitor address. Leave empty otherwise.',
    type: 'string-array',
    trimItems: true,
    defaultValue: [],
  },
  {
    path: 'ui.start',
    section: 'system',
    group: 'interfaces',
    label: 'Login page and new accounts',
    type: 'string',
    defaultValue: '',
  },
  {
    path: 'ui.hidden',
    section: 'system',
    group: 'interfaces',
    label: 'Interfaces accounts cannot choose',
    type: 'string-array',
    defaultValue: [],
  },
  {
    path: 'sharing.public_links',
    section: 'system',
    group: 'sharing',
    label: 'Public picture links',
    help: 'Lets accounts make links that show one picture to anyone who has the address. Off stops every link.',
    type: 'boolean',
    defaultValue: false,
  },
  {
    path: 'vectors.allowed',
    section: 'system',
    group: 'vectors',
    label: MEANING_LABEL,
    help: MEANING_TEXT,
    type: 'boolean',
    defaultValue: false,
  },
  {
    path: 'vectors.model',
    section: 'system',
    group: 'vectors',
    label: 'Companion model',
    help: 'Used when a profile has no embedding connection. It is downloaded the first time it is needed.',
    type: 'string',
    options: [
      { label: 'Small, English (about 23 MB)', value: 'small-english' },
      { label: 'Small, many languages (about 135 MB)', value: 'small-multilingual' },
    ],
    defaultValue: 'small-english',
  },
];

export const COMPRESSION_SERVER_LEAF_DEFS: readonly SystemLeafDef[] = [
  {
    path: 'compression.server.enabled',
    section: 'compression-server',
    group: 'policy',
    label: COMPRESSION_LABEL,
    help: `${COMPRESSION_TEXT} Each profile still decides for itself.`,
    type: 'boolean',
    defaultValue: true,
  },
  {
    path: 'compression.server.endpoint',
    section: 'compression-server',
    group: 'policy',
    subgroup: 'Server',
    label: 'Compression server address',
    groupLabel: 'Address',
    help: 'Where the compression program runs. Empty uses the one this server starts itself.',
    type: 'string',
    defaultValue: '',
  },
  {
    path: 'compression.server.model',
    section: 'compression-server',
    group: 'policy',
    subgroup: 'Model',
    label: 'Model name',
    groupLabel: 'Name',
    help: 'The model that picks which words to keep. Change it only for another LLMLingua model.',
    type: 'string',
    defaultValue: 'microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank',
  },
  {
    path: 'compression.server.quantize',
    section: 'compression-server',
    group: 'policy',
    subgroup: 'Model',
    label: 'Model precision',
    groupLabel: 'Precision',
    help: 'Smaller precision needs less memory and is a little less exact. Auto picks one for the hardware.',
    type: 'string',
    options: QUANTIZE_OPTIONS,
    defaultValue: 'auto',
  },
  {
    path: 'compression.server.timeout_secs',
    section: 'compression-server',
    group: 'policy',
    subgroup: 'Server',
    label: 'Timeout',
    unit: 'time',
    help: 'Raise it when a slow computer needs longer for one message.',
    type: 'integer',
    min: 1,
    defaultValue: 60,
  },
  {
    path: 'compression.server.max_per_scan',
    section: 'compression-server',
    group: 'policy',
    subgroup: 'Server',
    label: 'Batch size (messages)',
    help: 'How many messages one batch compresses. More catches up faster and keeps the computer busier.',
    type: 'integer',
    min: 1,
    defaultValue: 4,
  },
  {
    path: 'compression.server.drop_consecutive',
    section: 'compression-server',
    group: 'policy',
    subgroup: 'Words',
    label: 'Drop repeated words',
    groupLabel: 'Drop repeated',
    help: 'Removes a word that directly follows itself.',
    type: 'boolean',
    defaultValue: true,
  },
  {
    path: 'compression.server.force_tokens',
    section: 'compression-server',
    group: 'policy',
    subgroup: 'Words',
    label: 'Words always kept',
    groupLabel: 'Always kept',
    help: 'Never removed, so that a sentence keeps its meaning. Matched exactly, including capitals; at most 100.',
    type: 'string-array',
    defaultValue: [...FORCE_TOKENS],
  },
  {
    path: 'compression.server.limits.max_keep_turns',
    section: 'compression-server',
    group: 'limits',
    label: 'Limit for newest messages not compressed',
    help: 'The highest value a profile may set for how many recent messages stay as written.',
    type: 'integer',
    min: 0,
    defaultValue: 64,
  },
  {
    path: 'compression.server.limits.max_min_chars',
    section: 'compression-server',
    group: 'limits',
    label: 'Limit for the minimum length (characters)',
    help: 'The highest value a profile may set for the length below which a message is not shortened.',
    type: 'integer',
    min: 0,
    defaultValue: 4000,
  },
  {
    path: 'compression.server.scope.allowed_profiles',
    section: 'compression-server',
    group: 'scope',
    label: 'Strengths offered',
    help: 'Which strengths a profile can choose.',
    type: 'string-array',
    itemOptions: COMPRESSION_PROFILE_OPTIONS,
    defaultValue: ['light', 'balanced', 'strong', 'custom'],
  },
  {
    path: 'compression.server.scope.custom_rate_min',
    section: 'compression-server',
    group: 'scope',
    label: 'Lowest custom compression rate',
    help: 'With a custom strength, a profile cannot keep less text than this. 0.1 is a tenth.',
    type: 'number',
    min: 0,
    max: 1,
    defaultValue: 0.1,
  },
  {
    path: 'compression.server.scope.custom_rate_max',
    section: 'compression-server',
    group: 'scope',
    label: 'Highest custom compression rate',
    help: 'With a custom strength, a profile cannot keep more text than this. 1 keeps everything.',
    type: 'number',
    min: 0,
    max: 1,
    defaultValue: 1,
  },
];

// Browser engine policy (`compression.browser.*`): live-effect app keys served
// to claiming browser sessions; defaults mirror the shipped app catalog.
export const COMPRESSION_BROWSER_LEAF_DEFS: readonly SystemLeafDef[] = [
  {
    path: 'compression.browser.rate',
    section: 'compression-server',
    group: 'compression-browser',
    subgroup: 'Model',
    label: 'Compression rate (share kept)',
    help: 'How much of a message stays. 0.65 keeps about two thirds; lower saves more tokens and loses more detail.',
    type: 'number',
    min: 0.1,
    max: 0.95,
    defaultValue: 0.65,
  },
  {
    path: 'compression.browser.quantize',
    section: 'compression-server',
    group: 'compression-browser',
    subgroup: 'Model',
    label: 'Model precision',
    groupLabel: 'Precision',
    help: 'Smaller precision needs less memory and is a little less exact. Auto picks one for the hardware.',
    type: 'string',
    options: QUANTIZE_OPTIONS,
    defaultValue: 'auto',
  },
  {
    path: 'compression.browser.model',
    section: 'compression-server',
    group: 'compression-browser',
    subgroup: 'Model',
    label: 'Model size',
    groupLabel: 'Size',
    help: 'Large is more exact and needs a good graphics card. Auto picks by the graphics card.',
    type: 'string',
    options: BROWSER_MODEL_OPTIONS,
    defaultValue: 'auto',
  },
  {
    path: 'compression.browser.force_tokens',
    section: 'compression-server',
    group: 'compression-browser',
    subgroup: 'Words',
    label: 'Words always kept',
    groupLabel: 'Always kept',
    help: 'Never removed when the browser shortens text. Matched exactly, including capitals.',
    type: 'string-array',
    defaultValue: [...FORCE_TOKENS],
  },
  {
    path: 'compression.browser.drop_consecutive',
    section: 'compression-server',
    group: 'compression-browser',
    subgroup: 'Words',
    label: 'Drop repeated words',
    groupLabel: 'Drop repeated',
    help: 'Removes a word that directly follows itself.',
    type: 'boolean',
    defaultValue: true,
  },
];

export const COMPRESSION_LEAF_DEFS: readonly SystemLeafDef[] = [
  ...COMPRESSION_SERVER_LEAF_DEFS,
  ...COMPRESSION_BROWSER_LEAF_DEFS,
];

const ALL_LEAF_DEFS: readonly SystemLeafDef[] = [
  ...SYSTEM_LEAF_DEFS,
  ...COMPRESSION_LEAF_DEFS,
];

const LEAF_BY_PATH: ReadonlyMap<string, SystemLeafDef> = new Map(
  ALL_LEAF_DEFS.map((def) => [def.path, def]),
);

const SYSTEM_GROUPS: readonly { id: SystemGroupId; label: string; closed?: boolean }[] = [
  { id: 'authentication', label: 'Accounts and sign-in' },
  { id: 'server-limits', label: 'Address and limits' },
  { id: 'sharing', label: 'Sharing' },
  { id: 'vectors', label: 'Lore by meaning' },
];

const COMPRESSION_SERVER_GROUPS: readonly { id: SystemGroupId; label: string; closed?: boolean }[] = [
  { id: 'policy', label: 'Server compression' },
  { id: 'limits', label: 'Limits for profiles', closed: true },
  { id: 'scope', label: 'Strengths for profiles', closed: true },
  { id: 'compression-browser', label: 'Compression in the browser', closed: true },
];

export const SYSTEM_RESTART_NOTE =
  'Changes to sign-in apply after a restart. A new address applies then too, or at once with Use the saved address below.';
export const COMPRESSION_SCOPE_NOTE =
  'This page sets up the server engine and offers it to profiles. Each profile chooses its engines and server opt-in in Settings > Compression.';

export function systemLeafDefs(section: SystemSection): readonly SystemLeafDef[] {
  return section === 'system' ? SYSTEM_LEAF_DEFS : COMPRESSION_LEAF_DEFS;
}

export function systemLeafDef(path: string): SystemLeafDef | undefined {
  return LEAF_BY_PATH.get(path);
}

export function systemOwnedPaths(section: SystemSection): string[] {
  return systemLeafDefs(section).map((def) => def.path);
}

export function systemSectionGroups(section: SystemSection): SystemSectionGroup[] {
  const labels = section === 'system' ? SYSTEM_GROUPS : COMPRESSION_SERVER_GROUPS;
  const defs = systemLeafDefs(section);
  return labels.map((entry) => ({
    id: entry.id,
    label: entry.label,
    ...(entry.closed ? { closed: true } : {}),
    leaves: defs.filter((def) => def.group === entry.id),
  }));
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function coerceDraftValue(def: SystemLeafDef, raw: unknown): unknown {
  if (raw === undefined || raw === null) return cloneValue(def.defaultValue);
  switch (def.type) {
    case 'string':
      return typeof raw === 'string' ? raw : cloneValue(def.defaultValue);
    case 'integer':
      return typeof raw === 'number' && Number.isInteger(raw)
        ? raw
        : cloneValue(def.defaultValue);
    case 'number':
      return typeof raw === 'number' && Number.isFinite(raw)
        ? raw
        : cloneValue(def.defaultValue);
    case 'boolean':
      return typeof raw === 'boolean' ? raw : cloneValue(def.defaultValue);
    case 'string-array':
      return Array.isArray(raw) && raw.every((entry) => typeof entry === 'string')
        ? [...(raw as string[])]
        : cloneValue(def.defaultValue);
  }
}

function normalizeLeafValue(def: SystemLeafDef, value: unknown): unknown {
  switch (def.type) {
    case 'string':
      return typeof value === 'string' ? value.trim() : undefined;
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'string-array': {
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        return undefined;
      }
      const entries = value as string[];
      return def.trimItems ? entries.map((entry) => entry.trim()) : [...entries];
    }
  }
}

/**
 * Build the section draft from stored overrides overlaid on shipped app
 * catalog defaults. Explicit fallback: a leaf absent from `values` (or not
 * schema-conforming) shows its shipped default.
 */
export function systemDraftFromValues(
  values: Record<string, unknown> | null | undefined,
  paths: readonly string[],
): SystemDraft {
  const draft: SystemDraft = {};
  for (const path of paths) {
    const def = LEAF_BY_PATH.get(path);
    if (!def) throw new Error(`Unknown system config path "${path}"`);
    draft[path] = coerceDraftValue(def, getByPath(values ?? {}, path));
  }
  return draft;
}

/**
 * Build the nested CAS patch object for changed owned leaves only. All app
 * catalog leaves are required, so there is no clear/inherit semantic; changed
 * leaves are sent as explicit values.
 */
export function buildSystemPatch(
  baselineDraft: SystemDraft,
  draftDraft: SystemDraft,
): Record<string, unknown> {
  let patch: Record<string, unknown> = {};
  for (const def of ALL_LEAF_DEFS) {
    if (!hasOwn(draftDraft, def.path)) continue;
    const next = normalizeLeafValue(def, draftDraft[def.path]);
    if (next === undefined) continue;
    if (hasOwn(baselineDraft, def.path)) {
      const prior = normalizeLeafValue(def, baselineDraft[def.path]);
      if (prior !== undefined && jsonEqual(prior, next)) continue;
    }
    patch = setByPath(patch, def.path, next);
  }
  return patch;
}

/** Host:port shortcut validation (IPv4/host:port, :port, or [IPv6]:port). */
export function listenFormatError(value: unknown): string | null {
  if (typeof value !== 'string') return 'Listen address is required';
  const trimmed = value.trim();
  if (trimmed.length === 0) return 'Listen address is required';
  const colon = trimmed.lastIndexOf(':');
  if (colon < 0) {
    return 'Listen address must be host:port (for example 127.0.0.1:8080)';
  }
  const host = trimmed.slice(0, colon);
  const portText = trimmed.slice(colon + 1);
  if (host.startsWith('[')) {
    if (!host.endsWith(']') || host.length === 2 || !host.slice(1, -1).includes(':')) {
      return 'Listen address has an invalid IPv6 host';
    }
  } else if (host.includes('[') || host.includes(']') || host.includes(':')) {
    return 'Listen address has an invalid host';
  }
  if (!/^\d{1,5}$/.test(portText)) {
    return 'Listen address port must be a number between 1 and 65535';
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'Listen address port must be a number between 1 and 65535';
  }
  return null;
}

/** Liberal IP/CIDR shape check for trusted proxy entries (UX only). */
export function isTrustedProxyEntry(value: string): boolean {
  const entry = value.trim();
  if (entry.length === 0) return false;
  const parts = entry.split('/');
  if (parts.length > 2) return false;
  const addr = parts[0] ?? '';
  const prefix = parts[1];
  if (addr.length === 0) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(addr)) {
    if (addr.split('.').some((octet) => Number(octet) > 255)) return false;
    if (prefix === undefined) return true;
    if (!/^\d{1,2}$/.test(prefix)) return false;
    const bits = Number(prefix);
    return bits >= 0 && bits <= 32;
  }
  if (addr.includes(':')) {
    if (!/^[0-9a-fA-F:]+$/.test(addr)) return false;
    if (addr.includes(':::')) return false;
    const compressed = addr.split('::');
    if (compressed.length > 2) return false;
    let groups = addr.split(':').filter((group) => group.length > 0);
    if (addr.includes('::')) {
      // After removing one compression marker, stray leading/trailing colons are invalid.
      const remainder = addr.replace('::', '\u0000');
      if (
        remainder.startsWith(':') ||
        remainder.endsWith(':') ||
        remainder.includes('::')
      ) {
        return false;
      }
      groups = [
        ...(addr.startsWith('::') ? [] : addr.slice(0, addr.indexOf('::')).split(':').filter(Boolean)),
        ...(addr.endsWith('::') ? [] : addr.slice(addr.indexOf('::') + 2).split(':').filter(Boolean)),
      ];
    } else if (groups.length !== 8) {
      return false;
    }
    if (groups.some((group) => group.length > 4)) return false;
    if (prefix === undefined) return true;
    if (!/^\d{1,3}$/.test(prefix)) return false;
    const bits = Number(prefix);
    return bits >= 0 && bits <= 128;
  }
  return false;
}

function validateLeafValue(def: SystemLeafDef, raw: unknown): string | null {
  switch (def.type) {
    case 'string': {
      if (typeof raw !== 'string') return `${def.label} is required`;
      if (def.options) {
        const value = raw.trim();
        if (!def.options.some((option) => option.value === value)) {
          return `${def.label} must be one of ${def.options.map((option) => option.value).join(', ')}`;
        }
        return null;
      }
      if (def.path === 'server.listen') return listenFormatError(raw);
      return null;
    }
    case 'integer':
    case 'number': {
      if (raw === undefined || raw === null || raw === '') return `${def.label} is required`;
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return def.type === 'integer'
          ? `${def.label} must be an integer`
          : `${def.label} must be a number`;
      }
      if (def.type === 'integer' && !Number.isInteger(raw)) {
        return `${def.label} must be an integer`;
      }
      if (def.min !== undefined && raw < def.min) {
        return `${def.label} must be at least ${def.min}`;
      }
      if (def.max !== undefined && raw > def.max) {
        return `${def.label} must be at most ${def.max}`;
      }
      return null;
    }
    case 'boolean': {
      if (typeof raw !== 'boolean') return `${def.label} must be true or false`;
      return null;
    }
    case 'string-array': {
      if (!Array.isArray(raw)) return `${def.label} must be a list of strings`;
      if (raw.some((entry) => typeof entry !== 'string')) {
        return `${def.label} must be a list of strings`;
      }
      const entries = raw as string[];
      if (def.itemOptions) {
        const allowed = new Set(def.itemOptions.map((option) => option.value));
        const invalid = entries.find((entry) => !allowed.has(entry));
        if (invalid !== undefined) {
          return `${def.label} contains unsupported value "${invalid}"`;
        }
      }
      if (def.path === 'http.trusted_proxies') {
        for (const entry of entries) {
          const trimmed = entry.trim();
          if (trimmed.length === 0) {
            return 'Trusted proxies entries must be non-empty IP or CIDR strings';
          }
          if (!isTrustedProxyEntry(trimmed)) {
            return `Invalid trusted proxy entry "${trimmed}"`;
          }
        }
      }
      return null;
    }
  }
}

/** Validate all owned leaves of a section plus cross-field rules. */
export function validateSystemDraft(section: SystemSection, draft: SystemDraft): FieldIssue[] {
  const issues: FieldIssue[] = [];
  for (const def of systemLeafDefs(section)) {
    const raw = hasOwn(draft, def.path) ? draft[def.path] : undefined;
    const message = validateLeafValue(def, raw);
    if (message) issues.push({ path: def.path, message });
  }
  if (section === 'compression-server') {
    const minPath = 'compression.server.scope.custom_rate_min';
    const maxPath = 'compression.server.scope.custom_rate_max';
    const hasOwnIssue = issues.some((issue) => issue.path === minPath || issue.path === maxPath);
    const min = draft[minPath];
    const max = draft[maxPath];
    if (
      !hasOwnIssue &&
      typeof min === 'number' &&
      Number.isFinite(min) &&
      typeof max === 'number' &&
      Number.isFinite(max) &&
      max < min
    ) {
      issues.push({ path: maxPath, message: 'Highest custom compression rate must be at least the lowest' });
    }
  }
  return issues;
}

export function systemFieldErrors(
  section: SystemSection,
  draft: SystemDraft,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of validateSystemDraft(section, draft)) {
    if (!errors[issue.path]) errors[issue.path] = issue.message;
  }
  return errors;
}

export function systemValidationSummary(issues: readonly FieldIssue[]): string {
  if (issues.length === 0) return '';
  return `Fix ${issues.length} issue${issues.length === 1 ? '' : 's'} before saving.`;
}
