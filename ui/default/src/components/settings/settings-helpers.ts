import type { JsonObject, JsonValue } from '@/contracts/common';
import { routePath } from '@/contracts/endpoints';
import type { Backup, PendingBackupResponse, Rule } from '@/contracts/wire.generated';
import type { ProvenanceEntry, SharedScope } from '@/stores';
import type { UiError } from '@/stores';

// Pure helpers for the settings IA, provenance badges, form JSON validation,
// quick-reply shortcuts, regex rules, scroll settings, guided overrides, and
// shared download URLs. No Vue/store runtime imports so tests run in Node.

// --- Settings IA -------------------------------------------------------------

export type SettingsGroupId = 'behavior' | 'generation' | 'data' | 'info' | 'admin';

export type SettingsTabSlug =
  | 'defaults'
  | 'compression'
  | 'scroll'
  | 'roles'
  | 'queue'
  | 'images'
  | 'regex'
  | 'shared'
  | 'about'
  | 'debug'
  | 'system'
  | 'compression-server'
  | 'companion'
  | 'backup'
  | 'audit';

export interface SettingsGroupDef {
  id: SettingsGroupId;
  label: string;
}

export interface SettingsTabDef {
  slug: SettingsTabSlug;
  label: string;
  group: SettingsGroupId;
  description: string;
  adminOnly?: boolean;
}

export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: 'behavior', label: 'Behavior' },
  { id: 'generation', label: 'Generation' },
  { id: 'data', label: 'Data' },
  { id: 'info', label: 'Info' },
  { id: 'admin', label: 'Admin' },
];

export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  {
    slug: 'defaults',
    label: 'Defaults',
    group: 'behavior',
    description: 'Shipped seed catalogs, provenance, guided overrides, party persona default, and catalog seed actions.',
  },
  {
    slug: 'compression',
    label: 'Compression',
    group: 'behavior',
    description: 'Browser compression worker settings.',
  },
  {
    slug: 'scroll',
    label: 'Scroll',
    group: 'behavior',
    description: 'Scroll budgets, grouping, rebuild/cache timing, and lore allocation.',
  },
  {
    slug: 'roles',
    label: 'Connection roles',
    group: 'generation',
    description: 'Assign the default connections for chat, party replies, images, and guided generation.',
  },
  {
    slug: 'queue',
    label: 'Queue',
    group: 'generation',
    description: 'Job admission caps and adaptive throttling.',
  },
  {
    slug: 'images',
    label: 'Images',
    group: 'generation',
    description: 'Image generation defaults: connection, limits, dimensions, and sampling.',
  },
  {
    slug: 'regex',
    label: 'Regex',
    group: 'data',
    description: 'Request and response regex rules (whole-set editing).',
  },
  {
    slug: 'shared',
    label: 'Shared',
    group: 'data',
    description: 'Read-only shared folder file list and downloads for public and profile scopes.',
  },
  {
    slug: 'about',
    label: 'About',
    group: 'info',
    description: 'App versions, capabilities, and connection status.',
  },
  {
    slug: 'debug',
    label: 'Debug',
    group: 'info',
    description: 'UI debug preferences, diagnostics, and sync health.',
  },
  {
    slug: 'system',
    label: 'System',
    group: 'admin',
    description: 'System configuration, admin status, and server controls.',
    adminOnly: true,
  },
  {
    slug: 'compression-server',
    label: 'Compression server',
    group: 'admin',
    description: 'Server-owned compression policy and allowed profile options.',
    adminOnly: true,
  },
  {
    slug: 'companion',
    label: 'Companion',
    group: 'admin',
    description: 'Compression companion status and admin controls.',
    adminOnly: true,
  },
  {
    slug: 'backup',
    label: 'Backup',
    group: 'admin',
    description: 'Database backups: list, create, details, delete, and staged restore.',
    adminOnly: true,
  },
  {
    slug: 'audit',
    label: 'Audit',
    group: 'admin',
    description: 'Admin audit events: actor, event, target detail, and timestamps.',
    adminOnly: true,
  },
];

const TAB_BY_SLUG = new Map<string, SettingsTabDef>(
  SETTINGS_TABS.map((tab) => [tab.slug, tab]),
);

const DEFAULT_TAB: SettingsTabSlug = 'defaults';

export function isSettingsTab(value: unknown): value is SettingsTabSlug {
  return typeof value === 'string' && TAB_BY_SLUG.has(value);
}

export function settingsTab(slug: SettingsTabSlug): SettingsTabDef {
  return TAB_BY_SLUG.get(slug) ?? (TAB_BY_SLUG.get(DEFAULT_TAB) as SettingsTabDef);
}

export function settingsTabPath(slug: SettingsTabSlug): string {
  return `/settings/${slug}`;
}

/** Tabs visible to the current user (admin tabs hidden for non-admins). */
export function visibleSettingsTabs(isAdmin: boolean): SettingsTabDef[] {
  return SETTINGS_TABS.filter((tab) => !tab.adminOnly || isAdmin);
}

export interface SettingsGroupTabs {
  id: SettingsGroupId;
  label: string;
  tabs: SettingsTabDef[];
}

/** Grouped visible tabs; groups with no visible tabs are omitted. */
export function settingsGroupsFor(isAdmin: boolean): SettingsGroupTabs[] {
  const tabs = visibleSettingsTabs(isAdmin);
  const groups: SettingsGroupTabs[] = [];
  for (const group of SETTINGS_GROUPS) {
    const groupTabs = tabs.filter((tab) => tab.group === group.id);
    if (groupTabs.length > 0) groups.push({ id: group.id, label: group.label, tabs: groupTabs });
  }
  return groups;
}

/**
 * Resolve a route tab param: unknown or unauthorized (admin-only for a
 * non-admin) tabs fall back to the first visible page (`defaults`).
 */
export function resolveSettingsTab(
  raw: unknown,
  isAdmin: boolean,
): { tab: SettingsTabSlug; redirect: boolean } {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!isSettingsTab(value)) return { tab: DEFAULT_TAB, redirect: true };
  const def = TAB_BY_SLUG.get(value) as SettingsTabDef;
  if (def.adminOnly && !isAdmin) return { tab: DEFAULT_TAB, redirect: true };
  return { tab: value, redirect: false };
}

// --- General value helpers ---------------------------------------------------

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!(key in (b as Record<string, unknown>))) return false;
      if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type JsonParseOutcome =
  | { ok: true; value: JsonValue }
  | { ok: false; error: string };

export function parseJsonValue(text: string): JsonParseOutcome {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: false, error: 'JSON is empty' };
  try {
    return { ok: true, value: JSON.parse(trimmed) as JsonValue };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
}

export type JsonObjectOutcome =
  | { ok: true; value: JsonObject }
  | { ok: false; error: string };

export function parseJsonObjectText(text: string, allowEmpty = false): JsonObjectOutcome {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    if (allowEmpty) return { ok: true, value: {} };
    return { ok: false, error: 'JSON object is required' };
  }
  const parsed = parseJsonValue(trimmed);
  if (!parsed.ok) return parsed;
  if (!isPlainObject(parsed.value)) return { ok: false, error: 'Expected a JSON object ({ ... })' };
  const value: JsonObject = {};
  for (const [key, entry] of Object.entries(parsed.value)) {
    value[key] = entry as JsonValue;
  }
  return { ok: true, value };
}

export function formatJsonText(value: unknown): string {
  try {
    return JSON.stringify(value === undefined ? {} : value, null, 2);
  } catch {
    return '{}';
  }
}

// --- Provenance / seed badges ------------------------------------------------

export type BadgeSeverity = 'secondary' | 'success' | 'info' | 'warn' | 'danger' | 'contrast';

export interface SeedBadgeInfo {
  label: string;
  severity: BadgeSeverity;
}

export function seedBadge(entry: ProvenanceEntry | null | undefined): SeedBadgeInfo | null {
  if (!entry) return null;
  switch (entry.status) {
    case 'seeded':
      return { label: 'Default', severity: 'info' };
    case 'edited':
      return { label: 'Edited', severity: 'warn' };
    case 'missing':
      return { label: 'Missing', severity: 'secondary' };
    default:
      return null;
  }
}

export function canResetSeed(entry: ProvenanceEntry | null | undefined): boolean {
  return Boolean(entry && (entry.status === 'edited' || entry.status === 'missing'));
}

// --- UiError helpers ---------------------------------------------------------

export function isConflictUiError(error: UiError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'busy') return false;
  if (error.status === 409) return true;
  return (
    error.code === 'conflict' ||
    error.code === 'idempotency_conflict' ||
    error.code === 'ui_state_conflict'
  );
}

export function errorText(error: UiError | null | undefined, fallback = 'Request failed'): string {
  if (!error) return fallback;
  return error.requestId ? `${error.message} (request ${error.requestId})` : error.message;
}

// --- Numeric/string form helpers --------------------------------------------

export type NumberParseOutcome =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

/** Parse an optional number field; blank yields null. */
export function parseOptionalNumber(
  text: string | number | null | undefined,
  opts: { integer?: boolean; min?: number; max?: number; label?: string } = {},
): NumberParseOutcome {
  const label = opts.label ?? 'Value';
  if (text === null || text === undefined) return { ok: true, value: null };
  if (typeof text === 'number') {
    if (!Number.isFinite(text)) return { ok: false, error: `${label} must be a number` };
    return validateNumber(text, opts, label);
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return { ok: false, error: `${label} must be a number` };
  return validateNumber(num, opts, label);
}

function validateNumber(
  num: number,
  opts: { integer?: boolean; min?: number; max?: number },
  label: string,
): NumberParseOutcome {
  if (opts.integer && !Number.isInteger(num)) return { ok: false, error: `${label} must be a whole number` };
  if (opts.min !== undefined && num < opts.min) return { ok: false, error: `${label} must be at least ${opts.min}` };
  if (opts.max !== undefined && num > opts.max) return { ok: false, error: `${label} must be at most ${opts.max}` };
  return { ok: true, value: num };
}

/** Parse a required positive integer (blank/0 rejected). */
export function parsePositiveInt(
  text: string | number | null | undefined,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const raw = typeof text === 'number' ? text : Number(String(text ?? '').trim());
  if (text === null || text === undefined || String(text).trim() === '' || !Number.isFinite(raw)) {
    return { ok: false, error: `${label} is required and must be a positive whole number` };
  }
  if (!Number.isInteger(raw) || raw <= 0) {
    return { ok: false, error: `${label} must be a positive whole number` };
  }
  return { ok: true, value: raw };
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'n/a';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`;
}

// --- Quick reply shortcuts ---------------------------------------------------

export const RESERVED_SHORTCUTS: readonly string[] = [
  '/db',
  '/image',
  '/img',
  '/party',
  '/search',
  '/roll',
  '/lastreply',
];

/**
 * Normalize a quick-reply shortcut: trim, ensure one leading slash, collapse
 * whitespace to `-`, lowercase. Empty input stays empty.
 */
export function normalizeShortcut(input: string): string {
  const trimmed = String(input ?? '').trim();
  if (trimmed.length === 0) return '';
  const body = trimmed
    .replace(/^\/+/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
  if (body.length === 0) return '';
  return `/${body}`;
}

export interface ShortcutValidation {
  normalized: string;
  error: string | null;
}

export function validateQuickReplyShortcut(input: string): ShortcutValidation {
  const normalized = normalizeShortcut(input);
  if (normalized.length <= 1) {
    return { normalized, error: 'Shortcut is required (for example /hello)' };
  }
  if (RESERVED_SHORTCUTS.includes(normalized)) {
    return { normalized, error: `${normalized} is a reserved command and cannot be a quick reply shortcut` };
  }
  if (!/^\/[a-z0-9][a-z0-9._-]*$/.test(normalized)) {
    return {
      normalized,
      error: 'Shortcut may only use letters, digits, dots, dashes, and underscores after the slash',
    };
  }
  return { normalized, error: null };
}

// --- Regex rules -------------------------------------------------------------

/** Request-side message targets (server regex schema). */
export const REQUEST_TARGET_OPTIONS: readonly string[] = [
  'user_message',
  'party_message',
  'party_generation_request',
];

/** Response-side message targets (server regex schema). */
export const RESPONSE_TARGET_OPTIONS: readonly string[] = [
  'to_user_response',
  'to_party_response',
  'to_party_generation',
];

/** Request-side block groups (boolean rule fields). */
export const REQUEST_BLOCK_GROUPS: readonly string[] = [
  'instruction',
  'lore',
  'scenario',
  'history',
];

export const REGEX_FLAG_CHARS = 'imsU';

export interface RegexDraftLike {
  section?: string;
  find?: string;
  flags?: string;
  targets?: string[];
}

export interface RegexValidation {
  errors: string[];
  warnings: string[];
  inferredSection: 'request' | 'response' | null;
}

/** Determine the side a target list belongs to (null when mixed/empty). */
export function targetsSide(targets: readonly string[]): 'request' | 'response' | 'mixed' | null {
  const hasRequest = targets.some((target) => REQUEST_TARGET_OPTIONS.includes(target));
  const hasResponse = targets.some((target) => RESPONSE_TARGET_OPTIONS.includes(target));
  if (hasRequest && hasResponse) return 'mixed';
  if (hasRequest) return 'request';
  if (hasResponse) return 'response';
  return null;
}

/** Compile a regex pattern with flags; returns an error string or null (warning only). */
export function regexPatternError(pattern: string, flags?: string): string | null {
  try {
    // Constructing RegExp validates syntax and flags.
    // Server flags are Go/RE2 (i, m, s, U); client check is a warning only.
    new RegExp(pattern, (flags ?? '').replace(/U/g, ''));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'Invalid regular expression';
  }
}

export function validateRegexDraft(draft: RegexDraftLike): RegexValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const find = typeof draft.find === 'string' ? draft.find : '';
  const flags = typeof draft.flags === 'string' ? draft.flags : '';
  const targets = Array.isArray(draft.targets)
    ? draft.targets.filter((target): target is string => typeof target === 'string')
    : [];

  if (find.trim().length === 0) {
    errors.push('Find pattern is required');
  } else {
    const patternError = regexPatternError(find, flags);
    if (patternError) warnings.push(`Pattern does not compile client-side: ${patternError}`);
  }
  const side = targetsSide(targets);
  if (side === 'mixed') {
    errors.push('Targets must belong to one side only (request or response), not both');
  }
  const known =
    targets.every(
      (target) => REQUEST_TARGET_OPTIONS.includes(target) || RESPONSE_TARGET_OPTIONS.includes(target),
    );
  if (!known) errors.push('Targets must be known request or response targets');
  const section = draft.section === 'request' || draft.section === 'response' ? draft.section : null;
  if (section && side && side !== 'mixed' && side !== section) {
    errors.push(`Targets belong to the ${side} side, but the rule section is ${section}`);
  }
  if (flags.length > 0) {
    const invalid = [...flags].filter((char) => !REGEX_FLAG_CHARS.includes(char));
    if (invalid.length > 0) {
      warnings.push(`Unknown regex flags: ${invalid.join(', ')}`);
    }
  }
  return { errors, warnings, inferredSection: side === 'mixed' ? null : side };
}

// --- Regex rule list helpers -------------------------------------------------

export type RegexRuleSort = 'order' | 'name';

/** True when a rule's name, find pattern, or note contains the search text. */
export function regexRuleMatches(rule: Rule, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  const haystack = [rule.name, rule.find, rule.note]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join('\n')
    .toLowerCase();
  return haystack.includes(needle);
}

export function filterRegexRules(rules: readonly Rule[], query: string): Rule[] {
  return rules.filter((rule) => regexRuleMatches(rule, query));
}

/** Sort regex rules by draft order (unchanged) or case-insensitive name. */
export function sortRegexRules(rules: readonly Rule[], sort: RegexRuleSort): Rule[] {
  if (sort !== 'name') return [...rules];
  return [...rules].sort((a, b) => {
    const aLabel = a.name || a.id || '';
    const bLabel = b.name || b.id || '';
    return aLabel.localeCompare(bLabel, undefined, { sensitivity: 'base' });
  });
}

/** Compact preview of a collapsed rule: `/find/flags` plus optional note. */
export function regexRulePreview(rule: Rule): string {
  const pattern = `/${rule.find ?? ''}/${rule.flags ?? ''}`;
  const note = typeof rule.note === 'string' && rule.note.trim().length > 0 ? rule.note.trim() : '';
  return note ? `${pattern} - ${note}` : pattern;
}

// --- Scroll settings ---------------------------------------------------------

export const SCROLL_GROUPING_OPTIONS = [
  { label: 'Full round', value: 'full_round' },
  { label: 'Party rows', value: 'party_rows' },
];

export const SCROLL_BUDGET_MODE_OPTIONS = [
  { label: 'Simple', value: 'simple' },
  { label: 'Advanced', value: 'advanced' },
];

export const SCROLL_BUDGET_PRESET_OPTIONS = [
  { label: 'Balanced', value: 'balanced' },
  { label: 'Traditional', value: 'traditional' },
];

export const SCROLL_COMPRESSION_OPTIONS = [
  { label: 'Off', value: 'off' },
  { label: 'Light', value: 'light' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'Strong', value: 'strong' },
  { label: 'Custom', value: 'custom' },
];

export const SCROLL_CACHE_MODE_OPTIONS = [
  { label: 'Auto', value: 'auto' },
  { label: 'On', value: 'on' },
  { label: 'Off', value: 'off' },
];

export interface ScrollShares {
  reserved: number | null;
  verbatim: number | null;
  compression: number | null;
}

export const SCROLL_SHARE_FIELDS: ReadonlyArray<keyof ScrollShares> = [
  'reserved',
  'verbatim',
  'compression',
];

/** Validate advanced scroll share percentages: non-negative and sum <= 100. */
export function validateScrollShares(shares: Partial<ScrollShares>): string[] {
  const errors: string[] = [];
  let sum = 0;
  for (const key of SCROLL_SHARE_FIELDS) {
    const value = shares[key];
    if (value === null || value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${key} share must be a number`);
      continue;
    }
    if (value < 0) errors.push(`${key} share must be >= 0`);
    if (value > 100) errors.push(`${key} share must be <= 100`);
    sum += value;
  }
  if (errors.length === 0 && sum > 100 + 1e-6) {
    errors.push(`Shares total ${sum}% and must sum to 100% or less`);
  }
  return errors;
}

export function scrollSharesSum(shares: Partial<ScrollShares>): number {
  let sum = 0;
  for (const key of SCROLL_SHARE_FIELDS) {
    const value = shares[key];
    if (typeof value === 'number' && Number.isFinite(value)) sum += value;
  }
  return sum;
}

export interface ScrollDraft {
  turn_grouping: string;
  party_turn_grouping: string;
  lore_tokens: string;
  lore_percent: string;
  lore_transient_percent: string;
  lore_append_tokens: string;
  lore_append_percent: string;
  lore_allow_overage: boolean;
  budget_mode: string;
  budget_preset: string;
  budget_compression: string;
  rebuild_turns: string;
  current_turn_tokens: string;
  current_turn_percent: string;
  recent_rounds: string;
  ramp_min: string;
  ramp_max: string;
  share_reserved: string;
  share_verbatim: string;
  share_compression: string;
  ttl_secs: string;
  death_secs: string;
  prompt_cache_key: string;
  previous_response_id: string;
}

export function scrollDraftFromValues(values: Record<string, unknown>): ScrollDraft {
  const numText = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  const str = (value: unknown, fallback: string): string =>
    typeof value === 'string' && value.length > 0 ? value : fallback;
  const lore = isPlainObject(values.lore) ? values.lore : {};
  const connection = isPlainObject(values.connection) ? values.connection : {};
  const budget = isPlainObject(connection.budget) ? connection.budget : {};
  const cache = isPlainObject(connection.cache) ? connection.cache : {};
  const shares = isPlainObject(budget.shares) ? budget.shares : {};
  return {
    turn_grouping: str(values.turn_grouping, 'full_round'),
    party_turn_grouping: str(values.party_turn_grouping, 'party_rows'),
    lore_tokens: numText(lore.tokens),
    lore_percent: numText(lore.percent),
    lore_transient_percent: numText(lore.transient_percent),
    lore_append_tokens: numText(lore.append_tokens),
    lore_append_percent: numText(lore.append_percent),
    lore_allow_overage: lore.allow_overage === true,
    budget_mode: str(budget.mode, 'simple'),
    budget_preset: str(budget.preset, 'balanced'),
    budget_compression: str(budget.compression, 'balanced'),
    rebuild_turns: numText(budget.rebuild_turns),
    current_turn_tokens: numText(budget.current_turn_tokens),
    current_turn_percent: numText(budget.current_turn_percent),
    recent_rounds: numText(budget.recent_rounds),
    ramp_min: numText(budget.ramp_min),
    ramp_max: numText(budget.ramp_max),
    share_reserved: numText(shares.reserved),
    share_verbatim: numText(shares.verbatim),
    share_compression: numText(shares.compression),
    ttl_secs: numText(cache.ttl_secs),
    death_secs: numText(cache.death_secs),
    prompt_cache_key: str(cache.prompt_cache_key, 'auto'),
    previous_response_id: str(cache.previous_response_id, 'auto'),
  };
}

export function scrollSharesFromDraft(draft: ScrollDraft): ScrollShares {
  const parse = (text: string): number | null => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return null;
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : Number.NaN;
  };
  return {
    reserved: parse(draft.share_reserved),
    verbatim: parse(draft.share_verbatim),
    compression: parse(draft.share_compression),
  };
}

export interface ScrollDraftValidation {
  errors: { field: string; message: string }[];
}

export function validateScrollDraft(draft: ScrollDraft): ScrollDraftValidation {
  const errors: { field: string; message: string }[] = [];
  const check = (
    field: keyof ScrollDraft,
    label: string,
    opts: { integer?: boolean; min?: number; max?: number },
  ): void => {
    const outcome = parseOptionalNumber(draft[field] as string, { ...opts, label });
    if (!outcome.ok) errors.push({ field, message: outcome.error });
  };
  check('lore_tokens', 'Lore tokens', { integer: true, min: 0, max: 64000 });
  check('lore_percent', 'Lore percent', { min: 0, max: 80 });
  check('lore_transient_percent', 'Transient lore percent', { min: 0, max: 100 });
  check('lore_append_tokens', 'Lore append tokens', { integer: true, min: 0, max: 64000 });
  check('lore_append_percent', 'Lore append percent', { min: 0, max: 100 });
  check('rebuild_turns', 'Rebuild turns', { integer: true, min: 0 });
  check('current_turn_tokens', 'Current turn tokens', { integer: true, min: 0 });
  check('current_turn_percent', 'Current turn percent', { min: 0, max: 100 });
  check('recent_rounds', 'Recent rounds', { integer: true, min: 0 });
  check('ramp_min', 'Ramp min', { integer: true, min: 0 });
  check('ramp_max', 'Ramp max', { integer: true, min: 1 });
  check('ttl_secs', 'Cache TTL seconds', { integer: true, min: 0 });
  check('death_secs', 'Cache death seconds', { integer: true, min: 0 });
  if (draft.budget_mode === 'advanced') {
    const shareErrors = validateScrollShares(scrollSharesFromDraft(draft));
    for (const message of shareErrors) errors.push({ field: 'shares', message });
  }
  return { errors };
}

const SCROLL_LORE_NUMBER_FIELDS: ReadonlyArray<[keyof ScrollDraft, keyof JsonObject, string]> = [
  ['lore_tokens', 'tokens', 'Lore tokens'],
  ['lore_percent', 'percent', 'Lore percent'],
  ['lore_transient_percent', 'transient_percent', 'Transient lore percent'],
  ['lore_append_tokens', 'append_tokens', 'Lore append tokens'],
  ['lore_append_percent', 'append_percent', 'Lore append percent'],
];

const SCROLL_BUDGET_NUMBER_FIELDS: ReadonlyArray<[keyof ScrollDraft, keyof JsonObject, string]> = [
  ['rebuild_turns', 'rebuild_turns', 'Rebuild turns'],
  ['current_turn_tokens', 'current_turn_tokens', 'Current turn tokens'],
  ['current_turn_percent', 'current_turn_percent', 'Current turn percent'],
  ['recent_rounds', 'recent_rounds', 'Recent rounds'],
  ['ramp_min', 'ramp_min', 'Ramp min'],
  ['ramp_max', 'ramp_max', 'Ramp max'],
];

const SCROLL_CACHE_NUMBER_FIELDS: ReadonlyArray<[keyof ScrollDraft, keyof JsonObject, string]> = [
  ['ttl_secs', 'ttl_secs', 'Cache TTL seconds'],
  ['death_secs', 'death_secs', 'Cache death seconds'],
];

const SCROLL_SHARE_DRAFT_KEYS: ReadonlyArray<[keyof ScrollDraft, keyof ScrollShares]> = [
  ['share_reserved', 'reserved'],
  ['share_verbatim', 'verbatim'],
  ['share_compression', 'compression'],
];

/** Build the nested `scroll` section patch for changed fields relative to the baseline draft. */
export function scrollPatchFromDraft(baseline: ScrollDraft, draft: ScrollDraft): JsonObject {
  const patch: JsonObject = {};
  if (draft.turn_grouping !== baseline.turn_grouping) patch.turn_grouping = draft.turn_grouping;
  if (draft.party_turn_grouping !== baseline.party_turn_grouping) {
    patch.party_turn_grouping = draft.party_turn_grouping;
  }

  const lore: JsonObject = {};
  for (const [draftKey, apiKey, label] of SCROLL_LORE_NUMBER_FIELDS) {
    if (draft[draftKey] === baseline[draftKey]) continue;
    const parsed = parseOptionalNumber(draft[draftKey] as string, { label });
    if (parsed.ok) lore[apiKey] = parsed.value;
  }
  if (draft.lore_allow_overage !== baseline.lore_allow_overage) {
    lore.allow_overage = draft.lore_allow_overage;
  }
  if (Object.keys(lore).length > 0) patch.lore = lore;

  const budget: JsonObject = {};
  const budgetText = (key: keyof ScrollDraft, apiKey: string): void => {
    if (draft[key] !== baseline[key]) budget[apiKey] = draft[key];
  };
  budgetText('budget_mode', 'mode');
  budgetText('budget_preset', 'preset');
  budgetText('budget_compression', 'compression');
  for (const [draftKey, apiKey, label] of SCROLL_BUDGET_NUMBER_FIELDS) {
    if (draft[draftKey] === baseline[draftKey]) continue;
    const parsed = parseOptionalNumber(draft[draftKey] as string, { label });
    if (parsed.ok) budget[apiKey] = parsed.value;
  }
  const shares: JsonObject = {};
  let sharesChanged = false;
  for (const [draftKey, apiKey] of SCROLL_SHARE_DRAFT_KEYS) {
    if (draft[draftKey] === baseline[draftKey]) continue;
    const parsed = parseOptionalNumber(draft[draftKey] as string);
    shares[apiKey] = parsed.ok ? parsed.value : null;
    sharesChanged = true;
  }
  if (sharesChanged) budget.shares = shares;

  const cache: JsonObject = {};
  if (draft.prompt_cache_key !== baseline.prompt_cache_key) {
    cache.prompt_cache_key = draft.prompt_cache_key;
  }
  if (draft.previous_response_id !== baseline.previous_response_id) {
    cache.previous_response_id = draft.previous_response_id;
  }
  for (const [draftKey, apiKey, label] of SCROLL_CACHE_NUMBER_FIELDS) {
    if (draft[draftKey] === baseline[draftKey]) continue;
    const parsed = parseOptionalNumber(draft[draftKey] as string, { label });
    if (parsed.ok) cache[apiKey] = parsed.value;
  }

  if (Object.keys(budget).length > 0 || Object.keys(cache).length > 0) {
    const connection: JsonObject = {};
    if (Object.keys(budget).length > 0) connection.budget = budget;
    if (Object.keys(cache).length > 0) connection.cache = cache;
    patch.connection = connection;
  }
  return patch;
}

// --- Guided overrides --------------------------------------------------------

export interface GuidedOverrideValidation {
  ok: boolean;
  errors: string[];
  template: string | null;
  schema: string | null;
}

/** Validate guided override template/schema text; empty means inherit shipped. */
export function validateGuidedOverrideDraft(
  templateText: string,
  schemaText: string,
): GuidedOverrideValidation {
  const errors: string[] = [];
  const template = templateText.trim().length > 0 ? templateText : null;
  let schema: string | null = null;
  if (schemaText.trim().length > 0) {
    const parsed = parseJsonObjectText(schemaText);
    if (!parsed.ok) errors.push(`Schema: ${parsed.error}`);
    else schema = JSON.stringify(parsed.value);
  }
  return { ok: errors.length === 0, errors, template, schema };
}

// --- Backup / shared URLs ----------------------------------------------------

export function describeRestoreStatus(status: PendingBackupResponse | null | undefined): string {
  if (!status || !status.pending) return 'No restore staged.';
  const restore = status.restore ?? null;
  if (!restore) return 'A restore is pending.';
  const parts = [`Restore of backup ${restore.source || '(unknown)'} is staged`];
  if (restore.staged) parts.push(`staged as ${restore.staged}`);
  if (restore.created_at) parts.push(`created ${new Date(restore.created_at).toISOString()}`);
  return `${parts.join(', ')}. Restart the server to apply.`;
}

export function restoreStageState(status: PendingBackupResponse | null | undefined): 'none' | 'staged' {
  if (!status || !status.pending) return 'none';
  return status.restore ? 'staged' : 'none';
}

export function backupTimestampLabel(backup: Pick<Backup, 'created_at'>): string {
  return new Date(backup.created_at).toISOString();
}

export function sharedDownloadUrl(scope: SharedScope | string, name: string): string {
  return `${routePath('shared.files.download', { name })}?root=${encodeURIComponent(scope)}`;
}

export function sharedScopeLabel(scope: SharedScope | string): string {
  return scope === 'profile' ? 'Profile' : 'Public';
}

// --- Compression / image / queue validation ---------------------------------

export function validateCompressionDraft(values: {
  rate?: number | null;
  keep_turns?: number | null;
  min_chars?: number | null;
  chunk_size?: number | null;
  chunk_overlap?: number | null;
  server_rate?: number | null;
}): string[] {
  const errors: string[] = [];
  for (const [key, label] of [
    ['rate', 'Rate'],
    ['server_rate', 'Server rate'],
  ] as const) {
    const value = values[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      errors.push(`${label} must be between 0 and 1`);
    }
  }
  for (const [key, label, min] of [
    ['keep_turns', 'Keep turns', 0],
    ['min_chars', 'Min chars', 0],
    ['chunk_size', 'Chunk size', 1],
    ['chunk_overlap', 'Chunk overlap', 0],
  ] as const) {
    const value = values[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
      errors.push(
        min === 1
          ? `${label} must be a positive whole number`
          : `${label} must be zero or a positive whole number`,
      );
    }
  }
  if (
    typeof values.chunk_overlap === 'number' &&
    Number.isInteger(values.chunk_overlap) &&
    values.chunk_overlap > 100
  ) {
    errors.push('Chunk overlap must be at most 100');
  }
  return errors;
}

export function validateImageDefaults(values: {
  width?: number | null;
  height?: number | null;
  steps?: number | null;
  cfg?: number | null;
  max_tokens?: number | null;
  max_turns?: number | null;
}): string[] {
  const errors: string[] = [];
  for (const [key, label] of [
    ['width', 'Width'],
    ['height', 'Height'],
    ['steps', 'Steps'],
    ['max_tokens', 'Max tokens'],
    ['max_turns', 'Max turns'],
  ] as const) {
    const value = values[key];
    if (typeof value === 'number' && (!Number.isInteger(value) || value <= 0)) {
      errors.push(`${label} must be a positive whole number`);
    }
  }
  if (typeof values.cfg === 'number' && (!Number.isFinite(values.cfg) || values.cfg <= 0)) {
    errors.push('CFG must be greater than zero');
  }
  return errors;
}

export function validateQueueDraft(values: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const [key, label] of [
    ['api_slots', 'API slots'],
    ['connection_slots', 'Connection slots'],
    ['max_global_jobs', 'Max global jobs'],
    ['max_chat_jobs', 'Max chat jobs per chat'],
  ] as const) {
    const value = values[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      errors.push(`${label} must be a positive whole number`);
    }
  }
  const adaptive = values.adaptive;
  if (isPlainObject(adaptive)) {
    for (const [key, label] of [
      ['min_concurrency', 'Adaptive min concurrency'],
      ['pool_max', 'Adaptive pool max'],
      ['increment_timer_secs', 'Adaptive increment timer'],
      ['initial_cooldown_secs', 'Adaptive initial cooldown'],
      ['max_cooldown_secs', 'Adaptive max cooldown'],
      ['max_retry_wait_secs', 'Adaptive max retry wait'],
      ['max_attempts', 'Adaptive max attempts'],
    ] as const) {
      const value = adaptive[key];
      if (value === undefined || value === null) continue;
      const min = key === 'initial_cooldown_secs' || key === 'max_cooldown_secs' || key === 'max_retry_wait_secs' ? 0 : 1;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
        errors.push(`${label} must be a whole number of at least ${min}`);
      }
    }
  }
  return errors;
}
