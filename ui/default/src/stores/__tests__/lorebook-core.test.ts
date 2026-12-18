import { describe, expect, it } from 'vitest';
import type { EntryRecord } from '../../contracts/wire.generated';
import {
  missingEntryIds,
  removeLorebookEntries,
  removeLorebookEntry,
  reorderEntryIdsForMove,
  replaceLorebookEntry,
  sortLorebookEntries,
  uniqueIds,
  upsertLorebookEntry,
} from '../lorebook-core';

function makeEntry(id: string, position = 0): EntryRecord {
  return {
    id,
    book_id: 'book:1',
    key: id,
    position,
    spec: { enabled: true, description: `text ${id}` },
    revision: 1,
    created_at: 1_000,
    updated_at: 1_000,
  };
}

describe('lorebook entry sorting', () => {
  it('sorts by position asc then id asc without mutating input', () => {
    const input = [makeEntry('c', 2), makeEntry('b'), makeEntry('a'), makeEntry('z', 2), makeEntry('d', -1)];
    const sorted = sortLorebookEntries(input);
    expect(sorted.map((entry) => entry.id)).toEqual(['d', 'a', 'b', 'c', 'z']);
    expect(input.map((entry) => entry.id)).toEqual(['c', 'b', 'a', 'z', 'd']);
  });
});

describe('lorebook cache updates', () => {
  const a = makeEntry('a', 1);
  const b = makeEntry('b', 2);
  const c = makeEntry('c');

  it('upsert adds new entries and replaces existing ones in sorted order', () => {
    const start = [a, b];
    const added = upsertLorebookEntry(start, makeEntry('a2', 1));
    expect(added.map((entry) => entry.id)).toEqual(['a', 'a2', 'b']);
    const replaced = upsertLorebookEntry([a, b], {
      ...b,
      position: 0,
      spec: { enabled: false, description: 'updated' },
    });
    expect(replaced.map((entry) => entry.id)).toEqual(['b', 'a']);
    expect(replaced[0]?.spec).toEqual({ enabled: false, description: 'updated' });
    expect(start).toHaveLength(2);
  });

  it('replace updates only existing ids; insert requires upsert', () => {
    const replaced = replaceLorebookEntry([a, b], { ...a, spec: { enabled: false, description: 'edited' } });
    expect((replaced.find((entry) => entry.id === 'a')?.spec as { description?: string })?.description).toBe(
      'edited',
    );
    expect(replaceLorebookEntry([a, b], c).map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('removes single and multiple entries', () => {
    expect(removeLorebookEntry([a, b, c], 'b').map((entry) => entry.id)).toEqual(['a', 'c']);
    expect(removeLorebookEntries([a, b, c], ['a', 'c']).map((entry) => entry.id)).toEqual(['b']);
  });

  it('builds a complete entry id permutation for up/down moves and null at bounds', () => {
    const entries = [makeEntry('a'), makeEntry('b'), makeEntry('c')];
    expect(reorderEntryIdsForMove(entries, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(reorderEntryIdsForMove(entries, 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(reorderEntryIdsForMove(entries, 'a', -1)).toBeNull();
    expect(reorderEntryIdsForMove(entries, 'c', 1)).toBeNull();
    expect(reorderEntryIdsForMove(entries, 'missing', 1)).toBeNull();
    expect(entries.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
  });

  it('computes missing ids and deduplicates requested ids', () => {
    expect(missingEntryIds(['a', 'b', 'c'], ['a', 'c'])).toEqual(['b']);
    expect(missingEntryIds([], ['a'])).toEqual([]);
    expect(uniqueIds(['b', 'a', 'b', 'c', 'a'])).toEqual(['b', 'a', 'c']);
  });
});
