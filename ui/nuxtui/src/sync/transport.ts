import type { ZodError } from 'zod';
import { ErrorEnvelopeSchema } from '../contracts/common';
import type { HttpMethod } from '../contracts/common';
import { ROUTE_LIST, getRoute, routePath } from '../contracts/endpoints';
import type { RouteDescriptor } from '../contracts/endpoints';
import type { ActionResponse, EntityMediaAssetResponse, EntityMediaListResponse } from '../contracts/wire.generated';
import { errorMessage } from '../shared/errors';
import { isTrackKind } from '../shared/entity-kinds';
import type { MediaKind, TrackKind } from '../shared/entity-kinds';
import { parseSseStream } from './sse';
import type { SseFrame } from './sse';

// The ONLY module that calls fetch. All URLs target the origin root (never the
// UI base), cookies are always included, JSON requests are validated with the
// generated strict request schema before fetch, JSON responses are validated
// with the generated read schema before they leave this module, and every
// failure is a typed ApiError/ContractError. Cookie sessions refresh once on a
// 401 (single-flight POST /auth/refresh) and replay the original request.

export type QueryValue = string | number | boolean | null | undefined;

export interface ApiErrorShape {
  name: 'ApiError';
  status: number;
  code: string;
  message: string;
  current?: unknown;
  details?: unknown;
  retryAfter?: number;
  limit?: number;
  cap?: number;
  bytes?: number;
  requestId?: string;
  retryable: boolean;
  network: boolean;
}

export interface ContractErrorShape {
  name: 'ContractError';
  code: 'contract';
  message: string;
  kind: string;
  routeId?: string;
  issues?: Array<{ path: string; message: string; code: string }>;
}

export interface UnknownErrorShape {
  name: 'Error';
  code: string;
  message: string;
}

export type RpcErrorShape = ApiErrorShape | ContractErrorShape | UnknownErrorShape;

/** The request never reached the server, or no answer came back. */
export function isNetworkFailure(error: RpcErrorShape | undefined): boolean {
  return error?.name === 'ApiError' && (error as ApiErrorShape).network;
}

export interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  current?: unknown;
  details?: unknown;
  retryAfter?: number;
  limit?: number;
  cap?: number;
  bytes?: number;
  requestId?: string;
  retryable?: boolean;
  network?: boolean;
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly current?: unknown;
  readonly details?: unknown;
  readonly retryAfter?: number;
  readonly limit?: number;
  readonly cap?: number;
  readonly bytes?: number;
  readonly requestId?: string;
  readonly retryable: boolean;
  readonly network: boolean;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.current = init.current;
    this.details = init.details;
    this.retryAfter = init.retryAfter;
    this.limit = init.limit;
    this.cap = init.cap;
    this.bytes = init.bytes;
    this.requestId = init.requestId;
    this.network = init.network ?? init.status === 0;
    this.retryable =
      init.retryable ?? (init.status === 0 ? this.network : isRetryableStatus(init.status));
  }

  toShape(): ApiErrorShape {
    const shape: ApiErrorShape = {
      name: 'ApiError',
      status: this.status,
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      network: this.network,
    };
    if (this.current !== undefined) shape.current = this.current;
    if (this.details !== undefined) shape.details = this.details;
    if (this.retryAfter !== undefined) shape.retryAfter = this.retryAfter;
    if (this.limit !== undefined) shape.limit = this.limit;
    if (this.cap !== undefined) shape.cap = this.cap;
    if (this.bytes !== undefined) shape.bytes = this.bytes;
    if (this.requestId !== undefined) shape.requestId = this.requestId;
    return shape;
  }
}

/** True when the server asked for a password step-up (403 step_up_required). */
export function isStepUpRequired(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403 && err.code === 'step_up_required';
}

export type ContractErrorKind = 'request' | 'response' | 'frame' | 'route' | 'params';

export class ContractError extends Error {
  readonly code = 'contract';
  readonly kind: ContractErrorKind;
  readonly routeId?: string;
  readonly issues?: Array<{ path: string; message: string; code: string }>;

  constructor(
    kind: ContractErrorKind,
    message: string,
    opts: {
      routeId?: string;
      issues?: Array<{ path: string; message: string; code: string }>;
    } = {},
  ) {
    super(message);
    this.name = 'ContractError';
    this.kind = kind;
    this.routeId = opts.routeId;
    this.issues = opts.issues;
  }

  toShape(): ContractErrorShape {
    const shape: ContractErrorShape = {
      name: 'ContractError',
      code: 'contract',
      message: this.message,
      kind: this.kind,
    };
    if (this.routeId !== undefined) shape.routeId = this.routeId;
    if (this.issues !== undefined) shape.issues = this.issues;
    return shape;
  }
}

function zodIssues(error: ZodError): Array<{ path: string; message: string; code: string }> {
  return error.issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

export function errorToShape(err: unknown): RpcErrorShape {
  if (err instanceof ApiError) return err.toShape();
  if (err instanceof ContractError) return err.toShape();
  if (err instanceof Error) {
    return { name: 'Error', code: 'internal', message: err.message };
  }
  return { name: 'Error', code: 'internal', message: String(err) };
}

export function errorFromShape(shape: RpcErrorShape): Error {
  if (shape.name === 'ApiError') {
    return new ApiError({
      status: shape.status,
      code: shape.code,
      message: shape.message,
      current: shape.current,
      details: shape.details,
      retryAfter: shape.retryAfter,
      limit: shape.limit,
      cap: shape.cap,
      bytes: shape.bytes,
      requestId: shape.requestId,
      retryable: shape.retryable,
      network: shape.network,
    });
  }
  if (shape.name === 'ContractError') {
    return new ContractError(shape.kind as ContractErrorKind, shape.message, {
      routeId: shape.routeId,
      issues: shape.issues,
    });
  }
  const error = new Error(shape.message);
  error.name = shape.code || 'RemoteError';
  return error;
}

// --- URL construction -------------------------------------------------------

function originRoot(): string {
  const loc = (globalThis as { location?: { origin?: string } }).location;
  if (!loc || !loc.origin || loc.origin === 'null') return '';
  return loc.origin;
}

export function apiUrl(path: string, query?: Record<string, QueryValue | QueryValue[]>): string {
  let pathname = path;
  let search = '';
  const qIndex = path.indexOf('?');
  if (qIndex >= 0) {
    pathname = path.slice(0, qIndex);
    search = path.slice(qIndex + 1);
  }
  if (query) {
    const params = new URLSearchParams(search);
    for (const [key, raw] of Object.entries(query)) {
      if (raw === undefined || raw === null) continue;
      if (Array.isArray(raw)) {
        for (const value of raw) {
          if (value === undefined || value === null) continue;
          params.append(key, String(value));
        }
      } else {
        params.append(key, String(raw));
      }
    }
    search = params.toString();
  }
  return `${originRoot()}${pathname}${search ? `?${search}` : ''}`;
}

function routePattern(route: RouteDescriptor): RegExp {
  const escaped = route.path
    .split('/')
    .map((segment) => {
      const match = /^\{([A-Za-z0-9_]+)\}$/.exec(segment);
      if (match) return '([^/]+)';
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return new RegExp(`^${escaped}$`);
}

export interface MatchedRoute {
  route: RouteDescriptor;
  params: Record<string, string>;
}

/** Match a concrete origin-root path (no query) against the route registry. */
export function matchRoute(method: string, path: string): MatchedRoute | null {
  const upper = method.toUpperCase();
  for (const route of ROUTE_LIST) {
    if (route.method !== upper) continue;
    const pattern = routePattern(route);
    const match = pattern.exec(path);
    if (!match) continue;
    const params: Record<string, string> = {};
    for (let i = 0; i < route.params.length; i++) {
      const name = route.params[i];
      const raw = match[i + 1];
      if (name !== undefined && raw !== undefined) {
        params[name] = decodeURIComponent(raw);
      }
    }
    return { route, params };
  }
  return null;
}

// --- Session refresh + fetch core ------------------------------------------

const NO_REFRESH_ROUTES = new Set([
  'health.get',
  'capabilities.get',
  'auth.status',
  'auth.login',
  'auth.logout',
  'auth.refresh',
  'auth.setup',
  'auth.stepUp',
  'invitations.accept',
]);

type SessionExpiredListener = () => void;
const sessionExpiredListeners = new Set<SessionExpiredListener>();
let refreshPromise: Promise<boolean> | null = null;

/** Subscribe to session-expired signals (refresh failed on a 401). */
export function onSessionExpired(listener: SessionExpiredListener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function notifySessionExpired(): void {
  for (const listener of sessionExpiredListeners) {
    try {
      listener();
    } catch {
      // Listener errors must never break transport error propagation.
    }
  }
}

/** Reset single-flight refresh state (tests / teardown). */
export function resetSessionRefreshState(): void {
  refreshPromise = null;
}

async function refreshSessionOnce(): Promise<boolean> {
  const route = getRoute('auth.refresh');
  const url = apiUrl(route.path);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  let response: Response;
  try {
    response = await doFetch(url, {
      method: route.method,
      headers,
      body: JSON.stringify({}),
      credentials: 'include',
    });
  } catch {
    return false;
  }
  if (!response.ok) {
    await response.text().catch(() => undefined);
    return false;
  }
  try {
    await validateResponseBody(route, response);
    return true;
  } catch {
    return false;
  }
}

/**
 * Rotate the cookie session with POST /auth/refresh; concurrent callers share
 * one in-flight refresh attempt. Returns false (and notifies listeners) when
 * the session cannot be refreshed.
 */
export function refreshSession(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = refreshSessionOnce()
      .then((ok) => {
        if (!ok) notifySessionExpired();
        return ok;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

function buildHeaders(
  base: Record<string, string>,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...base };
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      headers[key] = value;
    }
  }
  return headers;
}

let serverContactAt = 0;

function noteServerContact(): void {
  serverContactAt = Date.now();
}

/**
 * When the server last answered anything: a response, or bytes on an open
 * stream (keepalives included). 0 = not yet.
 */
export function lastServerContactAt(): number {
  return serverContactAt;
}

/** A gateway answering for a server it cannot reach is not contact. */
const GATEWAY_STATUSES = new Set([502, 503, 504]);

async function doFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, init);
    if (!GATEWAY_STATUSES.has(response.status)) noteServerContact();
    return response;
  } catch (err) {
    const signal = init.signal;
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ApiError({
        status: 0,
        code: 'aborted',
        message: 'Request aborted',
        retryable: false,
        network: false,
      });
    }
    const message = errorMessage(err);
    throw new ApiError({
      status: 0,
      code: 'network',
      message: `Network error: ${message}`,
      retryable: true,
      network: true,
    });
  }
}

/**
 * Fetch with cookie credentials; on a 401 for a session route attempt the
 * single-flight refresh and replay the request exactly once.
 */
async function fetchWithRefresh(
  url: string,
  init: RequestInit,
  canRefresh: boolean,
): Promise<Response> {
  let response = await doFetch(url, init);
  if (response.status === 401 && canRefresh) {
    const refreshed = await refreshSession();
    if (!refreshed) return response;
    response = await doFetch(url, init);
    if (response.status === 401) notifySessionExpired();
  }
  return response;
}

async function toApiError(response: Response): Promise<ApiError> {
  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }
  let envelope: ReturnType<typeof ErrorEnvelopeSchema.parse> | null = null;
  if (text.trim().length > 0) {
    try {
      const json: unknown = JSON.parse(text);
      const parsed = ErrorEnvelopeSchema.safeParse(json);
      if (parsed.success) envelope = parsed.data;
    } catch {
      // Non-JSON error body (proxy/HTML failure); handled explicitly below.
    }
  }
  const requestId =
    envelope?.request_id ??
    response.headers.get('X-Request-ID') ??
    response.headers.get('x-request-id') ??
    undefined;
  const retryAfterHeader = response.headers.get('Retry-After');
  const retryAfter =
    envelope?.retry_after ??
    (retryAfterHeader !== null && Number.isFinite(Number(retryAfterHeader))
      ? Number(retryAfterHeader)
      : undefined);
  const status = response.status;
  const details = envelope?.details ?? envelope ?? undefined;
  return new ApiError({
    status,
    code: envelope?.code ?? `http_${status}`,
    message: envelope?.error ?? (text.trim() || response.statusText || `HTTP ${status}`),
    current: envelope?.current,
    details,
    retryAfter,
    limit: envelope?.limit,
    cap: envelope?.cap,
    bytes: envelope?.bytes,
    requestId,
    retryable: isRetryableStatus(status),
  });
}

/** The connection broke while an answer was being read: as temporary as a failed request. */
function readError(err: unknown): unknown {
  if (err instanceof ApiError || (err instanceof DOMException && err.name === 'AbortError')) return err;
  return new ApiError({
    status: 0,
    code: 'network',
    message: errorMessage(err),
    retryable: true,
    network: true,
  });
}

/** Stream frames whose read errors are network errors; an abort stays an abort. */
async function* readFrames(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onEnd: () => void,
): AsyncGenerator<SseFrame, void, void> {
  try {
    yield* parseSseStream(body, signal, noteServerContact);
  } catch (err) {
    throw signal.aborted ? err : readError(err);
  } finally {
    onEnd();
  }
}

function validateResponseBody(route: RouteDescriptor, response: Response): Promise<unknown> {
  const body = response.text().catch((err: unknown) => {
    throw readError(err);
  });
  return body.then((text) => {
    if (route.response === null) {
      throw new ContractError('response', `Route "${route.id}" has no JSON response schema`, {
        routeId: route.id,
      });
    }
    if (text.trim().length === 0) {
      throw new ContractError('response', `Route "${route.id}" returned an empty JSON body`, {
        routeId: route.id,
      });
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (err) {
      const message = errorMessage(err);
      throw new ContractError('response', `Route "${route.id}" returned invalid JSON: ${message}`, {
        routeId: route.id,
      });
    }
    const parsed = route.response.safeParse(json);
    if (!parsed.success) {
      throw new ContractError(
        'response',
        `Route "${route.id}" response failed schema validation`,
        { routeId: route.id, issues: zodIssues(parsed.error) },
      );
    }
    return parsed.data;
  });
}

function validateRequestBody(route: RouteDescriptor, body: unknown): unknown {
  if (!route.request) {
    if (body !== undefined) {
      throw new ContractError(
        'request',
        `Route "${route.id}" does not accept a JSON request body`,
        { routeId: route.id },
      );
    }
    return undefined;
  }
  const input = body === undefined ? {} : body;
  const parsed = route.request.safeParse(input);
  if (!parsed.success) {
    throw new ContractError('request', `Route "${route.id}" request failed schema validation`, {
      routeId: route.id,
      issues: zodIssues(parsed.error),
    });
  }
  return parsed.data;
}

export interface RequestOptions {
  params?: Record<string, string | number>;
  query?: Record<string, QueryValue | QueryValue[]>;
  body?: unknown;
  idempotencyKey?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

function buildJsonRequest(
  route: RouteDescriptor,
  body: unknown,
  options: { idempotencyKey?: string; headers?: Record<string, string>; signal?: AbortSignal; accept?: string },
): RequestInit {
  const hasBody = route.request !== null;
  const baseHeaders: Record<string, string> = { Accept: options.accept ?? 'application/json' };
  if (hasBody) baseHeaders['Content-Type'] = 'application/json';
  if (options.idempotencyKey !== undefined) {
    baseHeaders['Idempotency-Key'] = options.idempotencyKey;
  }
  const headers = buildHeaders(baseHeaders, options.headers);
  const init: RequestInit = {
    method: route.method,
    headers,
    credentials: 'include',
    signal: options.signal,
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return init;
}

/** Issue a validated JSON request for a route descriptor id. */
export async function requestRoute<T = unknown>(
  routeId: string,
  options: RequestOptions = {},
): Promise<T> {
  const route = getRoute(routeId);
  if (route.stream && route.response === null) {
    throw new ContractError(
      'route',
      `Route "${route.id}" returns raw/binary content; use requestRaw/requestBlob`,
      { routeId: route.id },
    );
  }
  const path = routePath(routeId, options.params ?? {});
  const url = apiUrl(path, options.query);
  const body = validateRequestBody(route, options.body);
  const init = buildJsonRequest(route, body, options);
  const response = await fetchWithRefresh(url, init, !NO_REFRESH_ROUTES.has(routeId));
  if (!response.ok) throw await toApiError(response);
  if (route.response === null) {
    // 204 no-content route (no JSON response schema).
    await response.body?.cancel().catch(() => undefined);
    return undefined as T;
  }
  const data = await validateResponseBody(route, response);
  return data as T;
}

/** Issue a validated request by concrete method + origin-root path (outbox rows). */
export async function requestByPath<T = unknown>(input: {
  method: HttpMethod;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  signal?: AbortSignal;
}): Promise<T> {
  const qIndex = input.path.indexOf('?');
  const pathname = qIndex >= 0 ? input.path.slice(0, qIndex) : input.path;
  const search = qIndex >= 0 ? input.path.slice(qIndex + 1) : '';
  const matched = matchRoute(input.method, pathname);
  if (!matched) {
    throw new ContractError('route', `No route matches ${input.method} ${pathname}`);
  }
  const route = matched.route;
  if (route.stream) {
    throw new ContractError(
      'route',
      `Route "${route.id}" is a stream route; use a stream helper`,
      { routeId: route.id },
    );
  }
  const body = validateRequestBody(route, input.body);
  const baseHeaders: Record<string, string> = { Accept: 'application/json' };
  if (route.request !== null) baseHeaders['Content-Type'] = 'application/json';
  if (input.idempotencyKey !== undefined) {
    baseHeaders['Idempotency-Key'] = input.idempotencyKey;
  }
  const headers = buildHeaders(baseHeaders, input.headers);
  const url = `${originRoot()}${pathname}${search ? `?${search}` : ''}`;
  const init: RequestInit = {
    method: route.method,
    headers,
    credentials: 'include',
    signal: input.signal,
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await fetchWithRefresh(url, init, !NO_REFRESH_ROUTES.has(route.id));
  if (!response.ok) throw await toApiError(response);
  if (route.response === null) {
    await response.body?.cancel().catch(() => undefined);
    return undefined as T;
  }
  const data = await validateResponseBody(route, response);
  return data as T;
}

// --- Raw / binary / upload helpers -----------------------------------------

export interface RawRequestOptions {
  params?: Record<string, string | number>;
  query?: Record<string, QueryValue | QueryValue[]>;
  body?: BodyInit;
  contentType?: string;
  idempotencyKey?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** Raw response fetch (binary content/download routes); errors still typed. */
export async function requestRaw(
  routeId: string,
  options: RawRequestOptions = {},
): Promise<Response> {
  const route = getRoute(routeId);
  const path = routePath(routeId, options.params ?? {});
  const url = apiUrl(path, options.query);
  const headers = buildHeaders({ Accept: '*/*' }, options.headers);
  if (options.contentType !== undefined) headers['Content-Type'] = options.contentType;
  if (options.idempotencyKey !== undefined) headers['Idempotency-Key'] = options.idempotencyKey;
  const init: RequestInit = {
    method: route.method,
    headers,
    credentials: 'include',
    signal: options.signal,
  };
  if (options.body !== undefined) init.body = options.body;
  const response = await fetchWithRefresh(url, init, !NO_REFRESH_ROUTES.has(routeId));
  if (!response.ok) throw await toApiError(response);
  return response;
}

/** Fetch a binary route body as a Blob (image/media bytes, archives, shared files). */
export async function requestBlob(routeId: string, options: RawRequestOptions = {}): Promise<Blob> {
  const response = await requestRaw(routeId, options);
  return response.blob();
}

/**
 * Send a hand-written body (FormData/raw bytes) to a route and validate the JSON
 * response with the route's generated read schema.
 */
export async function requestWithRawBody<T = unknown>(
  routeId: string,
  options: RawRequestOptions = {},
): Promise<T> {
  const route = getRoute(routeId);
  const path = routePath(routeId, options.params ?? {});
  const url = apiUrl(path, options.query);
  const headers = buildHeaders({ Accept: 'application/json' }, options.headers);
  if (options.contentType !== undefined) headers['Content-Type'] = options.contentType;
  if (options.idempotencyKey !== undefined) headers['Idempotency-Key'] = options.idempotencyKey;
  const init: RequestInit = {
    method: route.method,
    headers,
    credentials: 'include',
    signal: options.signal,
  };
  if (options.body !== undefined) init.body = options.body;
  const response = await fetchWithRefresh(url, init, !NO_REFRESH_ROUTES.has(routeId));
  if (!response.ok) throw await toApiError(response);
  return (await validateResponseBody(route, response)) as T;
}

/** Entity gallery media kind (canonical vocabulary in `@/shared/entity-kinds`). */
export type EntityMediaKind = MediaKind | TrackKind;

type MediaOperation = 'list' | 'bulk' | 'tags' | 'reorder' | 'update' | 'delete' | 'bytes';

/** The route of a gallery: tracks of a universe share those of its pictures but for the list. */
export function mediaRoute(kind: EntityMediaKind, operation: MediaOperation): string {
  if (kind === 'chat') return `chats.music.${operation}`;
  if (isTrackKind(kind) && operation === 'bulk') return `${kind === 'music' ? 'music' : 'universes.tracks'}.add`;
  if (kind === 'music') return `music.${operation}`;
  if (kind === 'tracks') return operation === 'list' ? 'universes.tracks.list' : `universes.media.${operation}`;
  return `${kind}.media.${operation}`;
}

/** The user's own music has no id in its address. */
export function mediaParams(kind: EntityMediaKind, id: string, assetID?: string): Record<string, string> {
  return { ...(kind === 'music' ? {} : { id }), ...(assetID === undefined ? {} : { assetID }) };
}

/**
 * Origin-root URL for an entity gallery asset's byte route
 * (`/characters/{id}/media/{assetID}/bytes` or `/universes/...`). Uses the
 * same relative origin-root + cookie-session model as in-chat image byte URLs;
 * components bind it directly and never build API URLs or fetch.
 */
export function entityMediaBytesUrl(
  kind: EntityMediaKind,
  entityId: string,
  assetId: string,
): string {
  if (entityId.length === 0 || assetId.length === 0) {
    throw new ContractError(
      'params',
      'entityMediaBytesUrl requires non-empty entityId and assetId',
    );
  }
  return routePath(mediaRoute(kind, 'bytes'), mediaParams(kind, entityId, assetId));
}

/** Origin-root URL for the first picture of a card the app ships. */
export function templatePictureUrl(kind: 'universe' | 'character', name: string): string {
  return routePath('library.templates.picture', { kind, name });
}

export type SharedFileRoot = 'public' | 'profile';

/**
 * Origin-root URL for a shared drop-folder file download
 * (`/shared-files/{name}?root=public|profile`). Uses the same origin-root +
 * cookie-session URL model as API requests; components bind it directly to an
 * anchor href and never build API URLs or fetch.
 */
export function sharedFileDownloadUrl(name: string, root?: SharedFileRoot): string {
  if (name.length === 0) {
    throw new ContractError('params', 'sharedFileDownloadUrl requires a non-empty name');
  }
  const path = routePath('shared.files.download', { name });
  return apiUrl(path, root ? { root } : undefined);
}

export interface EntityMediaUploadInput {
  file: Blob;
  filename?: string;
  tags?: string[];
  note?: string;
  /** Multipart part name; server accepts `file` or `image`. */
  field?: 'file' | 'image';
}

/** Upload an entity gallery image as multipart/form-data. */
export function uploadEntityMedia(
  kind: EntityMediaKind,
  id: string,
  input: EntityMediaUploadInput,
  signal?: AbortSignal,
): Promise<EntityMediaAssetResponse> {
  const routeId = `${kind}.media.upload`;
  const form = new FormData();
  form.append(
    input.field ?? 'file',
    input.file,
    input.filename ?? 'image',
  );
  if (input.tags && input.tags.length > 0) form.append('tags', input.tags.join(','));
  if (input.note !== undefined) form.append('note', input.note);
  return requestWithRawBody<EntityMediaAssetResponse>(routeId, {
    params: { id },
    body: form,
    signal,
  });
}

/** Upload several gallery images in one transaction with shared tags and note. */
export function uploadEntityMediaBulk(
  kind: EntityMediaKind,
  id: string,
  input: { files: readonly { file: Blob; filename?: string }[]; tags?: string[]; note?: string },
  signal?: AbortSignal,
): Promise<EntityMediaListResponse> {
  const form = new FormData();
  for (const item of input.files) form.append('file', item.file, item.filename ?? 'image');
  if (input.tags && input.tags.length > 0) form.append('tags', input.tags.join(','));
  if (input.note !== undefined) form.append('note', input.note);
  return requestWithRawBody<EntityMediaListResponse>(mediaRoute(kind, 'bulk'), {
    params: mediaParams(kind, id),
    body: form,
    signal,
  });
}

export interface EntityMediaRawUploadInput {
  data: Blob | ArrayBuffer | Uint8Array;
  contentType?: string;
  tags?: string[];
  note?: string;
}

/** Upload an entity gallery image as a raw image body with query tags/note. */
export function uploadEntityMediaRaw(
  kind: EntityMediaKind,
  id: string,
  input: EntityMediaRawUploadInput,
  signal?: AbortSignal,
): Promise<EntityMediaAssetResponse> {
  const routeId = `${kind}.media.upload`;
  const query: Record<string, QueryValue> = {};
  if (input.tags && input.tags.length > 0) query.tags = input.tags.join(',');
  if (input.note !== undefined) query.note = input.note;
  let contentType = input.contentType;
  if (contentType === undefined && typeof Blob !== 'undefined' && input.data instanceof Blob) {
    contentType = input.data.type || undefined;
  }
  return requestWithRawBody<EntityMediaAssetResponse>(routeId, {
    params: { id },
    query: Object.keys(query).length > 0 ? query : undefined,
    body: input.data as BodyInit,
    contentType,
    signal,
  });
}

// --- SSE connections --------------------------------------------------------

export interface SseConnection {
  response: Response;
  frames: AsyncGenerator<SseFrame, void, void>;
  /** Detach the local read (the server-side job keeps running). */
  abort(): void;
}

function abortedError(): ApiError {
  return new ApiError({
    status: 0,
    code: 'aborted',
    message: 'Request aborted',
    retryable: false,
    network: false,
  });
}

async function openSseConnection(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<SseConnection> {
  const controller = new AbortController();
  const onOuterAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) throw abortedError();
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  let response: Response;
  try {
    response = await fetchWithRefresh(
      url,
      { ...init, credentials: 'include', signal: controller.signal },
      true,
    );
  } catch (err) {
    signal?.removeEventListener('abort', onOuterAbort);
    throw err;
  }
  if (!response.ok) {
    signal?.removeEventListener('abort', onOuterAbort);
    throw await toApiError(response);
  }
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    signal?.removeEventListener('abort', onOuterAbort);
    await response.body?.cancel().catch(() => undefined);
    throw new ContractError(
      'response',
      `Expected text/event-stream but received "${contentType || 'unknown'}"`,
    );
  }
  if (!response.body) {
    signal?.removeEventListener('abort', onOuterAbort);
    throw new ContractError('response', 'Stream response has no body');
  }
  const frames = readFrames(response.body, controller.signal, () =>
    signal?.removeEventListener('abort', onOuterAbort),
  );
  return {
    response,
    frames,
    abort: () => {
      controller.abort();
    },
  };
}

async function openSseFromResponse(
  response: Response,
  signal?: AbortSignal,
): Promise<SseConnection> {
  if (!response.body) throw new ContractError('response', 'Stream response has no body');
  const controller = new AbortController();
  const onOuterAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const frames = readFrames(response.body, controller.signal, () =>
    signal?.removeEventListener('abort', onOuterAbort),
  );
  return { response, frames, abort: () => controller.abort() };
}

/** Validate an action Idempotency-Key client-side (trimmed non-empty <=128 bytes). */
export function validateIdempotencyKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    throw new ContractError('request', 'Idempotency-Key must be non-empty');
  }
  const byteLength = new TextEncoder().encode(trimmed).length;
  if (byteLength > 128) {
    throw new ContractError('request', 'Idempotency-Key exceeds 128 bytes');
  }
  return trimmed;
}

export interface ActionRequestInput {
  type: string;
  payload: unknown;
}

export type ActionSubmission =
  | { kind: 'stream'; connection: SseConnection }
  | { kind: 'accepted'; action: ActionResponse };

export interface ActionSubmitOptions {
  signal?: AbortSignal;
  /** Resume cursor (`Last-Event-ID`) for action stream resubmission. */
  lastEventId?: string | number;
  /** When false request JSON 202 instead of an SSE stream. */
  acceptStream?: boolean;
}

/**
 * Submit a queued action by origin-root path. Sends strict `{type, payload}`
 * plus required `Idempotency-Key`; answers with an SSE stream (when accepted)
 * or a bare 202 `ActionResponse`. Request/response bodies are Zod-validated.
 */
export async function startActionStreamByPath(
  path: string,
  body: ActionRequestInput,
  idempotencyKey: string,
  options: ActionSubmitOptions = {},
): Promise<ActionSubmission> {
  const qIndex = path.indexOf('?');
  const pathname = qIndex >= 0 ? path.slice(0, qIndex) : path;
  const search = qIndex >= 0 ? path.slice(qIndex + 1) : '';
  const matched = matchRoute('POST', pathname);
  if (!matched || !matched.route.stream) {
    throw new ContractError('route', `No streaming action route matches POST ${pathname}`);
  }
  const route = matched.route;
  const validated = validateRequestBody(route, body);
  const key = validateIdempotencyKey(idempotencyKey);
  const url = `${originRoot()}${pathname}${search ? `?${search}` : ''}`;
  const headers: Record<string, string> = {
    Accept: options.acceptStream === false ? 'application/json' : 'text/event-stream',
    'Content-Type': 'application/json',
    'Idempotency-Key': key,
  };
  if (options.lastEventId !== undefined && options.lastEventId !== '') {
    headers['Last-Event-ID'] = String(options.lastEventId);
  }
  const response = await fetchWithRefresh(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(validated),
      credentials: 'include',
      signal: options.signal,
    },
    true,
  );
  if (!response.ok) throw await toApiError(response);
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('text/event-stream')) {
    if (!response.body) throw new ContractError('response', 'Stream response has no body');
    const connection = await openSseFromResponse(response, options.signal);
    return { kind: 'stream', connection };
  }
  // Non-streaming 202 bare ActionResponse.
  const data = await validateResponseBody(route, response);
  return { kind: 'accepted', action: data as ActionResponse };
}

export type ActionRouteId =
  | 'chats.actions.submit'
  | 'characters.actions.submit'
  | 'universes.actions.submit'
  | 'guided.actions.submit';

export async function attachJobStream(
  jobId: string,
  lastEventId?: string | number,
  signal?: AbortSignal,
): Promise<SseConnection> {
  const path = routePath('jobs.events', { jobID: jobId });
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (lastEventId !== undefined && lastEventId !== '' && lastEventId !== 0) {
    headers['Last-Event-ID'] = String(lastEventId);
  }
  return openSseConnection(apiUrl(path), { method: 'GET', headers }, signal);
}

export async function subscribeUiStateFeed(
  afterSeq: number | undefined,
  signal?: AbortSignal,
): Promise<SseConnection> {
  const path = routePath('uiState.events');
  const query = afterSeq !== undefined ? { after: afterSeq } : undefined;
  return openSseConnection(
    apiUrl(path, query),
    { method: 'GET', headers: { Accept: 'text/event-stream' } },
    signal,
  );
}
