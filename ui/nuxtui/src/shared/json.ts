import type { JsonObject } from '../contracts/common';

// Pure JSON helpers shared by stores, sync, and components. No sync/Dexie/DOM
// imports here so unit tests can exercise the logic in Node.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPlainJsonObject(value: unknown): value is JsonObject {
  return isRecord(value);
}

/** Equal JSON, where a missing value equals an empty one (servers leave empty fields out). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (isEmptyJson(a) || isEmptyJson(b)) return isEmptyJson(a) && isEmptyJson(b);
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((entry, index) => sameJson(entry, b[index]));
  }
  if (!isRecord(a) || !isRecord(b)) return a === b;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => sameJson(a[key], b[key]));
}

function isEmptyJson(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  return isRecord(value) && Object.values(value).every(isEmptyJson);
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
