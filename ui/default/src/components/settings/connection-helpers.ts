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
import type { ConnectionRoleKey } from '@/stores';
import { deepEqual, parseOptionalNumber } from './settings-helpers';

// Pure draft/validation/patch helpers for the Connections composite navigator
// (secrets, API endpoints, connection profiles) and connection roles over the
// real wire DTOs.

export interface FieldIssue {
  path: string;
  message: string;
}

export interface RoleDefinition {
  value: ConnectionRoleKey;
  label: string;
  description: string;
  needsImage: boolean;
}

export const CONNECTION_ROLE_DEFS: readonly RoleDefinition[] = [
  {
    value: 'party.role.response_connection_id',
    label: 'Party reply',
    description: 'Party member replies (and fallback for chat replies)',
    needsImage: false,
  },
  {
    value: 'party.role.generation_connection_id',
    label: 'Party generation',
    description: 'Grouped party and universe reaction generation calls',
    needsImage: false,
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

export const PROVIDER_PROTOCOL_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'OpenAI compatible', value: 'openai' },
  { label: 'OpenRouter', value: 'openrouter' },
  { label: 'NanoGPT', value: 'nanogpt' },
  { label: 'KoboldCpp', value: 'koboldcpp' },
];

export const ENDPOINT_MODE_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'API base URL', value: 'api' },
  { label: 'Fixed host and port', value: 'fixed' },
  { label: 'Requesting client IP and port', value: 'client' },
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
  if (draft.endpoint_mode === 'api' && draft.base_url.trim().length === 0) {
    issues.push({ path: 'base_url', message: 'Base URL is required for API endpoint mode' });
  }
  if (draft.endpoint_mode === 'fixed' && draft.fixed_host.trim().length === 0) {
    issues.push({ path: 'fixed_host', message: 'Host is required for fixed endpoint mode' });
  }
  if (draft.endpoint_mode === 'fixed' && draft.fixed_port.trim().length > 0) {
    const port = parseOptionalNumber(draft.fixed_port, {
      integer: true,
      min: 1,
      max: 65535,
      label: 'Port',
    });
    if (!port.ok) issues.push({ path: 'fixed_port', message: port.error });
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
  cache_hints_json: string;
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
    cache_hints_json: JSON.stringify(connection?.cache_hints ?? {}, null, 2),
  };
}

const JSON_OBJECT_FIELDS: ReadonlyArray<[keyof ConnectionDraft, string]> = [
  ['options_json', 'Options'],
  ['provider_config_json', 'Provider config'],
  ['scroll_json', 'Scroll'],
  ['party_json', 'Party'],
  ['cache_hints_json', 'Cache hints'],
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
    cache_hints: jsonOrEmpty(draft.cache_hints_json),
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
