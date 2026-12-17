// Pure spotlight command-palette filtering/grouping helpers.

export interface SpotlightItem {
  id: string;
  group: string;
  label: string;
  detail?: string;
  keywords?: string;
  run: () => void;
}

export interface SpotlightSection {
  group: string;
  items: SpotlightItem[];
}

/** Filter items: every whitespace token must appear (case-insensitive) in group/label/detail/keywords. */
export function filterSpotlightItems(
  items: readonly SpotlightItem[],
  query: string,
): SpotlightItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...items];
  return items.filter((item) => {
    const haystack = `${item.group} ${item.label} ${item.detail ?? ''} ${item.keywords ?? ''}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/** Group filtered items preserving first-seen group order and item order. */
export function groupSpotlightItems(items: readonly SpotlightItem[]): SpotlightSection[] {
  const sections: SpotlightSection[] = [];
  const byGroup = new Map<string, SpotlightSection>();
  for (const item of items) {
    let section = byGroup.get(item.group);
    if (!section) {
      section = { group: item.group, items: [] };
      byGroup.set(item.group, section);
      sections.push(section);
    }
    section.items.push(item);
  }
  return sections;
}

/** Flat keyboard-navigation order (sections flattened in display order). */
export function flattenSpotlightSections(sections: readonly SpotlightSection[]): SpotlightItem[] {
  return sections.flatMap((section) => section.items);
}

/** Move the selection index with wrap-around; returns -1 when there are no items. */
export function moveSelection(current: number, delta: -1 | 1, total: number): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return delta > 0 ? 0 : total - 1;
  return (current + delta + total) % total;
}
