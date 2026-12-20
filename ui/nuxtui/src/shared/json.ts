import type { JsonObject } from '../contracts/common';

// Pure JSON helpers shared by stores, sync, and components. No sync/Dexie/DOM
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
