import type { JsonObject } from '@/contracts/common';
import type {
  APIDTO,
  APIInputStrict,
  APIPatchRequestStrict,
  ConnectionDTO,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  LookupEntryDTO,
  LookupResponse,
  PutSecretRequestStrict,
  SecretDTO,
  TestConnectionResponse,
} from '@/contracts/wire.generated';
import type { ConnectionRoleKey, ConnectionRoles } from '@/stores';
import { deepEqual, parseOptionalNumber } from './settings-helpers';

// Pure draft/validation/patch helpers for the Connections page (secrets, API
// endpoints, connection profiles), display summaries, and connection roles over
// the real wire DTOs.

export interface FieldIssue {
  path: string;
  message: string;
}

export interface RoleDefinition {
  value: ConnectionRoleKey;
  label: string;
  description: string;
  needsImage: boolean;
  /** Party text role pair: written together, never one half alone. */
  pair?: boolean;
}

export const CONNECTION_ROLE_DEFS: readonly RoleDefinition[] = [
  {
    value: 'chat.connection_id',
    label: 'Normal chat',
    description: 'New-chat preselection and cleared chat connection override inheritance; never a silent fallback',
    needsImage: false,
  },
  {
    value: 'party.role.response_connection_id',
    label: 'Party replies',
    description: 'Party member replies; written together with party generation',
    needsImage: false,
    pair: true,
  },
  {
    value: 'party.role.generation_connection_id',
    label: 'Party generation',
    description: 'Grouped party and universe reaction generation; written together with party replies',
    needsImage: false,
    pair: true,
  },
  {
    value: 'image.connection_id',
    label: 'Image',
    description: 'Profile image generation connection',
    needsImage: true,
  },
  {
    value: 'image.text_connection_id',
    label: 'Image text',
    description: 'Image prompt-writing text generation connection',
    needsImage: false,
  },
  {
    value: 'guided.connection_id',
    label: 'Guided',
    description: 'Guided generation runs',
    needsImage: false,
  },
];

export const PARTY_ROLE_PAIR_KEYS = [
  'party.role.response_connection_id',
  'party.role.generation_connection_id',
] as const;

export function isPartyPairRole(role: ConnectionRoleKey): boolean {
  return (PARTY_ROLE_PAIR_KEYS as readonly string[]).includes(role);
}

export type RoleDraft = Record<ConnectionRoleKey, string>;

export function createRoleDraft(roles: ConnectionRoles | null | undefined): RoleDraft {
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const out = {} as RoleDraft;
  for (const def of CONNECTION_ROLE_DEFS) out[def.value] = text(roles?.[def.value]);
  return out;
}

/** Address the first invalid role pairing condition (party pair half-set). */
export function validateRoleDraft(draft: RoleDraft): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const response = draft['party.role.response_connection_id'].trim();
  const generation = draft['party.role.generation_connection_id'].trim();
  if ((response.length > 0) !== (generation.length > 0)) {
    issues.push({
      path: 'party.role',
      message: 'Party replies and party generation must be set together (choose both or clear both).',
    });
  }
  return issues;
}

/**
 * Build the profile config role patch. Whenever either half of the party pair
 * changes, both keys are included so the pair is always written together.
 */
export function buildRolePatch(
  baseline: RoleDraft,
  draft: RoleDraft,
): Partial<Record<ConnectionRoleKey, string | null>> {
  const patch: Partial<Record<ConnectionRoleKey, string | null>> = {};
  const changed = new Set<ConnectionRoleKey>();
  for (const def of CONNECTION_ROLE_DEFS) {
    if (draft[def.value] !== baseline[def.value]) changed.add(def.value);
  }
  if (
    changed.has('party.role.response_connection_id') ||
    changed.has('party.role.generation_connection_id')
  ) {
    changed.add('party.role.response_connection_id');
    changed.add('party.role.generation_connection_id');
  }
  for (const def of CONNECTION_ROLE_DEFS) {
    if (!changed.has(def.value)) continue;
    const value = draft[def.value].trim();
    patch[def.value] = value.length > 0 ? value : null;
  }
  return patch;
}

/** Patch for assigning/clearing one role; pair roles assign/clear both halves. */
export function roleAssignmentPatch(
  role: ConnectionRoleKey,
  connectionId: string | null,
): Partial<Record<ConnectionRoleKey, string | null>> {
  const value = typeof connectionId === 'string' && connectionId.trim().length > 0
    ? connectionId.trim()
    : null;
  if (isPartyPairRole(role)) {
    const patch: Partial<Record<ConnectionRoleKey, string | null>> = {};
    for (const key of PARTY_ROLE_PAIR_KEYS) patch[key] = value;
    return patch;
  }
  return { [role]: value };
}

export const PROVIDER_PROTOCOL_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'OpenAI compatible', value: 'openai' },
  { label: 'OpenRouter', value: 'openrouter' },
  { label: 'NanoGPT', value: 'nanogpt' },
  { label: 'KoboldCpp', value: 'koboldcpp' },
];

export const ENDPOINT_MODE_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'API base URL', value: 'api' },
  { label: 'Fixed host and port', value: 'fixed' },
];

export const AUTH_MODE_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'Authorization: Bearer', value: 'bearer' },
  { label: 'x-api-key header', value: 'x-api-key' },
  { label: 'Custom header', value: 'header' },
];

export const CONNECTION_TYPE_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'Chat', value: 'chat' },
  { label: 'Image', value: 'image' },
];

// --- API display / URL validation --------------------------------------------

export const BASE_URL_ERROR = 'Base URL must be a valid http:// or https:// URL';

/** Human-readable API endpoint target (base URL or fixed host:port). */
export function apiEndpointSummary(
  api: Pick<APIDTO, 'endpoint_mode' | 'base_url' | 'fixed_host' | 'fixed_port'> | null | undefined,
): string {
  if (!api) return 'api';
  if (trimmed(api.endpoint_mode).toLowerCase() === 'fixed') {
    return `${trimmed(api.fixed_host) || 'host'}:${api.fixed_port ?? ''}`;
  }
  return trimmed(api.base_url) || 'api';
}

/** API display name: stored `name` when set, else the endpoint summary. */
export function apiDisplayName(
  api:
    | Pick<APIDTO, 'name' | 'endpoint_mode' | 'base_url' | 'fixed_host' | 'fixed_port'>
    | null
    | undefined,
): string {
  const name = trimmed(api?.name);
  return name.length > 0 ? name : apiEndpointSummary(api);
}

/** Validate an http(s) base URL with a non-empty host. */
export function isValidHttpUrl(text: string): boolean {
  const value = text.trim();
  if (value.length === 0) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

/** Hint when a host:port value is missing its http:// or https:// scheme. */
export function baseUrlSchemeHint(text: string): string | null {
  const value = text.trim();
  if (value.length === 0 || value.includes('://')) return null;
  if (
    /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}(?:\/.*)?$/.test(
      value,
    )
  ) {
    return `Include a scheme, e.g. http://${value}`;
  }
  return null;
}

// --- Numeric draft conversions ------------------------------------------------

/** Convert a numeric draft string to a number (blank/invalid -> null). */
export function draftNumberValue(text: string): number | null {
  const value = text.trim();
  if (value.length === 0) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Convert an InputNumber value back into draft text. */
export function draftNumberText(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  return Number.isFinite(value) ? String(value) : '';
}

// --- Secrets -----------------------------------------------------------------

export interface SecretDraft {
  name: string;
  account: string;
  /** Write-only; never prefilled from the server. */
  value: string;
}

export function createSecretDraft(secret?: SecretDTO | null): SecretDraft {
  return {
    name: secret?.name ?? '',
    account: secret?.account ?? '',
    value: '',
  };
}

export function validateSecretDraft(draft: SecretDraft, isCreate: boolean): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (draft.name.trim().length === 0) issues.push({ path: 'name', message: 'Name is required' });
  if (isCreate && draft.value.trim().length === 0) {
    issues.push({ path: 'value', message: 'Secret value is required on create' });
  } else if (!isCreate && draft.value.trim().length === 0) {
    issues.push({ path: 'value', message: 'Secret value is required to replace a secret' });
  }
  return issues;
}

export function buildSecretPut(draft: SecretDraft): PutSecretRequestStrict {
  const body: PutSecretRequestStrict = { value: draft.value };
  const account = draft.account.trim();
  if (account.length > 0) body.account = account;
  return body;
}

// --- API rows ----------------------------------------------------------------

export interface ApiDraft {
  name: string;
  protocol: string;
  base_url: string;
  endpoint_mode: string;
  fixed_host: string;
  fixed_port: string;
  auth_mode: string;
  auth_header: string;
  secret_name: string;
  max_concurrency: string;
  extra_headers_json: string;
}

export function createApiDraft(api?: APIDTO | null): ApiDraft {
  return {
    name: api?.name ?? '',
    protocol: api?.protocol ?? 'openai',
    base_url: api?.base_url ?? '',
    endpoint_mode: api?.endpoint_mode ?? 'api',
    fixed_host: api?.fixed_host ?? '',
    fixed_port:
      typeof api?.fixed_port === 'number' && api.fixed_port > 0 ? String(api.fixed_port) : '',
    auth_mode: api?.auth_mode ?? 'bearer',
    auth_header: api?.auth_header ?? '',
    secret_name: api?.secret_name ?? '',
    max_concurrency:
      typeof api?.max_concurrency === 'number' && api.max_concurrency > 0
        ? String(api.max_concurrency)
        : '',
    extra_headers_json: JSON.stringify(api?.extra_headers ?? {}, null, 2),
  };
}

/** Parse an extra-headers JSON text into string values (empty text = {}). */
export function parseExtraHeaders(
  text: string,
): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'Headers must be a JSON object of string values' };
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (key.trim().length === 0) return { ok: false, error: 'Header names must not be empty' };
    if (typeof value !== 'string') {
      return { ok: false, error: `Header "${key}" must have a string value` };
    }
    out[key] = value;
  }
  return { ok: true, value: out };
}

export function validateApiDraft(draft: ApiDraft): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (draft.name.trim().length === 0) issues.push({ path: 'name', message: 'Name is required' });
  if (draft.endpoint_mode !== 'api' && draft.endpoint_mode !== 'fixed') {
    issues.push({ path: 'endpoint_mode', message: 'Endpoint mode must be API base URL or fixed host and port' });
  }
  if (draft.endpoint_mode === 'api') {
    const baseUrl = draft.base_url.trim();
    if (baseUrl.length === 0) {
      issues.push({ path: 'base_url', message: 'Base URL is required for API endpoint mode' });
    } else if (!isValidHttpUrl(baseUrl)) {
      issues.push({ path: 'base_url', message: BASE_URL_ERROR });
    }
  }
  if (draft.endpoint_mode === 'fixed') {
    if (draft.fixed_host.trim().length === 0) {
      issues.push({ path: 'fixed_host', message: 'Host is required for fixed endpoint mode' });
    }
    if (draft.fixed_port.trim().length === 0) {
      issues.push({ path: 'fixed_port', message: 'Port is required for fixed endpoint mode' });
    } else {
      const port = parseOptionalNumber(draft.fixed_port, {
        integer: true,
        min: 1,
        max: 65535,
        label: 'Port',
      });
      if (!port.ok) issues.push({ path: 'fixed_port', message: port.error });
    }
  }
  if (draft.auth_mode === 'header' && draft.auth_header.trim().length === 0) {
    issues.push({ path: 'auth_header', message: 'Header name is required for custom header auth' });
  }
  const maxConc = parseOptionalNumber(draft.max_concurrency, {
    integer: true,
    min: 1,
    label: 'Max concurrency',
  });
  if (!maxConc.ok) issues.push({ path: 'max_concurrency', message: maxConc.error });
  else if (maxConc.value === null) {
    issues.push({ path: 'max_concurrency', message: 'Max concurrency is required' });
  }
  const headers = parseExtraHeaders(draft.extra_headers_json);
  if (!headers.ok) issues.push({ path: 'extra_headers_json', message: headers.error });
  return issues;
}

export function buildApiCreate(draft: ApiDraft): APIInputStrict {
  const headers = parseExtraHeaders(draft.extra_headers_json);
  const maxConc = parseOptionalNumber(draft.max_concurrency, { integer: true, min: 1 });
  const body: APIInputStrict = {
    name: draft.name.trim(),
    protocol: draft.protocol,
    base_url: draft.base_url.trim(),
    endpoint_mode: draft.endpoint_mode,
    auth_mode: draft.auth_mode,
    max_concurrency: maxConc.ok && maxConc.value !== null ? maxConc.value : 1,
  };
  const host = draft.fixed_host.trim();
  if (host.length > 0) body.fixed_host = host;
  if (draft.endpoint_mode === 'fixed' && draft.fixed_port.trim().length > 0) {
    const port = parseOptionalNumber(draft.fixed_port, { integer: true, min: 1, max: 65535 });
    if (port.ok && port.value !== null) body.fixed_port = port.value;
  }
  const authHeader = draft.auth_header.trim();
  if (authHeader.length > 0) body.auth_header = authHeader;
  if (draft.secret_name.length > 0) body.secret_name = draft.secret_name;
  body.extra_headers = headers.ok ? headers.value : {};
  return body;
}

export function buildApiPatch(draft: ApiDraft, baseline: APIDTO): APIPatchRequestStrict {
  const next = buildApiCreate(draft) as unknown as Record<string, unknown>;
  const base = buildApiCreate(createApiDraft(baseline)) as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(next), ...Object.keys(base)])) {
    if (deepEqual(next[key], base[key])) continue;
    const value = next[key];
    patch[key] = value === undefined ? null : value;
  }
  return patch as APIPatchRequestStrict;
}

// --- Connections -------------------------------------------------------------

export interface ConnectionDraft {
  name: string;
  api_id: string;
  type: string;
  model: string;
  tokenizer: string;
  /** Explicit positive context size text; blank/0 is rejected. */
  context_size: string;
  max_concurrency: string;
  options_json: string;
  provider_config_json: string;
  extra_headers_json: string;
  scroll_json: string;
  party_json: string;
}

export function createConnectionDraft(connection?: ConnectionDTO | null): ConnectionDraft {
  return {
    name: connection?.name ?? '',
    api_id: connection?.api_id ?? '',
    type: connection?.type ?? 'chat',
    model: connection?.model ?? '',
    tokenizer: connection?.tokenizer ?? '',
    context_size:
      typeof connection?.context_size === 'number' && connection.context_size > 0
        ? String(connection.context_size)
        : '',
    max_concurrency:
      typeof connection?.max_concurrency === 'number' && connection.max_concurrency > 0
        ? String(connection.max_concurrency)
        : '',
    options_json: JSON.stringify(connection?.options ?? {}, null, 2),
    provider_config_json: JSON.stringify(connection?.provider_config ?? {}, null, 2),
    extra_headers_json: JSON.stringify(connection?.extra_headers ?? {}, null, 2),
    scroll_json: JSON.stringify(connection?.scroll ?? {}, null, 2),
    party_json: JSON.stringify(connection?.party ?? {}, null, 2),
  };
}

const JSON_OBJECT_FIELDS: ReadonlyArray<[keyof ConnectionDraft, string]> = [
  ['options_json', 'Options'],
  ['provider_config_json', 'Provider config'],
  ['scroll_json', 'Scroll'],
  ['party_json', 'Party'],
];

function parseObjectField(
  text: string,
): { ok: true; value: JsonObject } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: 'Expected a JSON object ({ ... })' };
    }
    return { ok: true, value: parsed as JsonObject };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
}

export function validateConnectionDraft(draft: ConnectionDraft): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (draft.name.trim().length === 0) issues.push({ path: 'name', message: 'Name is required' });
  if (draft.api_id.trim().length === 0) {
    issues.push({ path: 'api_id', message: 'Choose an API endpoint' });
  }
  if (draft.model.trim().length === 0) {
    issues.push({ path: 'model', message: 'Model is required' });
  }
  const context = parseOptionalNumber(draft.context_size, {
    integer: true,
    min: 1,
    label: 'Context size',
  });
  if (!context.ok) issues.push({ path: 'context_size', message: context.error });
  else if (context.value === null) {
    issues.push({ path: 'context_size', message: 'Context size is required' });
  }
  const maxConc = parseOptionalNumber(draft.max_concurrency, {
    integer: true,
    min: 1,
    label: 'Max concurrency',
  });
  if (!maxConc.ok) issues.push({ path: 'max_concurrency', message: maxConc.error });
  else if (maxConc.value === null) {
    issues.push({ path: 'max_concurrency', message: 'Max concurrency is required' });
  }
  for (const [field, label] of JSON_OBJECT_FIELDS) {
    const outcome = parseObjectField(String(draft[field] ?? ''));
    if (!outcome.ok) issues.push({ path: field, message: `${label}: ${outcome.error}` });
  }
  const headers = parseExtraHeaders(draft.extra_headers_json);
  if (!headers.ok) issues.push({ path: 'extra_headers_json', message: `Extra headers: ${headers.error}` });
  return issues;
}

function jsonOrEmpty(text: string): JsonObject {
  const outcome = parseObjectField(text);
  return outcome.ok ? outcome.value : {};
}

function intOrNull(text: string, min: number): number | null {
  const parsed = parseOptionalNumber(text, { integer: true, min });
  return parsed.ok ? parsed.value : null;
}

export function buildConnectionCreate(draft: ConnectionDraft): ConnectionInputStrict {
  const headers = parseExtraHeaders(draft.extra_headers_json);
  const body: ConnectionInputStrict = {
    name: draft.name.trim(),
    api_id: draft.api_id.trim(),
    type: draft.type,
    model: draft.model.trim(),
    tokenizer: draft.tokenizer.trim(),
    context_size: intOrNull(draft.context_size, 1) ?? 0,
    max_concurrency: intOrNull(draft.max_concurrency, 1) ?? 1,
    options: jsonOrEmpty(draft.options_json),
    provider_config: jsonOrEmpty(draft.provider_config_json),
    extra_headers: headers.ok ? headers.value : {},
    scroll: jsonOrEmpty(draft.scroll_json),
    party: jsonOrEmpty(draft.party_json),
  };
  return body;
}

export function buildConnectionPatch(
  draft: ConnectionDraft,
  baseline: ConnectionDTO,
): ConnectionPatchRequestStrict {
  const next = buildConnectionCreate(draft) as unknown as Record<string, unknown>;
  const base = buildConnectionCreate(createConnectionDraft(baseline)) as unknown as Record<
    string,
    unknown
  >;
  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(next), ...Object.keys(base)])) {
    if (deepEqual(next[key], base[key])) continue;
    const value = next[key];
    patch[key] = value === undefined ? null : value;
  }
  return patch as ConnectionPatchRequestStrict;
}

export interface EffectiveConcurrency {
  value: number | null;
  source: 'api' | 'connection' | 'both' | 'none';
  label: string;
}

/** Effective concurrency = min(API.max_concurrency, connection.max_concurrency). */
export function effectiveConcurrency(
  api: { max_concurrency?: number | null } | null | undefined,
  connection: { max_concurrency?: number | null } | null | undefined,
): EffectiveConcurrency {
  const apiVal =
    typeof api?.max_concurrency === 'number' && api.max_concurrency > 0
      ? api.max_concurrency
      : null;
  const connVal =
    typeof connection?.max_concurrency === 'number' && connection.max_concurrency > 0
      ? connection.max_concurrency
      : null;
  if (apiVal !== null && connVal !== null) {
    return {
      value: Math.min(apiVal, connVal),
      source: 'both',
      label: `${Math.min(apiVal, connVal)} (min of API ${apiVal} and connection ${connVal})`,
    };
  }
  if (apiVal !== null) return { value: apiVal, source: 'api', label: `${apiVal} (from API)` };
  if (connVal !== null) {
    return { value: connVal, source: 'connection', label: `${connVal} (from connection)` };
  }
  return { value: null, source: 'none', label: 'Unlimited (no concurrency cap set)' };
}

/** Positive context window from a model lookup entry (informational only). */
export function modelContextWindow(model: LookupEntryDTO | LookupResponse | null | undefined): number | null {
  if (!model) return null;
  const entry: LookupEntryDTO | null =
    'entry' in model ? (model as LookupResponse).entry ?? null : (model as LookupEntryDTO);
  if (!entry) return null;
  const value = entry.context_window;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return null;
  return value;
}

export function describeConnectionTest(result: TestConnectionResponse | null | undefined): string {
  if (!result) return '';
  if (result.ok) {
    return `Connection succeeded in ${Math.round(result.latency_ms)} ms`;
  }
  return result.error || 'Connection test failed';
}

/** Compact JSON summary for detail expansions (empty object = defaults). */
export function summarizeJsonObject(value: unknown): string {
  if (value === null || value === undefined) return 'Defaults';
  if (typeof value !== 'object' || Array.isArray(value)) {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }
  const keys = Object.keys(value as Record<string, unknown>);
  if (keys.length === 0) return 'Defaults';
  try {
    return JSON.stringify(value);
  } catch {
    return '{...}';
  }
}

/** Labels of profile default roles assigned to one connection (party pair once). */
export function assignedRoleLabels(
  connectionId: string,
  roles: ConnectionRoles | null | undefined,
): string[] {
  const labels: string[] = [];
  const assigned = roles ?? null;
  const pairAssigned =
    assigned?.['party.role.response_connection_id'] === connectionId &&
    assigned?.['party.role.generation_connection_id'] === connectionId;
  for (const def of CONNECTION_ROLE_DEFS) {
    if (isPartyPairRole(def.value)) {
      if (pairAssigned && def.value === 'party.role.response_connection_id') {
        labels.push('Party text (pair)');
      }
      continue;
    }
    if (assigned?.[def.value] === connectionId) labels.push(def.label);
  }
  return labels;
}

/** Whether cache grouping has meaningful identities to display a List/Cache toggle. */
export function cacheGroupingAvailable(
  grouping: CacheGroupingResult,
  connectionCount: number,
): boolean {
  return grouping.grouped && grouping.count > 0 && connectionCount > 0;
}

// --- Connection roles --------------------------------------------------------

export type RoleFit = 'ok' | 'incompatible' | 'unknown';

/** Whether a connection's declared type fits a role. */
export function connectionRoleFit(
  connection: Pick<ConnectionDTO, 'type'>,
  role: ConnectionRoleKey,
): RoleFit {
  const type = typeof connection.type === 'string' ? connection.type.toLowerCase() : '';
  if (type.length === 0) return 'unknown';
  const isImageRole = role === 'image.connection_id';
  if (isImageRole) return type === 'image' ? 'ok' : 'incompatible';
  return type === 'image' ? 'incompatible' : 'ok';
}

// --- Cache identity grouping -------------------------------------------------

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Normalized API base (base URL or fixed host:port) for same-base grouping. */
export function connectionApiBase(api: Pick<APIDTO, 'endpoint_mode' | 'base_url' | 'fixed_host' | 'fixed_port'> | null | undefined): string {
  if (!api) return '';
  if ((api.endpoint_mode ?? '').trim().toLowerCase() === 'fixed') {
    return `fixed:${trimmed(api.fixed_host)}:${api.fixed_port ?? 0}`;
  }
  return trimmed(api.base_url).replace(/\/+$/, '');
}

/**
 * Cache base signature (base + secret account + model) without the
 * cache-affecting option variant. Two connections with equal signatures but
 * different cache identities are separate caches differing only by variant.
 */
export function connectionCacheBase(
  connection: Pick<ConnectionDTO, 'api_id' | 'model'>,
  api: Pick<APIDTO, 'endpoint_mode' | 'base_url' | 'fixed_host' | 'fixed_port' | 'secret_name'> | null | undefined,
  secret: Pick<SecretDTO, 'account'> | null | undefined,
): string {
  const account = api && trimmed(api.secret_name).length > 0 ? trimmed(secret?.account) : '';
  return [connectionApiBase(api), account, trimmed(connection.model)].join('\n');
}

export interface CacheGroup {
  identity: string;
  connections: ConnectionDTO[];
  baseLabel: string;
  /** True when multiple connections share this exact cache identity. */
  sameCache: boolean;
  /** True when another group shares the same base/account/model but a different identity. */
  separateCache: boolean;
  label: string;
}

export interface CacheGroupingResult {
  groups: CacheGroup[];
  /** Distinct cache identity count (0 when ungrouped/error). */
  count: number;
  grouped: boolean;
  error: string | null;
}

/**
 * Group connections by server-exposed cache identity. When the identity list
 * is stale/failed or any connection has no identity, return one ungrouped list
 * with an inline error rather than fabricating groups.
 */
export function groupConnectionsByCache(
  connections: readonly ConnectionDTO[],
  apis: readonly APIDTO[],
  secrets: readonly SecretDTO[],
  opts: { error?: string | null } = {},
): CacheGroupingResult {
  const fallback = (error: string): CacheGroupingResult => ({
    groups: [
      {
        identity: '',
        connections: [...connections],
        baseLabel: 'All connections',
        sameCache: false,
        separateCache: false,
        label: 'All connections (ungrouped)',
      },
    ],
    count: 0,
    grouped: false,
    error,
  });
  if (opts.error) return fallback(opts.error);
  if (connections.length === 0) {
    return { groups: [], count: 0, grouped: true, error: null };
  }
  const missing = connections.filter((connection) => trimmed(connection.cache_identity).length === 0);
  if (missing.length > 0) {
    return fallback(
      `Cache grouping unavailable: ${missing.length} connection${missing.length === 1 ? '' : 's'} missing cache identity. Refresh connections to retry.`,
    );
  }
  const apiById = new Map(apis.map((api) => [api.id, api]));
  const secretByName = new Map(secrets.map((secret) => [secret.name, secret]));
  const byIdentity = new Map<string, ConnectionDTO[]>();
  const order: string[] = [];
  for (const connection of connections) {
    const identity = trimmed(connection.cache_identity);
    const list = byIdentity.get(identity);
    if (list) list.push(connection);
    else {
      byIdentity.set(identity, [connection]);
      order.push(identity);
    }
  }
  const baseOf = (connection: ConnectionDTO): string => {
    const api = apiById.get(connection.api_id);
    const secret = api ? secretByName.get(api.secret_name) : undefined;
    return connectionCacheBase(connection, api, secret);
  };
  const identitiesByBase = new Map<string, Set<string>>();
  for (const identity of order) {
    const first = byIdentity.get(identity)?.[0];
    if (!first) continue;
    const base = baseOf(first);
    const set = identitiesByBase.get(base) ?? new Set<string>();
    set.add(identity);
    identitiesByBase.set(base, set);
  }
  const groups: CacheGroup[] = order.map((identity, index) => {
    const rows = byIdentity.get(identity) ?? [];
    const first = rows[0] as ConnectionDTO;
    const base = baseOf(first);
    const sameCache = rows.length > 1;
    const separateCache = (identitiesByBase.get(base)?.size ?? 0) > 1;
    const label = sameCache && separateCache
      ? 'Same cache (shared); separate cache from same-base variants'
      : separateCache
        ? 'Separate cache (same base, different variant)'
        : sameCache
          ? 'Same cache (shared)'
          : 'Cache (single connection)';
    const api = apiById.get(first.api_id);
    const baseLabel = [
      `Cache ${index + 1}`,
      connectionApiBase(api) || 'unknown base',
      trimmed(first.model) || 'no model',
    ].join(' - ');
    return { identity, connections: rows, baseLabel, sameCache, separateCache, label };
  });
  return { groups, count: groups.length, grouped: true, error: null };
}

// --- Quick switch / deep links ----------------------------------------------

export type QuickSwitchValidity = 'ok' | 'missing' | 'invalid' | 'unknown';

export interface ChatConnectionResolution {
  overrideId: string | null;
  effectiveId: string | null;
  connection: ConnectionDTO | null;
  validity: QuickSwitchValidity;
  locked: boolean;
  lockReason: string | null;
  warning: string | null;
}

export const CONNECTION_LOCKED_REASON =
  'Connection is locked while a text generation is active. Stop or wait for it to finish.';

/**
 * Resolve the chat quick-switch state: chat connection_id override else the
 * profile chat.connection_id default. No silent substitute when neither exists;
 * a missing/invalid connection blocks sending and surfaces inline guidance.
 */
export function resolveChatConnection(input: {
  overrideId?: string | null;
  profileDefaultId?: string | null;
  connections: readonly ConnectionDTO[];
  settingsLoaded: boolean;
  textJobActive: boolean;
}): ChatConnectionResolution {
  const overrideId = trimmed(input.overrideId) || null;
  const profileDefaultId = trimmed(input.profileDefaultId) || null;
  const effectiveId = overrideId ?? profileDefaultId;
  const locked = input.textJobActive;
  const lockReason = locked ? CONNECTION_LOCKED_REASON : null;
  if (!input.settingsLoaded) {
    return {
      overrideId,
      effectiveId,
      connection: null,
      validity: 'unknown',
      locked,
      lockReason,
      warning: null,
    };
  }
  if (!effectiveId) {
    return {
      overrideId,
      effectiveId: null,
      connection: null,
      validity: 'missing',
      locked,
      lockReason,
      warning:
        'No normal chat connection is configured. Choose a connection or set the Normal chat role.',
    };
  }
  const connection = input.connections.find((row) => row.id === effectiveId) ?? null;
  if (!connection) {
    return {
      overrideId,
      effectiveId,
      connection: null,
      validity: 'invalid',
      locked,
      lockReason,
      warning: 'The selected chat connection no longer exists. Choose another connection.',
    };
  }
  if (trimmed(connection.type).toLowerCase() !== 'chat') {
    return {
      overrideId,
      effectiveId,
      connection: null,
      validity: 'invalid',
      locked,
      lockReason,
      warning: 'The selected connection is not a chat connection. Choose a chat connection.',
    };
  }
  return {
    overrideId,
    effectiveId,
    connection,
    validity: 'ok',
    locked,
    lockReason,
    warning: null,
  };
}

export function chatConnectionLabel(
  connection: Pick<ConnectionDTO, 'id' | 'name' | 'model' | 'context_size'>,
): string {
  const model = trimmed(connection.model) || 'no model';
  const context = typeof connection.context_size === 'number' && connection.context_size > 0
    ? ` (ctx ${connection.context_size})`
    : '';
  return `${trimmed(connection.name) || connection.id} - ${model}${context}`;
}

export function quickSwitchOptions(
  connections: readonly ConnectionDTO[],
  profileDefault: ConnectionDTO | null | undefined,
): Array<{ label: string; value: string }> {
  const inherit = profileDefault
    ? `Inherit profile Normal chat default: ${chatConnectionLabel(profileDefault)}`
    : 'Inherit profile Normal chat default (not configured)';
  return [
    { label: inherit, value: '' },
    ...connections
      .filter((connection) => trimmed(connection.type).toLowerCase() === 'chat')
      .map((connection) => ({ label: chatConnectionLabel(connection), value: connection.id })),
  ];
}

/** Full connection editor deep link; missing connections link to Roles instead. */
export function connectionDeepLink(connectionId: string | null | undefined): string {
  const id = trimmed(connectionId);
  return id.length > 0
    ? `/connections?connection=${encodeURIComponent(id)}`
    : '/settings/roles';
}

/** Read the selected connection id from the route query (`?connection=<id>`). */
export function connectionIdFromQuery(query: Record<string, unknown> | null | undefined): string | null {
  if (!query) return null;
  const raw = query.connection;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export interface RoleConnectionOption {
  label: string;
  value: string;
  fit: RoleFit;
}

/** Connection choices for one role; explicitly incompatible connections are excluded. */
export function roleConnectionOptions(
  connections: readonly Pick<ConnectionDTO, 'id' | 'name' | 'type'>[],
  role: ConnectionRoleKey,
  assignedId?: string | null,
): RoleConnectionOption[] {
  const options: RoleConnectionOption[] = [];
  for (const connection of connections) {
    const fit = connectionRoleFit(connection, role);
    if (fit === 'incompatible' && connection.id !== assignedId) continue;
    const suffix = fit === 'unknown' ? ' (type unknown)' : '';
    options.push({ label: `${connection.name}${suffix}`, value: connection.id, fit });
  }
  return options;
}
