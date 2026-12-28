import type {
  APIDTO,
  APIInputStrict,
  APIPatchRequestStrict,
  ConnectionDTO,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  PutSecretRequestStrict,
  SecretDTO,
  TestConnectionResponse,
} from '../contracts/wire.generated';
import type { FieldIssue } from './types';
import { cloneValue, isRecord } from './helpers';
import { DEFAULT_CONTEXT_SIZE } from '@/shared/number-picks';

// Pure connection/API/secret draft rules, validation, builders, display
// helpers, cache grouping, and filtering. No Vue/sync/Dexie/DOM imports.

export const CONNECTION_ENTITY_KINDS = ['secret', 'api', 'connection'] as const;
export type ConnectionEntityKind = (typeof CONNECTION_ENTITY_KINDS)[number];

export const CONNECTION_NEW_ENTITY_IDS: Record<ConnectionEntityKind, string> = {
  secret: 'secret:__new__',
  api: 'api:__new__',
  connection: 'connection:__new__',
};

/** Synthetic detail-pane id for a create draft of one connections entity kind. */
export function connectionNewEntityId(kind: ConnectionEntityKind): string {
  return CONNECTION_NEW_ENTITY_IDS[kind];
}

export const API_PROTOCOLS = [
  'openai', 'openrouter', 'nanogpt', 'anthropic', 'chatgpt', 'koboldcpp', 'a1111', 'comfyui', 'swarmui',
] as const;
export type ApiProtocol = (typeof API_PROTOCOLS)[number];

/** Programs that make pictures and have no chat. */
export function onlyPictures(protocol: string | undefined): boolean {
  return protocol === 'a1111' || protocol === 'comfyui' || protocol === 'swarmui';
}

/** Services that make no pictures, speech or embeddings here. */
export function onlyChats(protocol: string | undefined): boolean {
  return protocol === 'chatgpt' || protocol === 'anthropic';
}

/** A ChatGPT plan answers chats and takes no reply limit or sampling. */
export function onPlan(protocol: string | undefined): boolean {
  return protocol === 'chatgpt';
}

export const ENDPOINT_MODES = ['api', 'fixed'] as const;
export type EndpointMode = (typeof ENDPOINT_MODES)[number];

export const AUTH_MODES = ['bearer', 'x-api-key', 'header'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

export const CONNECTION_TYPES = ['chat', 'image', 'tts', 'embedding'] as const;
export type ConnectionType = (typeof CONNECTION_TYPES)[number];

/** A connection type as the user reads it. */
export function connectionTypeWord(type: string): string {
  return type === 'tts' ? 'speech' : type;
}

export const CONNECTION_SCROLL_CACHE_BILLING_MODES = ['payg', 'subscription'] as const;
export type ConnectionScrollCacheBillingMode =
  (typeof CONNECTION_SCROLL_CACHE_BILLING_MODES)[number];

export const CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES = ['auto', 'off'] as const;
export type ConnectionScrollCacheKeepaliveMode =
  (typeof CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES)[number];

export type ScrollCacheModeKey = 'billing_mode' | 'keepalive';

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cloneStringMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(value)) return out;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') out[key] = entry;
  }
  return out;
}

function cloneRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? cloneValue(value) : {};
}

// Typed prompt-cache modes live inside the raw scroll override at
// `scroll.cache.billing_mode` / `scroll.cache.keepalive` (server defaults
// payg/auto when absent). The raw record is what is saved, so keys without a
// field of their own (`cache.override`) survive a save; an empty string is the
// unset sentinel and serializes by omitting the key.
export function connectionScrollCacheValue(scroll: unknown, key: ScrollCacheModeKey): string {
  if (!isRecord(scroll) || !isRecord(scroll.cache)) return '';
  const value = scroll.cache[key];
  return typeof value === 'string' ? value : '';
}

export function setConnectionScrollCacheValue(
  scroll: unknown,
  key: ScrollCacheModeKey,
  value: string | null | undefined,
): Record<string, unknown> {
  const next = isRecord(scroll) ? cloneValue(scroll) : {};
  const cache: Record<string, unknown> = isRecord(next.cache) ? next.cache : {};
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length > 0) {
    cache[key] = trimmed;
  } else {
    delete cache[key];
  }
  if (Object.keys(cache).length > 0) {
    next.cache = cache;
  } else {
    delete next.cache;
  }
  return next;
}

function normalizeConnectionScroll(scroll: unknown): Record<string, unknown> {
  const next = cloneRecord(scroll);
  if (!isRecord(next.cache)) return next;
  for (const key of ['billing_mode', 'keepalive'] as const) {
    if (next.cache[key] === '') delete next.cache[key];
  }
  if (Object.keys(next.cache).length === 0) delete next.cache;
  return next;
}

// --- Draft values + converters ----------------------------------------------

export interface SecretDraftValue {
  name: string;
  account: string;
  value: string;
}

export interface ApiDraftValue {
  name: string;
  protocol: string;
  base_url: string;
  endpoint_mode: string;
  fixed_host: string;
  fixed_port: number | null;
  auth_mode: string;
  auth_header: string;
  secret_name: string;
  extra_headers: Record<string, string>;
  max_concurrency: number | null;
}

export interface ConnectionDraftValue {
  name: string;
  api_id: string;
  type: string;
  model: string;
  tokenizer: string;
  context_size: number | null;
  /**
   * What the provider's model list says this model takes, 0 when it says
   * nothing. Left out while the server's own copy is right.
   */
  listed_context?: number;
  max_concurrency: number | null;
  options: Record<string, unknown>;
  provider_config: Record<string, unknown>;
  scroll: Record<string, unknown>;
  party: Record<string, unknown>;
  extra_headers: Record<string, string>;
}

export type ConnectionDraftUnion = SecretDraftValue | ApiDraftValue | ConnectionDraftValue;

export function emptySecretDraft(): SecretDraftValue {
  return { name: '', account: '', value: '' };
}

export function secretDraftFromEntity(secret: SecretDTO): SecretDraftValue {
  return {
    name: typeof secret?.name === 'string' ? secret.name : '',
    account: typeof secret?.account === 'string' ? secret.account : '',
    value: '',
  };
}

export function secretDraftToPatch(draft: SecretDraftValue): PutSecretRequestStrict {
  const body: PutSecretRequestStrict = {
    value: draft.value,
  };
  const account = trimmed(draft.account);
  if (account.length > 0) body.account = account;
  return body;
}

export function emptyApiDraft(): ApiDraftValue {
  return {
    name: '',
    protocol: 'openai',
    base_url: '',
    endpoint_mode: 'api',
    fixed_host: '',
    fixed_port: null,
    auth_mode: 'bearer',
    auth_header: '',
    secret_name: '',
    extra_headers: {},
    max_concurrency: null,
  };
}

export function apiDraftFromEntity(api: APIDTO): ApiDraftValue {
  const fixedPort =
    typeof api?.fixed_port === 'number' && Number.isFinite(api.fixed_port) && api.fixed_port > 0
      ? Math.trunc(api.fixed_port)
      : null;
  const maxConcurrency =
    typeof api?.max_concurrency === 'number' && Number.isFinite(api.max_concurrency) && api.max_concurrency !== 0
      ? Math.trunc(api.max_concurrency)
      : null;
  return {
    name: typeof api?.name === 'string' ? api.name : '',
    protocol: typeof api?.protocol === 'string' ? api.protocol : '',
    base_url: typeof api?.base_url === 'string' ? api.base_url : '',
    endpoint_mode: typeof api?.endpoint_mode === 'string' ? api.endpoint_mode : '',
    fixed_host: typeof api?.fixed_host === 'string' ? api.fixed_host : '',
    fixed_port: fixedPort,
    auth_mode: typeof api?.auth_mode === 'string' ? api.auth_mode : '',
    auth_header: typeof api?.auth_header === 'string' ? api.auth_header : '',
    secret_name: typeof api?.secret_name === 'string' ? api.secret_name : '',
    extra_headers: cloneStringMap(api?.extra_headers),
    max_concurrency: maxConcurrency,
  };
}

/** Full API create payload (same field set as update, without CAS revision). */
export function apiDraftToInput(draft: ApiDraftValue): APIInputStrict {
  const body: APIInputStrict = {
    name: draft.name.trim(),
    protocol: draft.protocol,
    base_url: draft.base_url.trim(),
    endpoint_mode: draft.endpoint_mode,
    fixed_host: draft.fixed_host.trim(),
    auth_mode: draft.auth_mode,
    auth_header: draft.auth_header.trim(),
    secret_name: draft.secret_name.trim(),
    extra_headers: cloneStringMap(draft.extra_headers),
    max_concurrency: draft.max_concurrency ?? 0,
  };
  if (typeof draft.fixed_port === 'number' && Number.isFinite(draft.fixed_port)) {
    body.fixed_port = draft.fixed_port;
  }
  return body;
}

/** Full API update payload; empty optional strings are sent so clears work. */
export function apiDraftToPatch(
  draft: ApiDraftValue,
  expectedRevision: number,
): APIPatchRequestStrict {
  const body: APIPatchRequestStrict = {
    expected_revision: expectedRevision,
    name: draft.name.trim(),
    protocol: draft.protocol,
    base_url: draft.base_url.trim(),
    endpoint_mode: draft.endpoint_mode,
    fixed_host: draft.fixed_host.trim(),
    auth_mode: draft.auth_mode,
    auth_header: draft.auth_header.trim(),
    secret_name: draft.secret_name.trim(),
    extra_headers: cloneStringMap(draft.extra_headers),
    max_concurrency: draft.max_concurrency ?? 0,
  };
  if (typeof draft.fixed_port === 'number' && Number.isFinite(draft.fixed_port)) {
    body.fixed_port = draft.fixed_port;
  }
  return body;
}

/** Context size of a new connection while the maximum of its model is not known. */
export { DEFAULT_CONTEXT_SIZE };

export function emptyConnectionDraft(): ConnectionDraftValue {
  return {
    name: '',
    api_id: '',
    type: 'chat',
    model: '',
    tokenizer: '',
    context_size: DEFAULT_CONTEXT_SIZE,
    max_concurrency: null,
    options: {},
    provider_config: {},
    scroll: {},
    party: {},
    extra_headers: {},
  };
}

export function connectionDraftFromEntity(connection: ConnectionDTO): ConnectionDraftValue {
  const contextSize =
    typeof connection?.context_size === 'number' && Number.isFinite(connection.context_size)
      ? Math.trunc(connection.context_size)
      : null;
  const maxConcurrency =
    typeof connection?.max_concurrency === 'number' && Number.isFinite(connection.max_concurrency) && connection.max_concurrency !== 0
      ? Math.trunc(connection.max_concurrency)
      : null;
  return {
    name: typeof connection?.name === 'string' ? connection.name : '',
    api_id: typeof connection?.api_id === 'string' ? connection.api_id : '',
    type: typeof connection?.type === 'string' ? connection.type : 'chat',
    model: typeof connection?.model === 'string' ? connection.model : '',
    tokenizer: typeof connection?.tokenizer === 'string' ? connection.tokenizer : '',
    context_size: contextSize,
    max_concurrency: maxConcurrency,
    options: cloneRecord(connection?.options),
    provider_config: cloneRecord(connection?.provider_config),
    scroll: cloneRecord(connection?.scroll),
    party: cloneRecord(connection?.party),
    extra_headers: cloneStringMap(connection?.extra_headers),
  };
}

/** Full connection create payload (typed tags preserved, raw blocks cloned). */
export function connectionDraftToInput(draft: ConnectionDraftValue): ConnectionInputStrict {
  return {
    name: draft.name.trim(),
    api_id: draft.api_id.trim(),
    type: draft.type,
    model: draft.model.trim(),
    tokenizer: draft.tokenizer.trim(),
    context_size: draft.context_size ?? 0,
    ...(draft.listed_context === undefined ? {} : { listed_context: draft.listed_context }),
    max_concurrency: draft.max_concurrency ?? 0,
    options: cloneRecord(draft.options),
    provider_config: cloneRecord(draft.provider_config),
    scroll: normalizeConnectionScroll(draft.scroll),
    party: cloneRecord(draft.party),
    extra_headers: cloneStringMap(draft.extra_headers),
  };
}

/**
 * Full connection update payload. Raw blocks are always present so a type
 * change supplies `options` and clearing an object with `{}` works in one CAS.
 */
export function connectionDraftToPatch(
  draft: ConnectionDraftValue,
  expectedRevision: number,
): ConnectionPatchRequestStrict {
  return {
    expected_revision: expectedRevision,
    name: draft.name.trim(),
    api_id: draft.api_id.trim(),
    type: draft.type,
    model: draft.model.trim(),
    tokenizer: draft.tokenizer.trim(),
    context_size: draft.context_size ?? 0,
    ...(draft.listed_context === undefined ? {} : { listed_context: draft.listed_context }),
    max_concurrency: draft.max_concurrency ?? 0,
    options: cloneRecord(draft.options),
    provider_config: cloneRecord(draft.provider_config),
    scroll: normalizeConnectionScroll(draft.scroll),
    party: cloneRecord(draft.party),
    extra_headers: cloneStringMap(draft.extra_headers),
  };
}

export function draftValueFromServer(
  kind: 'secret',
  entity: SecretDTO | null | undefined,
): SecretDraftValue | null;
export function draftValueFromServer(
  kind: 'api',
  entity: APIDTO | null | undefined,
): ApiDraftValue | null;
export function draftValueFromServer(
  kind: 'connection',
  entity: ConnectionDTO | null | undefined,
): ConnectionDraftValue | null;
export function draftValueFromServer(
  kind: ConnectionEntityKind,
  entity: unknown,
): ConnectionDraftUnion | null {
  if (entity === null || entity === undefined) return null;
  switch (kind) {
    case 'secret':
      return secretDraftFromEntity(entity as SecretDTO);
    case 'api':
      return apiDraftFromEntity(entity as APIDTO);
    case 'connection':
      return connectionDraftFromEntity(entity as ConnectionDTO);
  }
}

// --- Request builders --------------------------------------------------------

export function buildSecretPutBody(draft: SecretDraftValue): PutSecretRequestStrict {
  return secretDraftToPatch(draft);
}

export function buildApiCreateBody(draft: ApiDraftValue): APIInputStrict {
  return apiDraftToInput(draft);
}

export function buildApiUpdateBody(
  draft: ApiDraftValue,
  expectedRevision: number,
): APIPatchRequestStrict {
  return apiDraftToPatch(draft, expectedRevision);
}

export function buildConnectionCreateBody(draft: ConnectionDraftValue): ConnectionInputStrict {
  return connectionDraftToInput(draft);
}

export function buildConnectionUpdateBody(
  draft: ConnectionDraftValue,
  expectedRevision: number,
): ConnectionPatchRequestStrict {
  return connectionDraftToPatch(draft, expectedRevision);
}

// --- Validation --------------------------------------------------------------

export interface SecretDraftValidationOptions {
  creating: boolean;
  existingNames?: readonly string[] | null;
  /** The user chose to replace a stored value (editor state). */
  replacing?: boolean;
}

/**
 * Secret validation: create requires a fresh name and a value; an existing
 * secret needs a value only once the user is replacing it (write-only).
 */
export function validateSecretDraft(
  draft: SecretDraftValue,
  options: SecretDraftValidationOptions,
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const name = trimmed(draft.name);
  if (options.creating) {
    if (name.length === 0) {
      issues.push({ path: 'name', message: 'Name is required.' });
    } else if (options.existingNames?.some((entry) => trimmed(entry) === name)) {
      issues.push({ path: 'name', message: `Secret "${name}" already exists.` });
    }
  }
  if ((options.creating || options.replacing) && trimmed(draft.value).length === 0) {
    issues.push({
      path: 'value',
      message: options.creating
        ? 'Secret value is required.'
        : 'Secret value is required to replace the secret.',
    });
  }
  return issues;
}

export interface ApiDraftValidationOptions {
  secretNames?: readonly string[] | ReadonlySet<string> | null;
}

function hasListedName(
  names: readonly string[] | ReadonlySet<string> | null | undefined,
  name: string,
): boolean {
  if (!names) return false;
  if (typeof (names as ReadonlySet<string>).has === 'function') {
    return (names as ReadonlySet<string>).has(name);
  }
  return (names as readonly string[]).some((entry) => entry === name);
}

function isHttpUrl(text: string): boolean {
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

function validateExtraHeadersMap(value: unknown): string | null {
  if (!isRecord(value)) return 'Extra headers must be an object of string values.';
  for (const [key, entry] of Object.entries(value)) {
    if (key.trim().length === 0) return 'Header names must not be empty.';
    if (typeof entry !== 'string') return `Header "${key}" must have a string value.`;
  }
  return null;
}

export function validateApiDraft(
  draft: ApiDraftValue,
  options: ApiDraftValidationOptions = {},
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (trimmed(draft.name).length === 0) {
    issues.push({ path: 'name', message: 'Name is required.' });
  }
  if (!(API_PROTOCOLS as readonly string[]).includes(draft.protocol)) {
    issues.push({
      path: 'protocol',
      message: `Protocol must be one of: ${API_PROTOCOLS.join(', ')}.`,
    });
  }
  const endpointMode = trimmed(draft.endpoint_mode).toLowerCase();
  if (!(ENDPOINT_MODES as readonly string[]).includes(endpointMode)) {
    issues.push({ path: 'endpoint_mode', message: 'Address type must be api or fixed.' });
  } else if (endpointMode === 'api') {
    const baseUrl = trimmed(draft.base_url);
    if (baseUrl.length === 0) {
      issues.push({ path: 'base_url', message: 'Address is required.' });
    } else if (/^https?:\/\/my-computer:(\/|$)/i.test(baseUrl)) {
      issues.push({ path: 'base_url', message: 'Port is required.' });
    } else if (!isHttpUrl(baseUrl)) {
      issues.push({
        path: 'base_url',
        message: 'Address must be a valid http:// or https:// URL.',
      });
    }
  } else {
    if (trimmed(draft.fixed_host).length === 0) {
      issues.push({ path: 'fixed_host', message: 'Host is required.' });
    }
    if (draft.fixed_port === null || draft.fixed_port === undefined) {
      issues.push({ path: 'fixed_port', message: 'Port is required.' });
    } else if (
      typeof draft.fixed_port !== 'number' ||
      !Number.isInteger(draft.fixed_port) ||
      draft.fixed_port < 1 ||
      draft.fixed_port > 65535
    ) {
      issues.push({
        path: 'fixed_port',
        message: 'Port must be an integer from 1 to 65535.',
      });
    }
  }
  const authMode = trimmed(draft.auth_mode).toLowerCase();
  if (!(AUTH_MODES as readonly string[]).includes(authMode)) {
    issues.push({
      path: 'auth_mode',
      message: `Sign-in method must be one of: ${AUTH_MODES.join(', ')}.`,
    });
  } else if (authMode === 'header' && trimmed(draft.auth_header).length === 0) {
    issues.push({
      path: 'auth_header',
      message: 'Header name is required for this sign-in method.',
    });
  }
  const secretName = trimmed(draft.secret_name);
  if (secretName.length > 0 && options.secretNames && !hasListedName(options.secretNames, secretName)) {
    issues.push({
      path: 'secret_name',
      message: onPlan(draft.protocol) ? 'This sign-in was removed. Sign in again.' : `Secret "${secretName}" was not found.`,
    });
  }
  if (
    draft.max_concurrency !== null &&
    draft.max_concurrency !== undefined &&
    (!Number.isInteger(draft.max_concurrency) || draft.max_concurrency < 0)
  ) {
    issues.push({
      path: 'max_concurrency',
      message: 'Requests at once must be a whole number, or empty for no limit.',
    });
  }
  const headersError = validateExtraHeadersMap(draft.extra_headers);
  if (headersError) issues.push({ path: 'extra_headers', message: headersError });
  return issues;
}

export interface ConnectionDraftValidationOptions {
  apis?: readonly APIDTO[] | readonly { id: string }[] | null;
}

const TOKENIZER_RE = /^[A-Za-z0-9_.-]*$/;

export function validateConnectionDraft(
  draft: ConnectionDraftValue,
  options: ConnectionDraftValidationOptions = {},
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (trimmed(draft.name).length === 0) {
    issues.push({ path: 'name', message: 'Name is required.' });
  }
  const apiId = trimmed(draft.api_id);
  if (apiId.length === 0) {
    issues.push({ path: 'api_id', message: 'Choose an API endpoint.' });
  } else if (options.apis && !options.apis.some((api) => api.id === apiId)) {
    issues.push({ path: 'api_id', message: `API endpoint "${apiId}" was not found.` });
  }
  const type = trimmed(draft.type).toLowerCase();
  if (!(CONNECTION_TYPES as readonly string[]).includes(type)) {
    issues.push({ path: 'type', message: 'Type must be chat, image or speech.' });
  }
  if (trimmed(draft.model).length === 0) {
    issues.push({ path: 'model', message: 'Model is required.' });
  }
  const tokenizer = trimmed(draft.tokenizer);
  if (tokenizer.length > 64) {
    issues.push({ path: 'tokenizer', message: 'Tokenizer name is too long.' });
  } else if (!TOKENIZER_RE.test(tokenizer)) {
    issues.push({
      path: 'tokenizer',
      message: 'Tokenizer name may only contain letters, digits, _, -, and ..',
    });
  }
  if (draft.context_size === null || draft.context_size === undefined) {
    issues.push({ path: 'context_size', message: 'Context size is required.' });
  } else if (
    typeof draft.context_size !== 'number' ||
    !Number.isInteger(draft.context_size) ||
    draft.context_size <= 0
  ) {
    issues.push({ path: 'context_size', message: 'Context size must be an integer greater than 0.' });
  }
  if (
    draft.max_concurrency !== null &&
    draft.max_concurrency !== undefined &&
    (!Number.isInteger(draft.max_concurrency) || draft.max_concurrency < 0)
  ) {
    issues.push({
      path: 'max_concurrency',
      message: 'Max concurrency must be a whole number, or empty for no limit.',
    });
  }
  const objectFields: Array<[keyof ConnectionDraftValue, string]> = [
    ['options', 'Options'],
    ['provider_config', 'Provider config'],
    ['scroll', 'Scroll'],
    ['party', 'Party'],
  ];
  for (const [field, label] of objectFields) {
    if (!isRecord(draft[field])) {
      issues.push({ path: String(field), message: `${label} must be a JSON object.` });
    }
  }
  if (isRecord(draft.scroll) && 'cache' in draft.scroll && draft.scroll.cache !== undefined) {
    const cache = draft.scroll.cache;
    if (!isRecord(cache)) {
      issues.push({ path: 'scroll', message: 'Scroll cache must be a JSON object.' });
    } else {
      const billingMode = cache.billing_mode;
      if (
        billingMode !== undefined &&
        billingMode !== '' &&
        !(
          typeof billingMode === 'string' &&
          (CONNECTION_SCROLL_CACHE_BILLING_MODES as readonly string[]).includes(billingMode)
        )
      ) {
        issues.push({
          path: 'scroll.cache.billing_mode',
          message: `Billing mode must be one of: ${CONNECTION_SCROLL_CACHE_BILLING_MODES.join(', ')}.`,
        });
      }
      const keepalive = cache.keepalive;
      if (
        keepalive !== undefined &&
        keepalive !== '' &&
        !(
          typeof keepalive === 'string' &&
          (CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES as readonly string[]).includes(keepalive)
        )
      ) {
        issues.push({
          path: 'scroll.cache.keepalive',
          message: `Keepalive must be one of: ${CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES.join(', ')}.`,
        });
      }
    }
  }
  const headersError = validateExtraHeadersMap(draft.extra_headers);
  if (headersError) issues.push({ path: 'extra_headers', message: headersError });
  return issues;
}

// --- Derived display ---------------------------------------------------------

export interface EffectiveConcurrency {
  value: number | null;
  source: 'api' | 'connection' | 'both' | 'none';
  label: string;
}

/** Effective concurrency display = min(valid positive API/connection caps). */
export function effectiveConcurrency(
  apiMax: number | null | undefined,
  connectionMax: number | null | undefined,
): EffectiveConcurrency {
  const apiValue =
    typeof apiMax === 'number' && Number.isFinite(apiMax) && apiMax > 0 ? apiMax : null;
  const connectionValue =
    typeof connectionMax === 'number' && Number.isFinite(connectionMax) && connectionMax > 0
      ? connectionMax
      : null;
  if (apiValue !== null && connectionValue !== null) {
    const value = Math.min(apiValue, connectionValue);
    return {
      value,
      source: 'both',
      label: `${value} (min of API ${apiValue} and connection ${connectionValue})`,
    };
  }
  if (apiValue !== null) {
    return { value: apiValue, source: 'api', label: `${apiValue} (from API)` };
  }
  if (connectionValue !== null) {
    return {
      value: connectionValue,
      source: 'connection',
      label: `${connectionValue} (from connection)`,
    };
  }
  return { value: null, source: 'none', label: 'Unlimited (no concurrency cap set)' };
}

export function describeConnectionTest(
  result: TestConnectionResponse | null | undefined,
): string {
  if (!result) return '';
  if (result.ok) {
    const done = `Connection succeeded in ${Math.round(result.latency_ms)} ms`;
    return result.note ? `${done}. ${result.note}` : done;
  }
  return result.error || 'Connection test failed';
}

export function apiEndpointSummary(
  api:
    | Pick<APIDTO, 'endpoint_mode' | 'base_url' | 'fixed_host' | 'fixed_port'>
    | null
    | undefined,
): string {
  if (!api) return 'api';
  if (trimmed(api.endpoint_mode).toLowerCase() === 'fixed') {
    return `${trimmed(api.fixed_host) || 'host'}:${api.fixed_port ?? ''}`;
  }
  return trimmed(api.base_url) || 'api';
}

export function apiDisplayName(
  api:
    | Pick<APIDTO, 'name' | 'endpoint_mode' | 'base_url' | 'fixed_host' | 'fixed_port'>
    | null
    | undefined,
): string {
  const name = trimmed(api?.name);
  return name.length > 0 ? name : apiEndpointSummary(api);
}

export interface ConnectionLabelLike {
  id?: string | null;
  name?: string | null;
  model?: string | null;
}

export function connectionOptionLabel(connection: ConnectionLabelLike | null | undefined): string {
  if (!connection) return '';
  const name = trimmed(connection.name);
  const model = trimmed(connection.model);
  if (name.length > 0 && model.length > 0) return `${name} (${model})`;
  return name || model || trimmed(connection.id) || 'Connection';
}

export interface ConnectionSummaryLike extends ConnectionLabelLike {
  type?: string | null;
  context_size?: number | null;
  tokenizer?: string | null;
  max_concurrency?: number | null;
  api_max_concurrency?: number | null;
}

export function connectionSummary(
  connection: ConnectionSummaryLike | null | undefined,
): string {
  if (!connection) return '';
  const parts: string[] = [];
  const name = trimmed(connection.name);
  if (name.length > 0) parts.push(name);
  const type = trimmed(connection.type);
  if (type.length > 0) parts.push(type);
  const model = trimmed(connection.model);
  if (model.length > 0) parts.push(model);
  if (typeof connection.context_size === 'number' && connection.context_size > 0) {
    parts.push(`${connection.context_size} ctx`);
  }
  const tokenizer = trimmed(connection.tokenizer);
  if (tokenizer.length > 0) parts.push(`tokenizer ${tokenizer}`);
  const effective = effectiveConcurrency(
    connection.api_max_concurrency ?? null,
    connection.max_concurrency ?? null,
  );
  if (effective.value !== null) parts.push(`effective concurrency ${effective.value}`);
  return parts.join(' - ') || 'Connection';
}

// --- Prompt cache groups -----------------------------------------------------

/**
 * Chat connections with the same key go on with each other's prompt as it was
 * sent, so moving a chat between them keeps the provider's prompt cache. That
 * takes more than the server's `cache_identity`: another context size, context
 * split or tokenizer builds the prompt anew (server/docs/prompting-cache.md).
 * Empty when there is nothing to compare: no identity, or not a chat connection.
 */
export function promptCacheKey(connection: ConnectionDTO, chatContextSize?: number | null): string {
  const identity = trimmed(connection.cache_identity);
  if (identity.length === 0 || trimmed(connection.type).toLowerCase() !== 'chat') return '';
  const budget = isRecord(connection.scroll?.budget) ? connection.scroll.budget : {};
  return JSON.stringify([
    identity,
    chatContextSize ?? connection.context_size,
    trimmed(connection.tokenizer),
    // A Simple split uses nothing but its preset.
    budget.mode === 'advanced' ? budget : (budget.preset ?? ''),
  ]);
}

export interface CacheGroup {
  key: string;
  label: string;
  connections: ConnectionDTO[];
}

function connectionCount(count: number): string {
  return `${count} connection${count === 1 ? '' : 's'}`;
}

/**
 * The caches that several connections share, in the order of their first
 * connection, then the connections that share theirs with none.
 */
export function groupConnectionsByCache(connections: readonly ConnectionDTO[]): {
  shared: CacheGroup[];
  alone: CacheGroup;
} {
  const byKey = new Map<string, ConnectionDTO[]>();
  for (const connection of connections) {
    const key = promptCacheKey(connection);
    if (key) byKey.set(key, [...(byKey.get(key) ?? []), connection]);
  }
  const shared = [...byKey]
    .filter(([, rows]) => rows.length > 1)
    .map(([key, rows], index) => ({
      key,
      label: `Shared prompt cache ${index + 1} (${connectionCount(rows.length)})`,
      connections: rows,
    }));
  const grouped = new Set(shared.flatMap((group) => group.connections));
  const rest = connections.filter((connection) => !grouped.has(connection));
  return {
    shared,
    alone: { key: '', label: `No shared prompt cache (${connectionCount(rest.length)})`, connections: rest },
  };
}

// --- Filtering / search (case-insensitive; sentinel/all handled by UI) ------

export interface SecretFilterOptions {
  search?: string | null;
  account?: string | null;
}

export function filterSecrets(
  secrets: readonly SecretDTO[] | null | undefined,
  options: SecretFilterOptions = {},
): SecretDTO[] {
  const needle = trimmed(options.search).toLowerCase();
  const account = trimmed(options.account).toLowerCase();
  return (secrets ?? []).filter((secret) => {
    if (account.length > 0 && trimmed(secret.account).toLowerCase() !== account) return false;
    if (needle.length === 0) return true;
    return [secret.name, secret.account].some((field) =>
      trimmed(field).toLowerCase().includes(needle),
    );
  });
}

export interface ApiFilterOptions {
  search?: string | null;
  protocol?: string | null;
}

export function filterApis(
  apis: readonly APIDTO[] | null | undefined,
  options: ApiFilterOptions = {},
): APIDTO[] {
  const needle = trimmed(options.search).toLowerCase();
  const protocol = trimmed(options.protocol).toLowerCase();
  return (apis ?? []).filter((api) => {
    if (protocol.length > 0 && trimmed(api.protocol).toLowerCase() !== protocol) return false;
    if (needle.length === 0) return true;
    return [api.name, api.protocol, api.base_url, api.fixed_host, api.endpoint_mode].some((field) =>
      trimmed(field).toLowerCase().includes(needle),
    );
  });
}

export interface ConnectionFilterOptions {
  search?: string | null;
  type?: string | null;
}

export function filterConnections(
  connections: readonly ConnectionDTO[] | null | undefined,
  options: ConnectionFilterOptions = {},
): ConnectionDTO[] {
  const needle = trimmed(options.search).toLowerCase();
  const type = trimmed(options.type).toLowerCase();
  return (connections ?? []).filter((connection) => {
    if (type.length > 0 && trimmed(connection.type).toLowerCase() !== type) return false;
    if (needle.length === 0) return true;
    return [
      connection.name,
      connection.model,
      connection.tokenizer,
      connection.api_id,
      connection.id,
    ].some((field) => trimmed(field).toLowerCase().includes(needle));
  });
}
