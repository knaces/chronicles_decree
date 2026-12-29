import { describe, expect, it } from 'vitest';
import { normalizeLoreSpec, variantDefaults } from '@/composables/entry-form';
import type { LoreSpecValue } from '@/composables/entry-form';
import type {
  ChatLorebookEntry,
  StarredEntry,
} from '@/contracts/wire.generated';
import {
  buildEntryToggleUpdateBody,
  buildStarredCommentPatch,
  buildStarredEnabledPatch,
  entryDescription,
  entryLabels,
  entrySpecFlags,
  filterBookEntries,
  nextEntryPosition,
  noteDifferences,
  noteIdsAfterMove,
  readEntrySpecFlags,
  sortStarredEntries,
  entryIsOn,
  priorityAfterMove,
} from '../lore-helpers';

function makeNote(overrides: Partial<StarredEntry> = {}): StarredEntry {
  return {
    id: 'n1',
    entry_id: 'e1',
    lorebook_id: '',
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
    key: 'Entry',
    position: 0,
    character_id: '',
    revision: 1,
    spec: { ...variantDefaults('lorebook'), description: 'Desc' },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

describe('lore-helpers', () => {
  it('sorts starred entries by (position, id) without mutating the input', () => {
    const notes = [
      makeNote({ id: 'n3', position: 2 }),
      makeNote({ id: 'n2', position: 0 }),
      makeNote({ id: 'n1', position: 0 }),
      makeNote({ id: 'n4', position: 1 }),
    ];
    expect(sortStarredEntries(notes).map((note) => note.id)).toEqual(['n1', 'n2', 'n4', 'n3']);
    expect(notes.map((note) => note.id)).toEqual(['n3', 'n2', 'n1', 'n4']);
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
    const entry = makeEntry({ id: 'e1', key: 'Entry', position: 4, revision: 9, spec });
    const body = buildEntryToggleUpdateBody(entry, false);
    const expectedSpec = normalizeLoreSpec({ ...spec, enabled: false }, 'lorebook');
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

  it('searches entries by name, text and keyword', () => {
    const base = normalizeLoreSpec({ ...variantDefaults('lorebook'), description: 'A cold port' }, 'lorebook');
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

  it('labels only what sets an entry apart', () => {
    const plain = makeEntry({ spec: { ...variantDefaults('lorebook'), description: 'Desc' } });
    expect(entryLabels(plain)).toEqual(['Every turn']);
    expect(noteDifferences(plain)).toEqual(['Not transient', 'Ignore budget off']);
    const spec = normalizeLoreSpec({ ...variantDefaults('lorebook'), transient: true, ignore_budget: true }, 'lorebook');
    spec.match.keyword.list = ['key'];
    spec.on_turn_count = 0;
    const keyed = makeEntry({ spec });
    expect(entryLabels(keyed)).toEqual(['Keyword', 'Ignore budget', 'At the end']);
    expect(noteDifferences(keyed)).toEqual(['Keyword']);
    const tuned = { ...variantDefaults('starred'), on_turn_count: 0, probability: 30, cooldown: 2, priority: 500, surfaces: ['user' as const] };
    expect(noteDifferences(makeEntry({ spec: tuned }))).toEqual([
      '30% chance', 'Does not repeat at once', 'Priority 500', 'Not for every reply',
    ]);
    expect(noteDifferences(makeEntry({ spec: { ...variantDefaults('starred'), surfaces: ['user', 'party', 'universe'] } }))).toEqual([]);
  });

  it('says that nothing brings an entry in, and that it is a secret', () => {
    const off = makeEntry({ spec: { ...variantDefaults('lorebook'), on_turn_count: 0 } });
    expect(entryLabels(off)).toEqual(['No trigger on']);
    expect(entryIsOn(off)).toBe(false);
    const secret = makeEntry({ spec: { ...variantDefaults('lorebook'), surfaces: ['self'] } });
    expect(entryLabels(secret)).toContain('Own replies only');
  });

  it('gives a moved note a priority between its neighbours', () => {
    const list = [2000, 2100, 2200].map((priority, i) => ({ id: `n${i}`, priority }));
    expect(priorityAfterMove(list, 'n2', 'n1')).toBe(2050);
    expect(priorityAfterMove(list, 'n2', 'n0')).toBe(1900);
    expect(priorityAfterMove(list, 'n0', null)).toBe(2300);
  });

  it('reads entry descriptions safely', () => {
    expect(entryDescription(makeEntry())).toBe('Desc');
    expect(entryDescription(makeEntry({ spec: null }))).toBe('');
    expect(entryDescription(makeEntry({ spec: { description: 5 } }))).toBe('');
  });
});
