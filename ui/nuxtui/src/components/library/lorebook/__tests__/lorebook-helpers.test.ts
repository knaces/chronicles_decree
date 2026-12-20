import { describe, expect, it } from 'vitest';
import type { Book, EntryRecord } from '@/contracts/wire.generated';
import { variantDefaults } from '@/composables/entry-form';
import {
  BULK_DELETE_CAP,
  adoptBookRecord,
  adoptEntryRecord,
  bookDraftValueFromBook,
  bookEchoFromBook,
  bookNameError,
  buildBookUpdateBody,
  buildEntrySaveBody,
  buildEntryToggleBody,
  bulkDeleteCapMessage,
  defaultNewEntrySpec,
  draftEchoFromEntry,
  entryDraftKey,
  entryLabel,
  entryPreview,
  filterEntries,
  isEntryEnabled,
  moveEntryIds,
  nextLorebookEntryPosition,
  uniqueEntryKey,
} from '../lorebook-helpers';

function entry(
  id: string,
  key: string,
  position: number,
  revision = 1,
  spec: Record<string, unknown> = {},
): EntryRecord {
  return {
    book_id: 'b1',
    created_at: 1,
    id,
    key,
    position,
    revision,
    spec: {
      ...variantDefaults('lorebook', key),
      description: `${key} description`,
      ...spec,
    },
    updated_at: 1,
  };
}

describe('lorebook helpers', () => {
  it('computes unique default keys starting from Entry', () => {
    expect(uniqueEntryKey([])).toBe('Entry');
    expect(uniqueEntryKey([entry('e1', 'Entry', 0)])).toBe('Entry 2');
    expect(
      uniqueEntryKey([entry('e1', 'Entry', 0), entry('e2', 'Entry 2', 1)]),
    ).toBe('Entry 3');
    expect(uniqueEntryKey([entry('e1', 'Other', 0)])).toBe('Entry');
  });

  it('builds new-entry defaults with a non-blank description and next position', () => {
    const spec = defaultNewEntrySpec('Entry');
    expect(spec.description.trim().length).toBeGreaterThan(0);
    expect(spec.enabled).toBe(true);
    expect(spec.turn_type).toBe('user');
    expect(nextLorebookEntryPosition([])).toBe(0);
    expect(
      nextLorebookEntryPosition([entry('e1', 'A', 0), entry('e2', 'B', 5)]),
    ).toBe(6);
  });

  it('filters entries by search and enabled state while preserving order', () => {
    const entries = [
      entry('e1', 'Alpha', 0, 1, { description: 'First clue', enabled: true }),
      entry('e2', 'Beta', 1, 1, { description: 'Hidden secret', enabled: false }),
      entry('e3', 'Gamma', 2, 1, { description: 'Another clue', enabled: true }),
    ];
    expect(filterEntries(entries, '', 'all').map((e) => e.id)).toEqual(['e1', 'e2', 'e3']);
    expect(filterEntries(entries, '', 'enabled').map((e) => e.id)).toEqual(['e1', 'e3']);
    expect(filterEntries(entries, '', 'disabled').map((e) => e.id)).toEqual(['e2']);
    expect(filterEntries(entries, 'clue', 'all').map((e) => e.id)).toEqual(['e1', 'e3']);
    expect(filterEntries(entries, 'beta secret', 'all').map((e) => e.id)).toEqual(['e2']);
    expect(isEntryEnabled(entries[1]!)).toBe(false);
    expect(entryPreview(entries[0]!)).toBe('First clue');
    expect(entryLabel(entries[0]!)).toBe('Alpha');
  });

  it('builds complete permutation ids moving one entry up or down', () => {
    const entries = [
      entry('e3', 'C', 2),
      entry('e1', 'A', 0),
      entry('e2', 'B', 1),
    ];
    expect(moveEntryIds(entries, 'e1', 'up')).toBeNull();
    expect(moveEntryIds(entries, 'e3', 'down')).toBeNull();
    expect(moveEntryIds(entries, 'missing', 'up')).toBeNull();
    expect(moveEntryIds(entries, 'e2', 'up')).toEqual(['e2', 'e1', 'e3']);
    expect(moveEntryIds(entries, 'e2', 'down')).toEqual(['e1', 'e3', 'e2']);
    // Permutation covers every entry regardless of any consumer filter.
    expect(moveEntryIds(entries, 'e1', 'down')).toEqual(['e2', 'e1', 'e3']);
  });

  it('builds toggle/save bodies preserving unknown spec keys and revision CAS', () => {
    const target = entry('e1', 'Alpha', 4, 7, {
      enabled: true,
      custom_field: { nested: true },
    });
    const toggle = buildEntryToggleBody(target, false);
    expect(toggle.expected_revision).toBe(7);
    expect(toggle.key).toBe('Alpha');
    expect(toggle.position).toBe(4);
    expect((toggle.spec as Record<string, unknown>).enabled).toBe(false);
    expect((toggle.spec as Record<string, unknown>).custom_field).toEqual({ nested: true });
    expect((target.spec as Record<string, unknown>).enabled).toBe(true);

    const save = buildEntrySaveBody(
      { key: ' Alpha Edited ', spec: variantDefaults('lorebook', 'Alpha Edited') },
      9,
    );
    expect(save).toEqual({
      expected_revision: 9,
      key: ' Alpha Edited ',
      spec: variantDefaults('lorebook', 'Alpha Edited'),
    });
  });

  it('maps server EntryRecord snapshots into draft values and echoes', () => {
    const record = entry('e1', 'Alpha', 2, 5, { description: 'Server copy' });
    expect(draftEchoFromEntry(record)).toEqual({
      value: { key: 'Alpha', spec: record.spec },
      revision: 5,
    });
    expect(adoptEntryRecord(record)).toEqual({
      value: { key: 'Alpha', spec: record.spec },
      revision: 5,
    });
    expect(adoptEntryRecord({ key: 'Missing rev', spec: {} })).toBeNull();
    expect(adoptEntryRecord(null)).toBeNull();
    expect(adoptEntryRecord({ revision: 3 })).toBeNull();
  });

  it('names entry drafts and caps bulk delete runs', () => {
    expect(entryDraftKey('e1')).toBe('lorebook_entry:e1');
    expect(BULK_DELETE_CAP).toBe(50);
    expect(bulkDeleteCapMessage()).toContain('50');
    expect(bulkDeleteCapMessage(3)).toBe('Select at most 3 entries per delete run.');
  });

  it('maps Book metadata draft values, strict update bodies, and conflict snapshots', () => {
    const book: Book = {
      id: 'b1',
      name: '20260101_Lore One',
      display_name: 'Lore One',
      created_date: '2026-01-01',
      created_by: 'admin',
      version: '1.0',
      tags: ['alpha'],
      home: 'user',
      created_at: 1,
      updated_at: 1,
      revision: 4,
    };
    expect(bookDraftValueFromBook(book)).toEqual({
      name: 'Lore One',
      created_by: 'admin',
      created_date: '2026-01-01',
      version: '1.0',
      tags: ['alpha'],
    });
    expect(bookEchoFromBook(book)).toEqual({
      value: bookDraftValueFromBook(book),
      revision: 4,
    });
    expect(adoptBookRecord(book)).toEqual(bookEchoFromBook(book));
    expect(adoptBookRecord({ name: 'No revision' })).toBeNull();
    expect(adoptBookRecord(null)).toBeNull();
    expect(bookNameError({ name: '   ' })).toBe('Name is required');
    expect(bookNameError({ name: 'Renamed' })).toBe('');
    expect(
      buildBookUpdateBody(
        { name: ' Renamed ', created_by: ' editor ', created_date: ' 2026-02-02 ', version: ' 2.0 ', tags: ['x'] },
        4,
      ),
    ).toEqual({
      expected_revision: 4,
      name: 'Renamed',
      created_by: 'editor',
      created_date: '2026-02-02',
      version: '2.0',
      tags: ['x'],
    });
  });
});
