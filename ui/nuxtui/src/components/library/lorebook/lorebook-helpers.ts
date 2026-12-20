// Pure lorebook editor helpers: entry list filtering/ordering, unique default
// keys, complete-permutation reorder ids, toggle/save request bodies, and the
// shared entry draft value/adopt transforms (EntryEditor contract stays
// frozen; the host wraps it with the drafts store).
import type {
  Book,
  EntryRecord,
  LorebookEntryUpdateRequestStrict,
  LorebookUpdateRequestStrict,
} from '@/contracts/wire.generated';
import {
  buildEntryToggleUpdateBody,
  entryDescription,
  nextEntryPosition,
  readEntrySpecFlags,
} from '@/components/panels/lore-helpers';
import { entityDisplayName } from '@/shared/entities';
import {
  variantDefaults,
} from '@/composables/entry-form';
import type { EntryEditorOutput } from '@/composables/entry-form';
import { draftKey, sortEntryRecords } from '@/stores';
import type { DraftEcho } from '@/stores';

/** Maximum entries processed in one bulk-delete run (UI cap; retry the rest). */
export const BULK_DELETE_CAP = 50;

export const DEFAULT_ENTRY_KEY = 'Entry';
export const DEFAULT_NEW_ENTRY_DESCRIPTION = 'New entry';

export type EntryEnabledFilter = 'all' | 'enabled' | 'disabled';

export interface EntryDraftValue {
  key: string;
  spec: unknown;
  [extra: string]: unknown;
}

export function entryDraftKey(entryId: string): string {
  return draftKey('lorebook_entry', entryId);
}

export function entryLabel(entry: Pick<EntryRecord, 'key' | 'id'>): string {
  return entry.key || entry.id;
}

export function isEntryEnabled(entry: EntryRecord): boolean {
  return readEntrySpecFlags(entry.spec).enabled;
}

export function entryPreview(entry: EntryRecord): string {
  return entryDescription(entry).trim();
}

/** Unique default key for a new entry: `Entry`, `Entry 2`, `Entry 3`, ... */
export function uniqueEntryKey(entries: readonly EntryRecord[]): string {
  const taken = new Set(
    entries.map((entry) => entry.key.trim()).filter((key) => key.length > 0),
  );
  if (!taken.has(DEFAULT_ENTRY_KEY)) return DEFAULT_ENTRY_KEY;
  let n = 2;
  while (taken.has(`${DEFAULT_ENTRY_KEY} ${n}`)) n += 1;
  return `${DEFAULT_ENTRY_KEY} ${n}`;
}

/** New-entry default spec (variantDefaults('lorebook') with required description). */
export function defaultNewEntrySpec(key: string): ReturnType<typeof variantDefaults> {
  const spec = variantDefaults('lorebook', key);
  if (spec.description.trim().length === 0) spec.description = DEFAULT_NEW_ENTRY_DESCRIPTION;
  return spec;
}

export function nextLorebookEntryPosition(entries: readonly EntryRecord[]): number {
  return nextEntryPosition(entries);
}

/** Search + enabled filter over entries already sorted position/key/id. */
export function filterEntries(
  entries: readonly EntryRecord[],
  search: string,
  enabledFilter: EntryEnabledFilter,
): EntryRecord[] {
  const needle = search.trim().toLowerCase();
  return entries.filter((entry) => {
    const enabled = isEntryEnabled(entry);
    if (enabledFilter === 'enabled' && !enabled) return false;
    if (enabledFilter === 'disabled' && enabled) return false;
    if (needle.length === 0) return true;
    const haystack = `${entry.key} ${entry.id} ${entryPreview(entry)}`.toLowerCase();
    return needle.split(/\s+/).every((token) => haystack.includes(token));
  });
}

/**
 * Complete `entry_ids` permutation moving one entry up/down one slot across
 * ALL entries of the book (filters do not shrink the permutation). Null when
 * already at the boundary or the entry id is unknown.
 */
export function moveEntryIds(
  entries: readonly EntryRecord[],
  entryId: string,
  direction: 'up' | 'down',
): string[] | null {
  const ordered = sortEntryRecords(entries);
  const index = ordered.findIndex((entry) => entry.id === entryId);
  if (index < 0) return null;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= ordered.length) return null;
  const ids = ordered.map((entry) => entry.id);
  const moved = ids[index]!;
  ids[index] = ids[target]!;
  ids[target] = moved;
  return ids;
}

/** Full PUT body toggling enabled while preserving unknown spec keys and position. */
export function buildEntryToggleBody(
  entry: EntryRecord,
  enabled: boolean,
): LorebookEntryUpdateRequestStrict {
  return buildEntryToggleUpdateBody(entry, enabled) as LorebookEntryUpdateRequestStrict;
}

/** Full PUT body from an EntryEditor output with per-entry revision CAS. */
export function buildEntrySaveBody(
  output: EntryEditorOutput,
  expectedRevision: number,
): LorebookEntryUpdateRequestStrict {
  return {
    expected_revision: expectedRevision,
    key: output.key,
    spec: output.spec,
  };
}

export function draftValueFromEntry(entry: Pick<EntryRecord, 'key' | 'spec'>): EntryDraftValue {
  return { key: entry.key, spec: entry.spec };
}

export function draftEchoFromEntry(entry: Pick<EntryRecord, 'key' | 'spec' | 'revision'>): DraftEcho<EntryDraftValue> {
  return { value: draftValueFromEntry(entry), revision: entry.revision };
}

/** Adopt transform for conflict/server EntryRecord snapshots (null when not one). */
export function adoptEntryRecord(current: unknown): DraftEcho<EntryDraftValue> | null {
  if (!current || typeof current !== 'object' || Array.isArray(current)) return null;
  const record = current as { key?: unknown; spec?: unknown; revision?: unknown };
  if (typeof record.key !== 'string') return null;
  if (typeof record.revision !== 'number' || !Number.isFinite(record.revision)) return null;
  return {
    value: { key: record.key, spec: record.spec },
    revision: record.revision,
  };
}

export function bulkDeleteCapMessage(cap = BULK_DELETE_CAP): string {
  return `Select at most ${cap} entries per delete run.`;
}

// --- Book metadata draft (lorebook profile book update) --------------------

export interface BookDraftValue {
  name: string;
  created_by: string;
  created_date: string;
  version: string;
  tags: string[];
  [extra: string]: unknown;
}

export function bookDraftValueFromBook(book: Book): BookDraftValue {
  return {
    name: entityDisplayName(book),
    created_by: book.created_by ?? '',
    created_date: book.created_date ?? '',
    version: book.version ?? '',
    tags: [...(book.tags ?? [])],
  };
}

export function bookEchoFromBook(book: Book): DraftEcho<BookDraftValue> {
  return { value: bookDraftValueFromBook(book), revision: book.revision };
}

/** Adopt transform for conflict/server Book snapshots (null when not one). */
export function adoptBookRecord(current: unknown): DraftEcho<BookDraftValue> | null {
  if (!current || typeof current !== 'object' || Array.isArray(current)) return null;
  const record = current as { revision?: unknown; name?: unknown; display_name?: unknown };
  if (typeof record.revision !== 'number' || !Number.isFinite(record.revision)) return null;
  if (typeof record.name !== 'string' && typeof record.display_name !== 'string') return null;
  return bookEchoFromBook(current as Book);
}

export function bookNameError(value: Pick<BookDraftValue, 'name'>): string {
  return value.name.trim().length === 0 ? 'Name is required' : '';
}

/** Full PUT body for `PUT /lorebooks/{id}` (display name input; server canonicalizes). */
export function buildBookUpdateBody(
  value: BookDraftValue,
  expectedRevision: number,
): LorebookUpdateRequestStrict {
  return {
    expected_revision: expectedRevision,
    name: value.name.trim(),
    created_by: value.created_by.trim(),
    created_date: value.created_date.trim(),
    version: value.version.trim(),
    tags: [...value.tags],
  };
}
