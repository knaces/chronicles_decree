// The sparse-tab value the Images and History channels share
// (ui-remaining-surfaces.md 13 P5.5 D-5a-6, contract rows 12-13). A sparse tab
// owns override keys only: `values` are the keys this chat sets, `clear` names
// the keys Save returns to the inherited value. Inheritance is an explicit
// reset, never a blank or a zero (C-8), and one key never appears in both lists.
//
// These helpers are pure so a tab and its channel cannot disagree about what
// "changed" means: the tab renders `values[key] ?? inherited`, writes one whole
// value through `draft.setValue(channel, "", next)`, and the writer projects
// `values + clear` onto the one PATCH body. A value equal to the inherited one
// is still an override (the server's layering, not the client, decides what an
// inherited value is); only reset removes a key.

export interface SparseValue {
  /** Override keys this chat sets; absent keys inherit. */
  values: Record<string, unknown>;
  /** Keys Save returns to the inherited value. */
  clear: string[];
}

/** The record guard the session blocks and the tab read share. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasKey(values: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, key);
}

/**
 * The stored override layer projected onto the keys one tab owns. Keys the tab
 * does not control (for example `image_focus_instructions`) never reach the
 * draft, and a stored blank string is the chat layer's "no append" (the server
 * ignores it), so it is not an override the tab should show as set.
 */
export function sparseFrom(raw: unknown, keys: readonly string[]): SparseValue {
  const source = asRecord(raw);
  const values: Record<string, unknown> = {};
  if (source !== null) {
    for (const key of keys) {
      if (!hasKey(source, key)) continue;
      const value = source[key];
      if (value === undefined || value === null) continue;
      if (typeof value === "string" && value.trim() === "") continue;
      values[key] = value;
    }
  }
  return { values, clear: [] };
}

/** True when this chat sets the key (and has not reset it yet). */
export function isOverridden(value: SparseValue, key: string): boolean {
  return hasKey(value.values, key);
}

/**
 * One field edit. A blank string (or `undefined`) is never an override: it
 * resets only a key that was set, so typing and then clearing a field leaves the
 * draft untouched instead of queueing an empty override. The returned object is
 * the same reference when nothing moved, so a caller can skip the write.
 */
export function setOverride(
  value: SparseValue,
  key: string,
  next: unknown,
): SparseValue {
  if (next === undefined || (typeof next === "string" && next.trim() === "")) {
    return isOverridden(value, key) ? resetOverride(value, key) : value;
  }
  const values = { ...value.values, [key]: next };
  const clear = value.clear.filter((entry) => entry !== key);
  return { values, clear };
}

/** Per-field reset: drop the value and name the key in `clear`. */
export function resetOverride(value: SparseValue, key: string): SparseValue {
  if (!isOverridden(value, key)) return value;
  const values = { ...value.values };
  delete values[key];
  const clear = value.clear.includes(key) ? value.clear : [...value.clear, key];
  return { values, clear };
}

/** Reset all: every key the tab owns goes into `clear`, nothing is sent as a value. */
export function resetAllOverrides(keys: readonly string[]): SparseValue {
  return { values: {}, clear: [...keys] };
}

/**
 * The block a writer sends: `{...values, clear}`. `null` means there is nothing
 * to send (no override and nothing to clear), so a save never issues a no-op
 * request. `clear` is omitted when empty, matching the legacy payload shape.
 */
export function sparsePayload(value: SparseValue): Record<string, unknown> | null {
  const payload: Record<string, unknown> = { ...value.values };
  if (value.clear.length > 0) payload.clear = [...value.clear];
  return Object.keys(payload).length === 0 ? null : payload;
}

/** True when the tab has nothing to save (all inherited). */
export function sparseIsEmpty(value: SparseValue): boolean {
  return Object.keys(value.values).length === 0 && value.clear.length === 0;
}
