import type { JsonObject, JsonValue } from '../contracts/common';
import type {
  Backup,
  ChangePasswordRequestStrict,
  PendingBackupResponse,
  ProfileConfigPatchRequestStrict,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  RestoreStagedResponse,
  Rule,
  RuleSet,
  RuleSetStrict,
  RuleStrict,
  SystemConfigPatchRequestStrict,
  UpdateAccountRequestStrict,
} from '../contracts/wire.generated';
import { cloneValue, getByPath, isRecord, setByPath } from './helpers';

// Pure settings/profile-config mapping helpers shared by the settings store
// and tests. No Vue/sync/Dexie imports.

// --- Connection role keys (profile config paths) -----------------------------

export const CONNECTION_ROLE_KEYS = [
  'chat.connection_id',
  'party.role.response_connection_id',
  'party.role.generation_connection_id',
  'image.connection_id',
  'image.text_connection_id',
  'guided.connection_id',
] as const;
export type ConnectionRoleKey = (typeof CONNECTION_ROLE_KEYS)[number];
export type ConnectionRoles = Record<ConnectionRoleKey, string | null>;

/** Read the profile config role assignments (empty string -> null). */
export function connectionRolesFromValues(values: unknown): ConnectionRoles {
  const out = {} as ConnectionRoles;
  for (const key of CONNECTION_ROLE_KEYS) {
    const raw = getByPath(values, key);
    const text = typeof raw === 'string' ? raw.trim() : '';
    out[key] = text.length > 0 ? text : null;
  }
  return out;
}

/** Build a nested profile config patch from role assignments (null clears). */
export function buildRolesConfigPatch(
  patch: Partial<Record<ConnectionRoleKey, string | null>>,
): JsonObject {
  let out: Record<string, unknown> = {};
  for (const key of CONNECTION_ROLE_KEYS) {
    if (!(key in patch) || patch[key] === undefined) continue;
    const value = patch[key];
    const normalized = typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
    out = setByPath(out, key, normalized);
  }
  return out as JsonObject;
}

// --- Profile config sections -------------------------------------------------

export type ProfileSectionKey =
  | 'image'
  | 'scroll'
  | 'generation'
  | 'compression'
  | 'party'
  | 'guided'
  | 'history'
  | 'prompting';

/** UI section name -> real profile config top-level key. */
export const API_SECTION_CONFIG_KEYS = {
  images: 'image',
  scroll: 'scroll',
  queue: 'generation',
  compression: 'compression',
} as const;
export type ApiSectionName = keyof typeof API_SECTION_CONFIG_KEYS;

export interface ProfileSectionSettings<T> {
  values: T;
  revision: number;
}

export interface ImageSettingsValues {
  connection_id?: string;
  text_connection_id?: string;
  max_tokens?: number;
  max_turns?: number;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
}

export interface GeneratorAdaptiveSettings {
  enabled?: boolean;
  min_concurrency?: number;
  pool_max?: number;
  increment_timer_secs?: number;
  initial_cooldown_secs?: number;
  max_cooldown_secs?: number;
  max_retry_wait_secs?: number;
  max_attempts?: number;
}

export interface GenerationSettingsValues {
  api_slots?: number;
  connection_slots?: number;
  max_global_jobs?: number;
  max_chat_jobs?: number;
  adaptive?: GeneratorAdaptiveSettings;
}

export interface CompressionSettingsValues {
  enabled?: boolean;
  profile?: string;
  rate?: number;
  keep_turns?: number;
  min_chars?: number;
  chunk_size?: number;
  chunk_overlap?: number;
  model?: string;
  quantize?: string;
  use_server?: boolean;
  server_profile?: string;
  server_rate?: number;
}

export interface ScrollLoreSettings {
  tokens?: number;
  percent?: number;
  transient_percent?: number;
  append_tokens?: number;
  append_percent?: number;
  allow_overage?: boolean;
}

export interface ScrollBudgetShares {
  reserved?: number | null;
  verbatim?: number | null;
  compression?: number | null;
}

export interface ScrollBudgetSettings {
  mode?: string;
  preset?: string;
  compression?: string;
  rebuild_turns?: number;
  current_turn_tokens?: number;
  current_turn_percent?: number;
  recent_rounds?: number;
  shares?: ScrollBudgetShares;
  ramp_min?: number;
  ramp_max?: number;
}

export interface ScrollCacheSettings {
  ttl_secs?: number;
  death_secs?: number;
  previous_response_id?: string;
  prompt_cache_key?: string;
}

export interface ScrollSettingsValues {
  turn_grouping?: string;
  party_turn_grouping?: string;
  lore?: ScrollLoreSettings;
  connection?: {
    budget?: ScrollBudgetSettings;
    cache?: ScrollCacheSettings;
  };
}

/** Extract one profile config top-level section object (null when absent). */
export function sectionValues<T extends object>(
  configValues: unknown,
  key: ProfileSectionKey,
): T | null {
  if (!isRecord(configValues)) return null;
  const raw = configValues[key];
  return isRecord(raw) ? (raw as T) : null;
}

/**
 * Build a sparse profile config patch scoped to one section. Clear paths are
 * section-relative dotted paths and are prefixed with the section key.
 */
export function buildSectionPatchRequest(
  section: ProfileSectionKey,
  patch: JsonObject,
  clear: readonly string[] | undefined,
  expectedRevision: number,
): ProfileConfigPatchRequestStrict {
  const body: ProfileConfigPatchRequestStrict = {
    expected_revision: expectedRevision,
  };
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'expected_revision') continue;
    cleaned[key] = cloneValue(value);
  }
  if (Object.keys(cleaned).length > 0) {
    body.patch = { [section]: cleaned as JsonObject };
  }
  const clears = (clear ?? [])
    .map((path) => path.trim())
    .filter((path) => path.length > 0)
    .map((path) => (path === section || path.startsWith(`${section}.`) ? path : `${section}.${path}`));
  if (clears.length > 0) body.clear = [...new Set(clears)];
  return body;
}

/** Build a full profile config patch body (paths already absolute). */
export function buildProfileConfigPatch(
  patch: JsonObject,
  clear: readonly string[] | undefined,
  expectedRevision: number,
): ProfileConfigPatchRequestStrict {
  const body: ProfileConfigPatchRequestStrict = { expected_revision: expectedRevision };
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'expected_revision') continue;
    cleaned[key] = cloneValue(value);
  }
  if (Object.keys(cleaned).length > 0) body.patch = cleaned as JsonObject;
  const clears = (clear ?? []).map((path) => path.trim()).filter((path) => path.length > 0);
  if (clears.length > 0) body.clear = [...new Set(clears)];
  return body;
}

// --- Provenance / defaults ---------------------------------------------------

export type ProvenanceEntry = {
  leaf_hash: string;
  path: string;
  source_version: string;
  status: string;
  unit: string;
  updated_at: number;
};

export type ProvenanceMap = Record<string, ProvenanceEntry>;

/** Map the defaults provenance array into a path-keyed record. */
export function provenanceByPath(
  entries: readonly ProvenanceEntry[] | null | undefined,
): ProvenanceMap {
  const out: ProvenanceMap = {};
  for (const entry of entries ?? []) {
    if (typeof entry.path === 'string' && entry.path.length > 0) out[entry.path] = entry;
  }
  return out;
}

// --- Profile regex rule-set editing model ------------------------------------

export type RegexSection = 'request' | 'response';

export interface RegexRuleSet {
  request: Rule[];
  response: Rule[];
}

const RULE_OPTIONAL_KEYS = [
  'id',
  'note',
  'targets',
  'boundary_begin',
  'boundary_end',
  'flags',
  'command',
  'capture_once',
  'instruction',
  'lore',
  'scenario',
  'history',
  'older_than',
  'enabled',
] as const;

function withRuleId(rule: Rule, section: RegexSection, index: number): Rule {
  const existing = typeof rule.id === 'string' && rule.id.trim().length > 0 ? rule.id : null;
  const id = existing ?? `legacy:${section}:${index}`;
  return { ...cloneValue(rule), id };
}

/** Normalize a wire RuleSet into two keyed arrays (stable ids added when absent). */
export function normalizeRuleSet(rules: RuleSet | null | undefined): RegexRuleSet {
  const request = Array.isArray(rules?.request) ? rules.request : [];
  const response = Array.isArray(rules?.response) ? rules.response : [];
  return {
    request: request.map((rule, index) => withRuleId(rule, 'request', index)),
    response: response.map((rule, index) => withRuleId(rule, 'response', index)),
  };
}

/** Keep only server rule fields (strict payload) for PUT. */
export function toRulePayload(rule: Rule): RuleStrict {
  const out: Record<string, unknown> = {
    name: typeof rule.name === 'string' ? rule.name : '',
    find: typeof rule.find === 'string' ? rule.find : '',
    replace: typeof rule.replace === 'string' ? rule.replace : '',
  };
  const source = rule as Record<string, unknown>;
  for (const key of RULE_OPTIONAL_KEYS) {
    const value = source[key];
    if (value !== undefined) out[key] = cloneValue(value);
  }
  return out as RuleStrict;
}

export function toRuleSetPayload(set: RegexRuleSet): RuleSetStrict {
  return {
    request: set.request.map(toRulePayload),
    response: set.response.map(toRulePayload),
  };
}

export function findRuleIndex(set: RegexRuleSet, section: RegexSection, ruleId: string): number {
  return set[section].findIndex((rule) => rule.id === ruleId);
}

export function addRuleToSet(
  set: RegexRuleSet,
  section: RegexSection,
  rule: Rule,
): RegexRuleSet {
  return {
    request: section === 'request' ? [...set.request, cloneValue(rule)] : [...set.request],
    response: section === 'response' ? [...set.response, cloneValue(rule)] : [...set.response],
  };
}

export function updateRuleInSet(
  set: RegexRuleSet,
  section: RegexSection,
  ruleId: string,
  patch: Partial<Rule>,
): RegexRuleSet {
  const list = set[section].map((rule) => {
    if (rule.id !== ruleId) return rule;
    const next: Rule = { ...cloneValue(rule), ...cloneValue(patch), id: rule.id };
    return next;
  });
  return {
    request: section === 'request' ? list : [...set.request],
    response: section === 'response' ? list : [...set.response],
  };
}

export function removeRuleFromSet(
  set: RegexRuleSet,
  section: RegexSection,
  ruleId: string,
): RegexRuleSet {
  return {
    request: section === 'request' ? set.request.filter((rule) => rule.id !== ruleId) : [...set.request],
    response:
      section === 'response' ? set.response.filter((rule) => rule.id !== ruleId) : [...set.response],
  };
}

/** Duplicate a rule directly after the original with a new id and "copy" name. */
export function duplicateRuleInSet(
  set: RegexRuleSet,
  section: RegexSection,
  ruleId: string,
  newId: string,
): RegexRuleSet | null {
  const list = set[section];
  const index = findRuleIndex(set, section, ruleId);
  if (index < 0) return null;
  const original = list[index] as Rule;
  const copy: Rule = {
    ...cloneValue(original),
    id: newId,
    name: `${original.name || 'Untitled rule'} copy`,
  };
  const next = [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  return {
    request: section === 'request' ? next : [...set.request],
    response: section === 'response' ? next : [...set.response],
  };
}

/**
 * Merge imported rules into the current set. Imported rules with missing or
 * colliding ids receive a fresh id from `newId`; appended after existing rules.
 */
export function mergeRuleSets(
  current: RegexRuleSet,
  incoming: RegexRuleSet,
  newId: () => string,
): RegexRuleSet {
  const mergeSection = (section: RegexSection): Rule[] => {
    const out = [...current[section]];
    const seen = new Set(out.map((rule) => rule.id));
    for (const rule of incoming[section]) {
      const rawId = typeof rule.id === 'string' && rule.id.length > 0 ? rule.id : null;
      // Synthetic ids from normalizeRuleSet are not server ids; assign fresh ones.
      const existingId = rawId && !rawId.startsWith('legacy:') ? rawId : null;
      const id = existingId && !seen.has(existingId) ? existingId : newId();
      seen.add(id);
      out.push({ ...cloneValue(rule), id });
    }
    return out;
  };
  return { request: mergeSection('request'), response: mergeSection('response') };
}

// --- Account / admin / backup request builders -------------------------------

/** Explicit expected revision when provided, else the loaded record revision, else 0. */
export function expectedRevisionOf(
  record: { revision?: number } | null | undefined,
  explicit?: number,
): number {
  if (typeof explicit === 'number' && Number.isInteger(explicit)) return explicit;
  const revision = record?.revision;
  return typeof revision === 'number' && Number.isInteger(revision) ? revision : 0;
}

export interface AccountPatchInput {
  username?: string | null;
  is_admin?: boolean | null;
  active?: boolean | null;
  password?: string | null;
  expected_revision?: number;
}

/** Build the strict PATCH /admin/accounts/{id} body. */
export function buildAccountUpdateRequest(
  patch: AccountPatchInput,
  fallbackRevision: number,
): UpdateAccountRequestStrict {
  const body: UpdateAccountRequestStrict = {
    expected_revision: expectedRevisionOf({ revision: fallbackRevision }, patch.expected_revision),
  };
  for (const key of ['username', 'is_admin', 'active', 'password'] as const) {
    if (patch[key] !== undefined) {
      (body as Record<string, unknown>)[key] = patch[key];
    }
  }
  return body;
}

/** Map POST /admin/backups/{name}/restore into the pending-status shape. */
export function restoreStatusFromStage(res: RestoreStagedResponse): PendingBackupResponse {
  return { pending: true, restore: cloneValue(res.pending) };
}

export interface SystemConfigPatchShape {
  patch?: JsonObject;
  clear?: string[];
  expected_revision?: number;
  single_account_id?: string;
}

/** Build the strict PATCH /admin/system-config body (mode switch target included). */
export function buildSystemConfigPatchRequest(
  input: SystemConfigPatchShape,
  fallbackRevision: number,
): SystemConfigPatchRequestStrict {
  const body: SystemConfigPatchRequestStrict = {
    expected_revision: expectedRevisionOf({ revision: fallbackRevision }, input.expected_revision),
  };
  if (input.patch && Object.keys(input.patch).length > 0) {
    body.patch = cloneValue(input.patch) as JsonObject;
  }
  if (input.clear && input.clear.length > 0) body.clear = [...input.clear];
  const singleAccountId = typeof input.single_account_id === 'string' ? input.single_account_id.trim() : '';
  if (singleAccountId.length > 0) body.single_account_id = singleAccountId;
  return body;
}

/** Build the strict POST /account/password body. */
export function buildChangePasswordRequest(
  currentPassword: string,
  newPassword: string,
): ChangePasswordRequestStrict {
  return { current_password: currentPassword, new_password: newPassword };
}

/** Key a backup summary by its stable `name`. */
export function backupKey(backup: Pick<Backup, 'name'>): string {
  return backup.name;
}

/** Narrow the raw profile config response to its values object (null if absent). */
export function configValuesOf(response: ProfileConfigResponse | null | undefined): JsonObject | null {
  return response ? (response.values as JsonObject) : null;
}

/** Narrow the raw effective response to its values object (null if absent). */
export function effectiveValuesOf(
  response: ProfileEffectiveResponse | null | undefined,
): JsonObject | null {
  return response ? (response.values as JsonObject) : null;
}

/** Safe JSON clone accepting unknown values (throws on non-JSON; callers surface error). */
export function cloneJsonObject(value: unknown): JsonObject {
  if (!isRecord(value)) return {};
  return cloneValue(value) as JsonObject;
}

/** Coerce a JsonObject patch value to a plain JSON-safe object. */
export function asJsonObjectPatch(value: unknown): JsonObject {
  if (!isRecord(value)) return {};
  return cloneValue(value) as JsonObject;
}

/** Empty string or null -> null; trimmed non-empty string -> string. */
export function optionalConnectionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Read a JsonValue from profile config values by dotted path. */
export function configPathValue(values: JsonObject | null | undefined, path: string): JsonValue | undefined {
  const raw = getByPath(values ?? {}, path);
  return raw === undefined ? undefined : (raw as JsonValue);
}
