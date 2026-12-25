import type { JsonObject, JsonValue } from '../contracts/common';
import { cloneValue, isPlainJsonObject, isRecord } from '@/shared/json';
import type { UiError } from './types';

// Pure helpers shared by stores and pure `*-core` modules. JSON guards/cloner
// re-exported from the single `@/shared/json` owner; no sync/Dexie/DOM imports
// here so unit tests can exercise the logic in Node.

export { cloneValue, isPlainJsonObject, isRecord };

/** Normalize any thrown/RPC error (Error, ApiError, RpcErrorShape, string) to UiError. */
export function toUiError(error: unknown): UiError {
  if (error === null || error === undefined) {
    return { message: 'Unknown error', code: 'internal' };
  }
  if (typeof error === 'string') {
    return { message: error, code: 'error' };
  }
  if (isRecord(error)) {
    const source = error as {
      message?: unknown;
      code?: unknown;
      status?: unknown;
      requestId?: unknown;
      request_id?: unknown;
      retryable?: unknown;
      retryAfter?: unknown;
      retry_after?: unknown;
      network?: unknown;
      current?: unknown;
      details?: unknown;
      name?: unknown;
    };
    const message =
      typeof source.message === 'string' && source.message.length > 0
        ? source.message
        : 'Request failed';
    const code =
      typeof source.code === 'string' && source.code.length > 0
        ? source.code
        : source.name === 'ApiError'
          ? 'api_error'
          : 'error';
    const out: UiError = { message, code };
    if (typeof source.status === 'number') out.status = source.status;
    const requestId = source.requestId ?? source.request_id;
    if (typeof requestId === 'string' && requestId.length > 0) out.requestId = requestId;
    if (typeof source.retryable === 'boolean') out.retryable = source.retryable;
    const retryAfter = readRetryAfter(source);
    if (retryAfter !== null) out.retryAfter = retryAfter;
    if (typeof source.network === 'boolean') out.network = source.network;
    if ('current' in source) out.current = source.current;
    if ('details' in source) out.details = source.details;
    return out;
  }
  return { message: String(error), code: 'error' };
}

/** Read `retry_after` from a top-level error shape, wire envelope, or nested details. */
function readRetryAfter(source: {
  retryAfter?: unknown;
  retry_after?: unknown;
  details?: unknown;
}): number | null {
  const candidates: unknown[] = [source.retryAfter, source.retry_after];
  if (isRecord(source.details)) {
    candidates.push(source.details.retry_after, source.details.retryAfter);
  }
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

/** Positive retry wait seconds carried by a throttle error, or null. */
export function retryAfterSecondsOf(
  error: Pick<UiError, 'retryAfter'> | null | undefined,
): number | null {
  if (!error) return null;
  const wait = error.retryAfter;
  return typeof wait === 'number' && Number.isFinite(wait) && wait > 0 ? wait : null;
}

/**
 * Wait hint for throttled requests (429/throttled): renders the retry_after
 * countdown when known, else the server message; returns null for non-throttle
 * errors so callers keep their plain error message.
 */
export function throttleRetryMessage(
  error: Pick<UiError, 'message' | 'code' | 'status' | 'retryAfter'> | null | undefined,
): string | null {
  if (!error) return null;
  if (error.code !== 'throttled' && error.status !== 429) return null;
  const wait = retryAfterSecondsOf(error);
  if (wait !== null) {
    return `Too many attempts. Try again in ${Math.max(1, Math.ceil(wait))} seconds.`;
  }
  return error.message.length > 0 ? error.message : 'Too many attempts. Try again later.';
}

const CONFLICT_CODES = new Set([
  'conflict',
  'ui_state_conflict',
  'idempotency_conflict',
  'busy',
]);

export interface UiErrorMetaInput {
  message?: unknown;
  code?: unknown;
  requestId?: unknown;
  request_id?: unknown;
}

export interface UiErrorMeta {
  /** Trimmed human message (fallback when supplied). */
  message: string;
  code: string | null;
  requestId: string | null;
  /** Deterministic metadata line: `Code: <code> - Request ID: <requestId>` (present parts only). */
  meta: string;
  /** Single-line human error: message plus `(<meta>)` when metadata exists. */
  text: string;
}

function cleanMetaText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Canonical inline job/UI error metadata formatter (stores/helpers owner):
 * human message, then `Code: <code>` when present, then `Request ID: <id>`
 * when present, in that deterministic order. Returns null when the input has
 * no message/code/request id. Shared by Activity, Media panel, Context,
 * Guided dialog, and Media inspector so every surface renders one format.
 */
export function formatUiErrorMeta(
  input: UiErrorMetaInput | null | undefined,
  fallbackMessage = '',
): UiErrorMeta | null {
  if (!input) return null;
  const message = cleanMetaText(input.message) ?? cleanMetaText(fallbackMessage) ?? '';
  const code = cleanMetaText(input.code);
  const requestId = cleanMetaText(input.requestId) ?? cleanMetaText(input.request_id);
  if (!message && !code && !requestId) return null;
  const parts: string[] = [];
  if (code) parts.push(`Code: ${code}`);
  if (requestId) parts.push(`Request ID: ${requestId}`);
  const meta = parts.join(' - ');
  const text = message && meta ? `${message} (${meta})` : message || meta;
  return { message, code, requestId, meta, text };
}

const WORKER_LIVENESS_ERROR_CODES = new Set([
  'boot_timeout',
  'worker_unavailable',
  'worker_error',
  'worker_unsupported',
  'worker_start_failed',
  'worker_closed',
  'worker_superseded',
  'timeout',
]);

const AUTH_ENTRY_SYNC_STATES = new Set(['anonymous', 'step_up', 'needs_setup']);

export function isWorkerLivenessError(
  error: Pick<UiError, 'code'> | null | undefined,
): boolean {
  return Boolean(error && WORKER_LIVENESS_ERROR_CODES.has(error.code));
}

export interface WorkerBootErrorSource {
  workerError?: UiError | null;
  bootFailure?: UiError | null;
  /** The window already shows its page. */
  loaded?: boolean;
  state?: string | null;
  statusError?: UiError | null;
  error?: UiError | null;
}

/**
 * Single precedence rule for worker/boot liveness errors surfaced by the boot
 * screen, Chats list, Chat workspace, and Chat settings: explicit workerError
 * -> bootFailure -> state==='error' status/error -> liveness-coded statusError
 * -> liveness-coded session error on authenticated/booting states (never auth
 * entry screens, so login errors stay inline there).
 */
export function resolveWorkerBootError(
  source: WorkerBootErrorSource | null | undefined,
): UiError | null {
  if (!source) return null;
  // Trouble after loading belongs to the connection bar, never to the page.
  if (source.loaded && source.state !== 'error') return null;
  if (source.workerError) return source.workerError;
  if (source.bootFailure) return source.bootFailure;
  if (source.state === 'error') {
    return (
      source.statusError ??
      source.error ?? { message: 'Unable to connect to the server.', code: 'boot_error' }
    );
  }
  const entryState =
    typeof source.state === 'string' && AUTH_ENTRY_SYNC_STATES.has(source.state);
  if (entryState) return null;
  if (source.statusError && isWorkerLivenessError(source.statusError)) return source.statusError;
  if (source.error && isWorkerLivenessError(source.error)) return source.error;
  return null;
}

/** True for optimistic-concurrency conflicts (409 with current / conflict codes). */
export function isConflictError(error: unknown): boolean {
  const ui = error && typeof error === 'object' && 'code' in error ? toUiError(error) : null;
  if (ui) {
    if (ui.status === 409) return true;
    if (CONFLICT_CODES.has(ui.code)) return true;
  }
  return false;
}

/** True for a 409 busy ("generation in progress") error. */
export function isBusyError(error: unknown): boolean {
  const ui = toUiError(error);
  return ui.code === 'busy' || (ui.status === 409 && ui.code !== 'conflict');
}

/** True when the server requires a fresh password step-up (403 step_up_required). */
export function isStepUpRequiredUiError(error: unknown): boolean {
  return toUiError(error).code === 'step_up_required';
}

/**
 * True for definitive client-side failures (4xx): retrying the same request
 * cannot succeed without changing inputs. Network/5xx/429 are not definitive.
 */
export function isDefinitiveError(error: unknown): boolean {
  const ui = toUiError(error);
  if (ui.network === true) return false;
  if (typeof ui.status === 'number') return ui.status >= 400 && ui.status < 500;
  return (
    ui.code === 'validation' ||
    ui.code === 'not_found' ||
    ui.code === 'conflict' ||
    ui.code === 'busy' ||
    ui.code === 'forbidden' ||
    ui.code === 'unauthorized' ||
    ui.code === 'step_up_required' ||
    ui.code === 'generate_required' ||
    ui.code === 'not_configured' ||
    ui.code === 'guided_invalid' ||
    ui.code === 'job_lost' ||
    ui.code === 'idempotency_conflict' ||
    ui.code === 'ui_state_conflict' ||
    ui.code === 'ui_state_too_large'
  );
}

// --- JSON path helpers (dotted paths) ---------------------------------------

export function getByPath(value: unknown, path: string): unknown {
  if (!path) return value;
  const parts = path.split('.');
  let current: unknown = value;
  for (const part of parts) {
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
    } else if (isRecord(current)) {
      if (!(part in current)) return undefined;
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Immutable dotted-path set; intermediate objects are created when missing. */
export function setByPath<T extends Record<string, unknown>>(
  target: T,
  path: string,
  value: unknown,
): T {
  if (!path) return target;
  const parts = path.split('.');
  const root: Record<string, unknown> = { ...target };
  let cursor = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i] as string;
    const next = cursor[key];
    cursor[key] = isRecord(next) ? { ...next } : {};
    cursor = cursor[key] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1] as string] = value;
  return root as unknown as T;
}

/** Immutable dotted-path delete; empty parents are left in place. */
export function deleteByPath<T extends Record<string, unknown>>(target: T, path: string): T {
  if (!path) return target;
  const parts = path.split('.');
  const root: Record<string, unknown> = { ...target };
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i] as string;
    const next = cursor[key];
    if (!isRecord(next)) return root as unknown as T;
    cursor[key] = { ...next };
    cursor = cursor[key] as Record<string, unknown>;
  }
  delete cursor[parts[parts.length - 1] as string];
  return root as unknown as T;
}

/** Structural deep equality for JSON-like values. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
    const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!(key in b)) return false;
      if (!jsonEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

/** Deep-merge plain objects; arrays and scalars replace (used by guided Finish merge). */
export function deepMergePlain(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (isRecord(value) && isRecord(out[key])) {
      out[key] = deepMergePlain(out[key] as Record<string, unknown>, value);
    } else {
      out[key] = cloneValue(value);
    }
  }
  return out;
}

/** Convert a JSON value into a plain object (non-objects become {}). */
export function asJsonObject(value: unknown): JsonObject {
  return isPlainJsonObject(value) ? (value as JsonObject) : {};
}

/** Best-effort string for an entity's display label for lists/sheets. */
export function entityLabel(entity: Record<string, unknown> | null | undefined): string {
  if (!entity) return 'Untitled';
  for (const key of ['display_name', 'name', 'title', 'filename', 'username']) {
    const value = entity[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  const id = entity.id;
  return typeof id === 'string' && id.length > 0 ? id : 'Untitled';
}

/** Narrow an unknown value to JsonValue-compatible output (drops undefined). */
export function toJsonValue(value: unknown): JsonValue {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
