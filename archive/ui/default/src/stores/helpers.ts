import type { JsonObject, JsonValue } from '../contracts/common';
import type { UiError } from './types';

// Pure helpers shared by stores and pure `*-core` modules. No sync/Dexie/DOM
// imports here so unit tests can exercise the logic in Node.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPlainJsonObject(value: unknown): value is JsonObject {
  return isRecord(value);
}

/** Deep clone JSON-compatible data (structuredClone with a JSON fallback). */
export function cloneValue<T>(value: T): T {
  if (value === undefined || value === null) return value;
  const sc = (globalThis as { structuredClone?: <V>(input: V) => V }).structuredClone;
  if (typeof sc === 'function') {
    try {
      return sc(value);
    } catch {
      // Fall through to JSON clone for non-cloneable values.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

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
    if (typeof source.network === 'boolean') out.network = source.network;
    if ('current' in source) out.current = source.current;
    if ('details' in source) out.details = source.details;
    return out;
  }
  return { message: String(error), code: 'error' };
}

const CONFLICT_CODES = new Set([
  'conflict',
  'ui_state_conflict',
  'idempotency_conflict',
  'busy',
]);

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

/** Random id/token for client intent ids (crypto.randomUUID when available). */
export function randomId(prefix = 'id'): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const raw = c?.randomUUID
    ? c.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}:${raw}`;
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
