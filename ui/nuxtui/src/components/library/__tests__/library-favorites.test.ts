import { describe, expect, it } from 'vitest';
import { FAVORITE_FILTER, libraryListItems } from '../library-helpers';
import type { LibraryEntity } from '../library-helpers';

const entity = (id: string) =>
  ({ id, name: id, display_name: id, tags: [], created_at: 0, updated_at: 0, data: {} }) as unknown as LibraryEntity;

describe('library favorites', () => {
  const entities = [entity('a'), entity('b'), entity('c')];
  const favorites = new Set(['c']);
  const ids = (filter: string, sort: 'name' | 'favorite') =>
    libraryListItems('characters', entities, { search: '', filter, sort, favorites }).map(
      (item) => (item as unknown as { id: string }).id,
    );

  it('sorts favorites first, then by name, and filters to them', () => {
    expect(ids('', 'favorite')).toEqual(['c', 'a', 'b']);
    expect(ids('', 'name')).toEqual(['a', 'b', 'c']);
    expect(ids(FAVORITE_FILTER, 'name')).toEqual(['c']);
  });
});
