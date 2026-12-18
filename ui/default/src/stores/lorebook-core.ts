import type { EntryRecord } from '../contracts/wire.generated';
import type { UiError } from './types';

// Pure lorebook entry cache helpers (sorting by `position` then id, upsert,
// remove, bulk failure calculation). No sync/store imports so tests run in Node.

export type LorebookEntry = EntryRecord;

export type LorebookBulkAction = 'enable' | 'disable' | 'delete';

export interface LorebookBulkProgress {
  bookId: string;
  action: LorebookBulkAction;
  done: number;
  total: number;
  running: boolean;
}

export interface LorebookBulkFailure {
  id: string;
  error: UiError | null;
}

export interface LorebookBulkResult {
  ok: boolean;
  bookId: string;
  action: LorebookBulkAction;
  total: number;
  succeeded: string[];
  failures: LorebookBulkFailure[];
  /** True when the input exceeded MAX_BULK and nothing ran. */
  overLimit: boolean;
}

/** Server list ordering: `position` asc then id asc. */
export function sortLorebookEntries(entries: readonly LorebookEntry[]): LorebookEntry[] {
  return [...entries].sort(
    (a, b) =>
      (a.position ?? 0) - (b.position ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Insert or replace an entry by id, keeping canonical sort order. */
export function upsertLorebookEntry(
  entries: readonly LorebookEntry[],
  entry: LorebookEntry,
): LorebookEntry[] {
  const next = entries.filter((item) => item.id !== entry.id);
  next.push(entry);
  return sortLorebookEntries(next);
}

/** Replace an entry by id only when present; returns original array otherwise. */
export function replaceLorebookEntry(
  entries: readonly LorebookEntry[],
  entry: LorebookEntry,
): LorebookEntry[] {
  if (!entries.some((item) => item.id === entry.id)) return [...entries];
  return sortLorebookEntries(entries.map((item) => (item.id === entry.id ? entry : item)));
}

export function removeLorebookEntry(
  entries: readonly LorebookEntry[],
  entryId: string,
): LorebookEntry[] {
  return entries.filter((item) => item.id !== entryId);
}

export function removeLorebookEntries(
  entries: readonly LorebookEntry[],
  entryIds: Iterable<string>,
): LorebookEntry[] {
  const remove = new Set(entryIds);
  return entries.filter((item) => !remove.has(item.id));
}

/**
 * Complete entry-id permutation moving one entry up (-1) or down (+1) in the
 * server-ordered list; null when the move would cross a bound or id is absent.
 */
export function reorderEntryIdsForMove(
  entries: readonly { id: string }[],
  entryId: string,
  dir: -1 | 1,
): string[] | null {
  const index = entries.findIndex((entry) => entry.id === entryId);
  if (index < 0) return null;
  const target = index + dir;
  if (target < 0 || target >= entries.length) return null;
  const ids = entries.map((entry) => entry.id);
  const moved = ids[index] as string;
  ids.splice(index, 1);
  ids.splice(target, 0, moved);
  return ids;
}

/** Requested ids that did not come back as updated/succeeded. */
export function missingEntryIds(
  requested: readonly string[],
  succeeded: Iterable<string>,
): string[] {
  const present = new Set(succeeded);
  return requested.filter((id) => !present.has(id));
}

/** Deduplicate ids preserving first-seen order. */
export function uniqueIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
