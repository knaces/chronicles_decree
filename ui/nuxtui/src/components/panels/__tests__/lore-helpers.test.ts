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
  buildEntryToggleUpdateBody,
  buildEntryUpdateBody,
  buildStarredCommentPatch,
  buildStarredCreatePayload,
  buildStarredEnabledPatch,
  buildStarredPromotePatch,
  canPromoteStarredNote,
  entryBadges,
  entryDescription,
  entrySpecFlags,
  findChatEntryForNote,
  findEntry,
  nextEntryPosition,
  readEntrySpecFlags,
  selectBookId,
  sortBookEntries,
  sortStarredNotes,
  starredNoteBadges,
  starredReorderIds,
  validateStarredDraft,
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

  it('keeps a valid selected book and falls back to the first otherwise', () => {
    const books = [makeBook({ id: 'b1' }), makeBook({ id: 'b2' })];
    expect(selectBookId(books, 'b2')).toBe('b2');
    expect(selectBookId(books, 'gone')).toBe('b1');
    expect(selectBookId(books, null)).toBe('b1');
    expect(selectBookId([], null)).toBeNull();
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

  it('validates the quick-note draft title and text', () => {
    expect(validateStarredDraft({ title: '  ', text: 'Body' })).toBe('Title is required');
    expect(validateStarredDraft({ title: 'Title', text: '  ' })).toBe('Text is required');
    expect(validateStarredDraft({ title: 'Title', text: 'Body' })).toBeNull();
  });

  it('builds the starred quick-note create payload with trimmed fields and defaults', () => {
    expect(
      buildStarredCreatePayload({
        title: '  Quick  ',
        text: '  Note text  ',
        comment: '  C  ',
      }),
    ).toEqual({
      entry_id: '',
      lorebook_id: '',
      book_scope: '',
      title: 'Quick',
      text: 'Note text',
      comment: 'C',
      enabled: true,
    });
    expect(
      buildStarredCreatePayload({ title: 'T', text: 'X', enabled: false }),
    ).toEqual({
      entry_id: '',
      lorebook_id: '',
      book_scope: '',
      title: 'T',
      text: 'X',
      comment: '',
      enabled: false,
    });
  });

  it('builds starred patch bodies for enabled, promote, and comment', () => {
    const note = makeNote({ id: 'n9', revision: 7, comment: 'Old' });
    expect(buildStarredEnabledPatch(note, false)).toEqual({
      expected_revision: 7,
      enabled: false,
    });
    expect(buildStarredPromotePatch(note, 'b2')).toEqual({ expected_revision: 7, to_lorebook: 'b2' });
    expect(buildStarredCommentPatch(note, '  New comment  ')).toEqual({
      expected_revision: 7,
      comment: 'New comment',
    });
  });

  it('swaps a note one slot and returns null at the ends or for unknown ids', () => {
    const notes = [
      makeNote({ id: 'n1', position: 0 }),
      makeNote({ id: 'n2', position: 1 }),
      makeNote({ id: 'n3', position: 2 }),
    ];
    expect(starredReorderIds(notes, 'n1', 'down')).toEqual(['n2', 'n1', 'n3']);
    expect(starredReorderIds(notes, 'n3', 'up')).toEqual(['n1', 'n3', 'n2']);
    expect(starredReorderIds(notes, 'n2', 'up')).toEqual(['n2', 'n1', 'n3']);
    expect(starredReorderIds(notes, 'n1', 'up')).toBeNull();
    expect(starredReorderIds(notes, 'n3', 'down')).toBeNull();
    expect(starredReorderIds(notes, 'ghost', 'up')).toBeNull();
    expect(notes.map((note) => note.id)).toEqual(['n1', 'n2', 'n3']);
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

  it('finds underlying chat entries and decides promote visibility', () => {
    const transientEntry = makeEntry({
      id: 'e1',
      book_id: 'b1',
      spec: { ...variantDefaults('lorebook'), transient: true },
    });
    const ignoreEntry = makeEntry({
      id: 'e2',
      book_id: 'b1',
      spec: { ...variantDefaults('lorebook'), ignore_budget: true },
    });
    const normalEntry = makeEntry({ id: 'e3', book_id: 'b9' });
    const entries = [transientEntry, ignoreEntry, normalEntry];

    const transientNote = makeNote({ id: 'n1', entry_id: 'e1', lorebook_id: 'b1' });
    const ignoreNote = makeNote({ id: 'n2', entry_id: 'e2', lorebook_id: 'b1' });
    const normalNote = makeNote({ id: 'n3', entry_id: 'e3', lorebook_id: 'b9' });
    const profileNote = makeNote({
      id: 'n4',
      entry_id: 'e1',
      lorebook_id: 'b1',
      book_scope: 'profile',
    });
    const missingNote = makeNote({ id: 'n5', missing: true });
    const absentNote = makeNote({ id: 'n6', entry_id: 'gone', lorebook_id: 'b1' });

    expect(findEntry(entries, 'b1', 'e1')).toBe(transientEntry);
    expect(findEntry(entries, 'b1', '')).toBeUndefined();
    expect(findChatEntryForNote(transientNote, entries)).toBe(transientEntry);
    expect(findChatEntryForNote(profileNote, entries)).toBeUndefined();
    expect(findChatEntryForNote(missingNote, entries)).toBeUndefined();

    expect(canPromoteStarredNote(transientNote, entries)).toBe(true);
    expect(canPromoteStarredNote(ignoreNote, entries)).toBe(true);
    expect(canPromoteStarredNote(normalNote, entries)).toBe(false);
    expect(canPromoteStarredNote(profileNote, entries)).toBe(false);
    expect(canPromoteStarredNote(missingNote, entries)).toBe(false);
    expect(canPromoteStarredNote(absentNote, entries)).toBe(false);
  });

  it('builds starred note badges including missing, scope, and spec flags', () => {
    const entry = makeEntry({
      spec: { ...variantDefaults('lorebook'), transient: true, ignore_budget: true },
    });
    const chatBadges = starredNoteBadges(makeNote({ book_scope: 'chat' }), entry);
    expect(chatBadges.map((badge) => [badge.kind, badge.label])).toEqual([
      ['enabled', 'Enabled'],
      ['scope-chat', 'Chat'],
      ['transient', 'Transient'],
      ['ignore-budget', 'Ignore budget'],
    ]);

    const missingBadges = starredNoteBadges(
      makeNote({ book_scope: 'profile', enabled: false, missing: true }),
      null,
    );
    expect(missingBadges.map((badge) => badge.kind)).toEqual([
      'missing',
      'disabled',
      'scope-profile',
    ]);
    expect(starredNoteBadges(makeNote({ book_scope: '' }), null).map((badge) => badge.kind)).toEqual(
      ['enabled', 'scope-other'],
    );
    expect(entryBadges(entry).map((badge) => badge.label)).toEqual(['Transient', 'Ignore budget']);
    expect(entryBadges(makeEntry())).toEqual([]);
  });

  it('reads entry descriptions safely', () => {
    expect(entryDescription(makeEntry())).toBe('Desc');
    expect(entryDescription(makeEntry({ spec: null }))).toBe('');
    expect(entryDescription(makeEntry({ spec: { description: 5 } }))).toBe('');
  });
});
