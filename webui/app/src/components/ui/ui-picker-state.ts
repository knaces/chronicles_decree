import { filterCombobox } from "./ui-combobox";
import type { PickerOptionAction } from "./ui-picker-option";

// Picker data and query state: key identity, item normalization, catalog
// filtering, and the prop-to-live-value sync rules. Rendering and keyboard
// handling live in ui-picker-menu.ts and ui-picker-keys.ts.

export type PickerKey = string | number;

export interface PickerOption {
  key: PickerKey;
  label: string;
  /** Secondary line under the label (single trigger shows only the label). */
  meta?: string;
  /** Extra words the search box matches besides label/meta. */
  keywords?: string[];
  /** Optional fixed-size image shown left of the label. */
  icon?: string;
  iconAlt?: string;
  /** Small right-aligned tag (e.g. a count). */
  badge?: string;
  /** Per-row tooltip (falls back to no tooltip). */
  tooltip?: string;
  /** Per-row actions; their clicks do not select the row. */
  actions?: PickerOptionAction[];
  disabled?: boolean;
}

/** Strings are shorthand for `{ key: value, label: value }`. */
export type PickerItem = PickerOption | string;

export interface PickerChangeDetail {
  key: PickerKey;
  option?: PickerOption;
  /** True when the key came from the create input, not a catalog option. */
  custom?: boolean;
}

export function samePickerKey(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a) === String(b);
}

export function samePickerKeyList(
  a: readonly PickerKey[],
  b: readonly PickerKey[],
): boolean {
  return a.length === b.length && a.every((key, index) => samePickerKey(key, b[index]));
}

export function normalizePickerKeys(
  list: readonly (PickerKey | null | undefined)[] | null | undefined,
): PickerKey[] {
  const seen = new Set<string>();
  const out: PickerKey[] = [];
  for (const raw of list ?? []) {
    if (raw === null || raw === undefined) continue;
    const key = typeof raw === "string" ? raw.trim() : raw;
    if (typeof key === "string" && !key) continue;
    const identity = String(key).toLowerCase();
    if (seen.has(identity)) continue;
    seen.add(identity);
    out.push(key);
  }
  return out;
}

export function normalizePickerItems(
  list: readonly PickerItem[] | null | undefined,
): PickerOption[] {
  return (list ?? []).map((item) =>
    typeof item === "string" ? { key: item, label: item } : item,
  );
}

/** Catalog options; multiple mode also drops case-insensitive key duplicates. */
export function pickerAllItems(
  items: readonly PickerItem[] | null | undefined,
  multiple: boolean,
): PickerOption[] {
  const normalized = normalizePickerItems(items);
  if (!multiple) return normalized;
  const seen = new Set<string>();
  const out: PickerOption[] = [];
  for (const option of normalized) {
    const identity = String(option.key).toLowerCase();
    if (seen.has(identity)) continue;
    seen.add(identity);
    out.push(option);
  }
  return out;
}

export function pickerSelectedOption(
  options: readonly PickerOption[],
  value: PickerKey | null | undefined,
): PickerOption | null {
  return options.find((option) => samePickerKey(option.key, value)) ?? null;
}

/** Label shown by the editable/single trigger for a value. */
export function pickerCustomLabel(
  options: readonly PickerOption[],
  value: PickerKey | null | undefined,
): string {
  const selected = pickerSelectedOption(options, value);
  if (selected) return selected.label;
  return value === null || value === undefined ? "" : String(value);
}

function pickerSearchFields(option: PickerOption): (string | number | undefined)[] {
  return [option.label, option.meta, String(option.key), ...(option.keywords ?? [])];
}

/** Filters catalog options by label, meta, key, and keywords. */
export function pickerFilteredOptions(
  options: readonly PickerOption[],
  query: string,
): PickerOption[] {
  return filterCombobox(options, query, pickerSearchFields);
}

/** Multiple-mode suggestions: drop chosen keys, filter, then cap the menu. */
export function pickerSuggestions(
  options: readonly PickerOption[],
  values: readonly PickerKey[],
  query: string,
): PickerOption[] {
  const chosen = new Set(values.map((key) => String(key).toLowerCase()));
  const available = options.filter(
    (option) => !chosen.has(String(option.key).toLowerCase()),
  );
  return pickerFilteredOptions(available, query).slice(0, 80);
}

export interface PickerValuesSync {
  /** The normalized incoming prop, remembered to detect real prop changes. */
  lastProp: PickerKey[];
  values: PickerKey[];
  /** True when the live values should be replaced from the prop. */
  changed: boolean;
}

/**
 * Multiple-mode seed rule: only a genuinely new `values` prop replaces live
 * chips; re-renders with the same prop leave user-added values intact.
 */
export function syncPickerValues(
  incoming: readonly (PickerKey | null | undefined)[] | null | undefined,
  lastProp: readonly PickerKey[],
  current: readonly PickerKey[],
): PickerValuesSync {
  const next = normalizePickerKeys(incoming);
  const sameAsLastProp = samePickerKeyList(next, lastProp);
  const changed = !sameAsLastProp && !samePickerKeyList(next, current);
  return {
    lastProp: next,
    values: changed ? next : [...current],
    changed,
  };
}

/** Splits create-mode text on commas into normalized keys. */
export function splitPickerText(text: string): PickerKey[] {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export interface PickerEmptyState {
  multiple: boolean;
  create: boolean;
  query: string;
  totalItems: number;
  emptyText: string;
  noResultsText: string;
}

export function pickerEmptyMessage(state: PickerEmptyState): string {
  const hasQuery = Boolean(state.query.trim());
  if (state.multiple) {
    if (hasQuery) {
      return state.create ? "press Enter to add" : state.noResultsText;
    }
    return state.totalItems > 0 ? state.noResultsText : state.emptyText;
  }
  return state.totalItems > 0 ? state.noResultsText : state.emptyText;
}
