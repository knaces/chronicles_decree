import { describe, expect, it } from 'vitest';
import {
  filterSpotlightItems,
  flattenSpotlightSections,
  groupSpotlightItems,
  moveSelection,
} from '../spotlight';
import type { SpotlightItem } from '../spotlight';

const items: SpotlightItem[] = [
  { id: 'a', group: 'Pages', label: 'Explorer', detail: 'Landing / chat list', run: () => {} },
  { id: 'b', group: 'Pages', label: 'Settings: Connections', detail: 'Settings / Connections', run: () => {} },
  { id: 'c', group: 'Chats', label: 'The Tavern Meeting', detail: '#c1 / The Ember Tavern', run: () => {} },
  { id: 'd', group: 'Actions', label: 'Toggle light/dark theme', run: () => {} },
];

describe('spotlight filtering', () => {
  it('returns everything for an empty query and matches every token across fields', () => {
    expect(filterSpotlightItems(items, '   ')).toHaveLength(4);
    expect(filterSpotlightItems(items, 'tavern').map((item) => item.id)).toEqual(['c']);
    expect(filterSpotlightItems(items, 'settings connections').map((item) => item.id)).toEqual(['b']);
    expect(filterSpotlightItems(items, '#c1 ember').map((item) => item.id)).toEqual(['c']);
    expect(filterSpotlightItems(items, 'zzz')).toEqual([]);
  });
});

describe('spotlight grouping and selection', () => {
  it('keeps first-seen group order and flattens in display order', () => {
    const sections = groupSpotlightItems(filterSpotlightItems(items, ''));
    expect(sections.map((section) => section.group)).toEqual(['Pages', 'Chats', 'Actions']);
    expect(flattenSpotlightSections(sections).map((item) => item.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('merges same-group entries that are not adjacent after filtering', () => {
    const sections = groupSpotlightItems([
      { id: '1', group: 'A', label: 'one', run: () => {} },
      { id: '2', group: 'B', label: 'two', run: () => {} },
      { id: '3', group: 'A', label: 'three', run: () => {} },
    ]);
    expect(sections.map((section) => section.group)).toEqual(['A', 'B']);
    expect(sections[0]?.items.map((item) => item.id)).toEqual(['1', '3']);
  });

  it('moves selection with wrap-around and handles empty lists', () => {
    expect(moveSelection(0, 1, 3)).toBe(1);
    expect(moveSelection(2, 1, 3)).toBe(0);
    expect(moveSelection(0, -1, 3)).toBe(2);
    expect(moveSelection(-1, 1, 3)).toBe(0);
    expect(moveSelection(-1, -1, 3)).toBe(2);
    expect(moveSelection(0, 1, 0)).toBe(-1);
  });
});
