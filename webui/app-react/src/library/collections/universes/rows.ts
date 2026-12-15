// Universe list projection (ui-collections-guided.md 6.1/6.7; Lit
// `universe-library.ts` `universeItems`/`universeFilters` + `pickVisible`
// semantics). Pure: a summary list in, rows/filters/visible rows out. The base
// list owns geometry and search chrome; this module owns what is visible.

import type { UniverseSummary } from "../../../api/entities";
import { displayName } from "../../../collections/identity";
import type { FilterChip, SortOption } from "../../../collections/collection-list";

/** One 64px universe row (title, meta, badges, search keywords). */
export interface UniverseListItem {
  /** The raw server name; the selection id. */
  id: string;
  /** The display label (identity prefix stripped). */
  title: string;
  meta: string;
  badges: string[];
  /** Search-only text (note, tags, raw name). */
  keywords: string[];
  source: "user" | "template";
  tags: string[];
  instructions: number;
  scenarios: number;
}

/** `PICK_SORTS` plus the two counts the universe list adds. */
export const UNIVERSE_SORTS: SortOption[] = [
  { id: "name-asc", label: "Name A-Z" },
  { id: "name-desc", label: "Name Z-A" },
  { id: "instructions", label: "Most instructions" },
  { id: "scenarios", label: "Most scenarios" },
];

/** One summary -> one row (64px: title + meta/badges). */
export function universeListItems(rows: readonly UniverseSummary[]): UniverseListItem[] {
  return rows.map((row) => {
    const source = row.source === "template" ? "template" : "user";
    const tags = [...(row.tags ?? [])];
    return {
      id: row.name,
      title: displayName(row.name),
      meta: `${row.instruction_sets} instruction${row.instruction_sets === 1 ? "" : "s"} / ${
        row.scenarios
      } scenario${row.scenarios === 1 ? "" : "s"}`,
      badges: [source, ...tags],
      keywords: [row.name, row.note ?? "", ...tags],
      source,
      tags,
      instructions: row.instruction_sets,
      scenarios: row.scenarios,
    };
  });
}

/** Source and tag chips; groups are AND'ed, members OR'ed. */
export function universeFilters(items: readonly UniverseListItem[]): FilterChip[] {
  const count = (predicate: (item: UniverseListItem) => boolean): number =>
    items.filter(predicate).length;
  const chips: FilterChip[] = [
    {
      id: "source:user",
      label: "user",
      count: count((item) => item.source === "user"),
    },
    {
      id: "source:template",
      label: "template",
      count: count((item) => item.source === "template"),
    },
  ];
  const tags = new Set<string>();
  for (const item of items) for (const tag of item.tags) tags.add(tag);
  for (const tag of [...tags].sort()) {
    chips.push({
      id: `tag:${tag}`,
      label: `#${tag}`,
      count: count((item) => item.tags.includes(tag)),
    });
  }
  return chips.filter((chip) => (chip.count ?? 0) > 0);
}

function matchesQuery(item: UniverseListItem, query: string): boolean {
  if (query === "") return true;
  const needle = query.toLowerCase();
  return [item.title, item.meta, ...item.keywords].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

function groupOf(filterId: string): string {
  return filterId.startsWith("tag:") ? "tag" : "source";
}

function matchesFilters(item: UniverseListItem, active: readonly string[]): boolean {
  if (active.length === 0) return true;
  const groups = new Map<string, string[]>();
  for (const id of active) {
    const group = groupOf(id);
    const list = groups.get(group) ?? [];
    list.push(id);
    groups.set(group, list);
  }
  for (const [group, ids] of groups) {
    const any = ids.some((id) =>
      group === "tag" ? item.tags.includes(id.slice("tag:".length)) : item.source === id.slice("source:".length),
    );
    if (!any) return false;
  }
  return true;
}

function compare(sortId: string): (a: UniverseListItem, b: UniverseListItem) => number {
  switch (sortId) {
    case "name-desc":
      return (a, b) => b.title.localeCompare(a.title);
    case "instructions":
      return (a, b) => b.instructions - a.instructions || a.title.localeCompare(b.title);
    case "scenarios":
      return (a, b) => b.scenarios - a.scenarios || a.title.localeCompare(b.title);
    default:
      return (a, b) => a.title.localeCompare(b.title);
  }
}

/** Applies search, grouped filters, and the chosen sort. */
export function visibleUniverseItems(
  items: readonly UniverseListItem[],
  query: string,
  activeFilters: readonly string[],
  sortId: string,
): UniverseListItem[] {
  return items
    .filter((item) => matchesQuery(item, query.trim()) && matchesFilters(item, activeFilters))
    .sort(compare(sortId));
}
