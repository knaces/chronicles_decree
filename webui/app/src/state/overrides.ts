// Sparse chat-override draft state shared by the history and images panels.
//
// A screen holds one immutable controller in a reactive property; every edit
// returns a new controller, so Lit re-renders without extra bookkeeping. It
// tracks four layers:
//
//   draft      effective config with local edits applied
//   inherited  the pre-chat layer (shown as "Default: …")
//   overrides  the stored chat patch (what is already overridden)
//   patch/clear pending save payload (touched fields + fields to clear)
//
// The accessors own the config shape: history is flat and normalizes on set;
// images nest the auto block, so its accessor reads/writes `auto.{{key}}`.

export interface FieldAccess<T, K extends string> {
  get(config: T, key: K): unknown;
  set(config: T, key: K, value: unknown): T;
}

export class SparseOverrides<T, P extends object, K extends keyof P & string> {
  constructor(
    private readonly access: FieldAccess<T, K>,
    readonly keys: readonly K[],
    readonly draft: T,
    readonly inherited: T,
    readonly overrides: Partial<P> = {},
    readonly patch: Partial<Record<K, unknown>> = {},
    readonly clear: ReadonlySet<K> = new Set(),
  ) {}

  static from<T, P extends object, K extends keyof P & string>(
    access: FieldAccess<T, K>,
    keys: readonly K[],
    effective: T,
    inherited: T | undefined,
    overrides: Partial<P> | undefined,
  ): SparseOverrides<T, P, K> {
    return new SparseOverrides(access, keys, effective, inherited ?? effective, overrides ?? {});
  }

  get(key: K): unknown {
    return this.access.get(this.draft, key);
  }

  inheritedValue(key: K): unknown {
    return this.access.get(this.inherited, key);
  }

  /** True when the stored chat patch or a pending edit sets this field. */
  isOverridden(key: K): boolean {
    if (this.clear.has(key)) return false;
    return (
      Object.prototype.hasOwnProperty.call(this.patch, key) ||
      Object.prototype.hasOwnProperty.call(this.overrides, key)
    );
  }

  withValue(key: K, value: unknown): SparseOverrides<T, P, K> {
    const draft = this.access.set(this.draft, key, value);
    // Persist the normalized value (the history accessor clamps).
    const patch = { ...this.patch, [key]: this.access.get(draft, key) };
    const clear = new Set(this.clear);
    clear.delete(key);
    return new SparseOverrides(
      this.access, this.keys, draft, this.inherited, this.overrides, patch, clear,
    );
  }

  withReset(key: K): SparseOverrides<T, P, K> {
    const draft = this.access.set(this.draft, key, this.inheritedValue(key));
    const patch = { ...this.patch };
    delete patch[key];
    return new SparseOverrides(
      this.access,
      this.keys,
      draft,
      this.inherited,
      this.overrides,
      patch,
      new Set([...this.clear, key]),
    );
  }

  get dirty(): boolean {
    return Object.keys(this.patch).length > 0 || this.clear.size > 0;
  }

  /** Pending save payload, or null when nothing changed. */
  payload(): Partial<P> | null {
    if (!this.dirty) return null;
    const out: Record<string, unknown> = { ...this.patch };
    if (this.clear.size) out.clear = [...this.clear];
    return out as unknown as Partial<P>;
  }

  /** "Reset all" request: clear every overridable key. */
  resetAllPayload(): Partial<P> {
    return { clear: [...this.keys] } as unknown as Partial<P>;
  }
}

/** One text-backed override field. A blank value clears the key. */
export interface SparseField {
  key: string;
  value: unknown;
  blank?: (value: unknown) => boolean;
  encode?: (value: unknown) => unknown;
}

/** One settings-section save payload built from a field list. */
export interface SparseSection {
  [key: string]: unknown;
  clear: string[];
}

/** Builds a section save payload from one field list, so patch and clear
 * cannot drift apart. Blank fields clear; the rest are encoded. */
export function sparseFields(fields: readonly SparseField[]): SparseSection {
  const out: SparseSection = { clear: [] };
  for (const field of fields) {
    const blank = field.blank ? field.blank(field.value) : field.value === "";
    if (blank) {
      out.clear.push(field.key);
      continue;
    }
    out[field.key] = field.encode ? field.encode(field.value) : field.value;
  }
  return out;
}

/** Reset payload for the same field list: every key cleared, nothing patched. */
export function clearFields(fields: readonly Pick<SparseField, "key">[]): { clear: string[] } {
  return { clear: fields.map((field) => field.key) };
}
