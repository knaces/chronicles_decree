import { describe, expect, it } from 'vitest';
import { libraryListItems, tagsInUse } from '../library-helpers';
import type { LibraryEntity } from '../library-helpers';

const entity = (id: string, tags: string[] = [], created_date?: string) =>
  ({ id, name: id, display_name: id, tags, created_date, created_at: 0, updated_at: 0, data: {} }) as unknown as LibraryEntity;

describe('library favorites', () => {
  const entities = [entity('a'), entity('b'), entity('c')];
  const favorites = new Set(['c']);
  const ids = (favoritesOnly: boolean, sort: 'name' | 'favorite') =>
    libraryListItems('characters', entities, { search: '', filter: '', favoritesOnly, sort, favorites }).map(
      (item) => (item as unknown as { id: string }).id,
    );

  it('sorts favorites first, then by name, and filters to them', () => {
    expect(ids(false, 'favorite')).toEqual(['c', 'a', 'b']);
    expect(ids(false, 'name')).toEqual(['a', 'b', 'c']);
    expect(ids(true, 'name')).toEqual(['c']);
  });
});

describe('library tags and created date', () => {
  const entities = [
    entity('a', ['Dark', 'city'], '2026-01-05'),
    entity('b', ['dark'], '2026-03-01'),
    entity('c', ['sea']),
  ];
  const ids = (query: { tags?: string[]; sort?: 'name' | 'created' }) =>
    libraryListItems('characters', entities, { search: '', filter: '', sort: 'name', ...query }).map(
      (item) => (item as unknown as { id: string }).id,
    );

  it('counts a tag once whatever its case, the most used first', () => {
    expect(tagsInUse(entities)).toEqual(['Dark', 'city', 'sea']);
  });

  it('keeps what carries every picked tag', () => {
    expect(ids({ tags: ['dark'] })).toEqual(['a', 'b']);
    expect(ids({ tags: ['dark', 'City'] })).toEqual(['a']);
  });

  it('sorts by the created date of the card, not by when it was added', () => {
    expect(ids({ sort: 'created' })).toEqual(['b', 'a', 'c']);
  });
});
