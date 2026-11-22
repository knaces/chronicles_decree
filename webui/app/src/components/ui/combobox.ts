import { matchesSearch, type SearchField } from "../../state/search";

// Shared combobox mechanics for ui-select and ui-multiselect. The views keep
// their own trigger/input; filtering, active-index movement, and the anchored
// menu geometry live here.

export interface ComboboxItem {
  disabled?: boolean;
}

/** Reads `disabled` from object-like items; strings/numbers are enabled. */
export function isDisabledComboboxItem(item: unknown): boolean {
  return typeof item === "object" && item !== null && Boolean((item as ComboboxItem).disabled);
}

export interface MenuPosition {
  left: number;
  width: number;
  top: number | null;
  bottom: number | null;
  maxHeight: number;
}

/** Filters items by any of the fields the caller marks as searchable. */
export function filterCombobox<T>(
  items: readonly T[],
  query: string,
  fields: (item: T) => readonly SearchField[],
): T[] {
  return items.filter((item) => matchesSearch(fields(item), query));
}

/** First selectable index, or -1 when every item is disabled. */
export function firstEnabledIndex<T>(
  items: readonly T[],
  disabled: (item: T) => boolean = isDisabledComboboxItem,
): number {
  return items.findIndex((item) => !disabled(item));
}

/** Last selectable index, or -1 when every item is disabled. */
export function lastEnabledIndex<T>(
  items: readonly T[],
  disabled: (item: T) => boolean = isDisabledComboboxItem,
): number {
  for (let index = items.length - 1; index >= 0; index--) {
    if (!disabled(items[index])) return index;
  }
  return -1;
}

/** Moves an active index by delta, wrapping and skipping disabled items. */
export function moveComboboxActive<T>(
  items: readonly T[],
  active: number,
  delta: number,
  disabled: (item: T) => boolean = isDisabledComboboxItem,
): number {
  if (items.length === 0) return -1;
  let index = active;
  for (let step = 0; step < items.length; step++) {
    index = (index + delta + items.length) % items.length;
    if (!disabled(items[index])) return index;
  }
  return -1;
}

/** Keys that open a closed combobox. */
export function isComboboxOpenKey(key: string): boolean {
  return key === "Enter" || key === " " || key === "ArrowDown" || key === "ArrowUp";
}

export interface MenuMeasureOptions {
  desired: number;
  searchable: boolean;
  minWidth: number;
  margin?: number;
}

/** Places a fixed-position menu above or below its trigger. */
export function measureComboboxMenu(
  control: HTMLElement,
  opts: MenuMeasureOptions,
): MenuPosition {
  const rect = control.getBoundingClientRect();
  const margin = opts.margin ?? 8;
  const desired = Math.max(120, opts.desired || 300);
  const spaceBelow = window.innerHeight - rect.bottom - margin;
  const spaceAbove = rect.top - margin;
  const openUp = spaceBelow < Math.min(desired, 180) && spaceAbove > spaceBelow;
  // Reserve room for the search box so the whole panel stays on screen.
  const chrome = opts.searchable ? 38 : 0;
  const available = Math.max(96, openUp ? spaceAbove : spaceBelow);
  const maxHeight = Math.max(60, Math.min(desired, available) - chrome);
  const width = Math.max(160, rect.width || 0, opts.minWidth || 0);
  return {
    left: Math.max(margin, Math.min(rect.left || 0, window.innerWidth - width - margin)),
    width,
    top: openUp ? null : Math.max(margin, rect.bottom + 2),
    bottom: openUp ? Math.max(margin, window.innerHeight - rect.top + 2) : null,
    maxHeight,
  };
}

export function sameMenuPosition(a: MenuPosition, b: MenuPosition): boolean {
  return (
    a.left === b.left &&
    a.width === b.width &&
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.maxHeight === b.maxHeight
  );
}
