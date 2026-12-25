import { describe, expect, it } from 'vitest';
import { normalizeLoreSpec, variantDefaults } from '@/composables/entry-form';
import type { LoreSpecValue } from '@/composables/entry-form';
import type {
  ChatLorebook,
  ChatLorebookEntry,
  StarredNote,
} from '@/contracts/wire.generated';
import {
  buildEntryCreateBody,
  browsableBooks,
  buildEntryToggleUpdateBody,
  buildEntryTransientBody,
  buildEntryUpdateBody,
  buildStarredCommentPatch,
  buildStarredEnabledPatch,
  buildStarredMovePatch,
  entryDescription,
  entryLabels,
  entrySpecFlags,
  filterBookEntries,
  findChatEntryForNote,
  findEntry,
  isQuickNote,
  nextEntryPosition,
  noteDifferences,
  noteIdsAfterMove,
  readEntrySpecFlags,
  sortBookEntries,
  sortStarredNotes,
  starredNoteFor,
} from '../lore-helpers';

function makeNote(overrides: Partial<StarredNote> = {}): StarredNote {
  return {
    id: 'n1',
    entry_id: 'e1',
    lorebook_id: 'b1',
    book_scope: 'chat',
    title: 'Note',
    text: 'Body',
    comment: '',
    enabled: true,
    missing: false,
    position: 0,
    revision: 1,
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<ChatLorebookEntry> = {}): ChatLorebookEntry {
  return {
    id: 'e1',
    book_id: 'b1',
    key: 'Entry',
    position: 0,
    revision: 1,
    spec: { ...variantDefaults('lorebook'), description: 'Desc' },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

function makeBook(overrides: Partial<ChatLorebook> = {}): ChatLorebook {
  return {
    id: 'b1',
    name: 'Book',
    revision: 1,
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

describe('lore-helpers', () => {
  it('sorts starred notes by (position, id) without mutating the input', () => {
    const notes = [
      makeNote({ id: 'n3', position: 2 }),
      makeNote({ id: 'n2', position: 0 }),
      makeNote({ id: 'n1', position: 0 }),
      makeNote({ id: 'n4', position: 1 }),
    ];
    expect(sortStarredNotes(notes).map((note) => note.id)).toEqual(['n1', 'n2', 'n4', 'n3']);
    expect(notes.map((note) => note.id)).toEqual(['n3', 'n2', 'n1', 'n4']);
  });

  it('filters entries to one book and sorts by (position, id)', () => {
    const entries = [
      makeEntry({ id: 'e3', book_id: 'b1', position: 2 }),
      makeEntry({ id: 'e2', book_id: 'b1', position: 0 }),
      makeEntry({ id: 'e1', book_id: 'b1', position: 0 }),
      makeEntry({ id: 'other', book_id: 'b2', position: 0 }),
    ];
    expect(sortBookEntries(entries, 'b1').map((entry) => entry.id)).toEqual(['e1', 'e2', 'e3']);
    expect(entries.map((entry) => entry.id)).toEqual(['e3', 'e2', 'e1', 'other']);
  });

  it('computes the next entry position from existing positions', () => {
    expect(nextEntryPosition([])).toBe(0);
    expect(
      nextEntryPosition([
        makeEntry({ id: 'e1', position: 0 }),
        makeEntry({ id: 'e2', position: 2 }),
      ]),
    ).toBe(3);
  });

  it('builds the note patches with the revision it read', () => {
    const note = makeNote({ id: 'n9', revision: 7, comment: 'Old' });
    expect(buildStarredEnabledPatch(note, false)).toEqual({ expected_revision: 7, enabled: false });
    expect(buildStarredMovePatch(note, 'b2')).toEqual({ expected_revision: 7, to_lorebook: 'b2' });
    expect(buildStarredCommentPatch(note, '  New comment  ')).toEqual({
      expected_revision: 7,
      comment: 'New comment',
    });
  });

  it('places a note before another or last, and returns null when that changes nothing', () => {
    const notes = [
      makeNote({ id: 'n3', position: 2 }),
      makeNote({ id: 'n1', position: 0 }),
      makeNote({ id: 'n2', position: 1 }),
    ];
    expect(noteIdsAfterMove(notes, 'n3', 'n1')).toEqual(['n3', 'n1', 'n2']);
    expect(noteIdsAfterMove(notes, 'n1', null)).toEqual(['n2', 'n3', 'n1']);
    expect(noteIdsAfterMove(notes, 'n1', 'n3')).toEqual(['n2', 'n1', 'n3']);
    expect(noteIdsAfterMove(notes, 'n1', 'n2')).toBeNull();
    expect(noteIdsAfterMove(notes, 'n3', null)).toBeNull();
    expect(noteIdsAfterMove(notes, 'gone', 'n1')).toBeNull();
    expect(noteIdsAfterMove(notes, 'n1', 'gone')).toBeNull();
  });

  it('reads spec flags safely from unknown JSON with server enabled default', () => {
    expect(readEntrySpecFlags(null)).toEqual({ transient: false, ignoreBudget: false, enabled: true });
    expect(readEntrySpecFlags('nope')).toEqual({
      transient: false,
      ignoreBudget: false,
      enabled: true,
    });
    expect(readEntrySpecFlags({ transient: true, ignore_budget: true, enabled: false })).toEqual({
      transient: true,
      ignoreBudget: true,
      enabled: false,
    });
    expect(entrySpecFlags(makeEntry({ spec: { ignore_budget: true } }))).toEqual({
      transient: false,
      ignoreBudget: true,
      enabled: true,
    });
  });

  it('builds the entry toggle update body with a normalized spec preserving unknown keys', () => {
    const spec = {
      ...variantDefaults('lorebook'),
      description: 'Desc',
      enabled: true,
      unknown_top: 'keep',
      nested: { alpha: 1, beta: 'x' },
    };
    const entry = makeEntry({ id: 'e1', book_id: 'b1', key: 'Entry', position: 4, revision: 9, spec });
    const body = buildEntryToggleUpdateBody(entry, false);
    const expectedSpec = normalizeLoreSpec({ ...spec, enabled: false }, 'lorebook', 'Entry');
    expect(body).toEqual({
      expected_revision: 9,
      key: 'Entry',
      position: 4,
      spec: expectedSpec,
    });
    expect((body.spec as LoreSpecValue).enabled).toBe(false);
    expect((body.spec as LoreSpecValue).unknown_top).toBe('keep');
    expect((body.spec as LoreSpecValue).nested).toEqual({ alpha: 1, beta: 'x' });
    expect((entry.spec as Record<string, unknown>).enabled).toBe(true);
  });

  it('builds entry update/create bodies from EntryEditor output', () => {
    const entry = makeEntry({ id: 'e1', book_id: 'b1', position: 3, revision: 5 });
    const output = {
      key: 'Renamed',
      spec: normalizeLoreSpec({ ...variantDefaults('lorebook'), description: 'Updated' }, 'lorebook', 'Renamed'),
    };
    expect(buildEntryUpdateBody(entry, output, 4)).toEqual({
      expected_revision: 4,
      key: 'Renamed',
      position: 3,
      spec: output.spec,
    });
    expect(buildEntryCreateBody(output, 6)).toEqual({
      key: 'Renamed',
      position: 6,
      spec: output.spec,
    });
  });

  it('finds the entry behind a note only inside this chat', () => {
    const entry = makeEntry();
    expect(findEntry([entry], 'b1', 'e1')).toBe(entry);
    expect(findEntry([entry], 'b1', '')).toBeUndefined();
    expect(findChatEntryForNote(makeNote(), [entry])).toBe(entry);
    expect(findChatEntryForNote(makeNote({ book_scope: 'profile' }), [entry])).toBeUndefined();
    expect(findChatEntryForNote(makeNote({ missing: true }), [entry])).toBeUndefined();
    expect(findChatEntryForNote(makeNote({ entry_id: 'gone' }), [entry])).toBeUndefined();
    expect(starredNoteFor(entry, [makeNote({ id: 'other', entry_id: 'e2' }), makeNote()])?.id).toBe('n1');
    expect(starredNoteFor(entry, [makeNote({ book_scope: 'profile' })])).toBeUndefined();
  });

  it('keeps the storage of quick notes out of the lorebooks unless an entry lost its note', () => {
    const books = [makeBook({ id: 'b1', name: 'Notes' }), makeBook({ id: 'b2', name: 'World' })];
    const ids = (list: ChatLorebook[]) => list.map((book) => book.id);
    expect(ids(browsableBooks(books, [makeEntry()], [makeNote()]))).toEqual(['b2']);
    expect(ids(browsableBooks(books, [makeEntry()], []))).toEqual(['b1', 'b2']);
    expect(isQuickNote(makeNote(), books)).toBe(true);
    expect(isQuickNote(makeNote({ lorebook_id: 'b2' }), books)).toBe(false);
    expect(isQuickNote(makeNote({ book_scope: 'profile' }), books)).toBe(false);
  });

  it('searches entries by name, text and keyword', () => {
    const base = normalizeLoreSpec({ ...variantDefaults('lorebook'), description: 'A cold port' }, 'lorebook', 'Harbor');
    const keyed = structuredClone(base);
    keyed.description = 'Runs the inn';
    keyed.match.keyword.list = ['Innkeeper'];
    const entries = [
      makeEntry({ id: 'port', key: 'Harbor', spec: base }),
      makeEntry({ id: 'mira', key: 'Mira', spec: keyed }),
    ];
    const found = (search: string) => filterBookEntries(entries, search).map((entry) => entry.id);
    expect(found(' HARB ')).toEqual(['port']);
    expect(found('cold')).toEqual(['port']);
    expect(found('innkeep')).toEqual(['mira']);
    expect(found('')).toEqual(['port', 'mira']);
  });

  it('makes an entry transient and keeps the rest', () => {
    const entry = makeEntry({ spec: { ...variantDefaults('lorebook'), description: 'Desc', enabled: false, extra: 1 } });
    const body = buildEntryTransientBody(entry);
    expect(body.expected_revision).toBe(1);
    expect(body.spec).toMatchObject({ transient: true, enabled: false, description: 'Desc', extra: 1 });
  });

  it('labels only what sets an entry apart', () => {
    const plain = makeEntry({ spec: { ...variantDefaults('lorebook'), description: 'Desc' } });
    expect(entryLabels(plain)).toEqual([]);
    expect(noteDifferences(plain)).toEqual(['Counts toward budget']);
    const spec = normalizeLoreSpec({ ...variantDefaults('lorebook'), transient: true, ignore_budget: true }, 'lorebook', 'Entry');
    spec.match.keyword.list = ['key'];
    const keyed = makeEntry({ spec });
    expect(entryLabels(keyed)).toEqual(['Keyword', 'Ignores budget', 'At the end']);
    expect(noteDifferences(keyed)).toEqual(['Keyword']);
  });

  it('reads entry descriptions safely', () => {
    expect(entryDescription(makeEntry())).toBe('Desc');
    expect(entryDescription(makeEntry({ spec: null }))).toBe('');
    expect(entryDescription(makeEntry({ spec: { description: 5 } }))).toBe('');
  });
});
