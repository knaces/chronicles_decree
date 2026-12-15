// Character list projection (ui-collections-guided.md 6.1/6.7; Lit
// `character-library.ts` + `api/naming.ts`). Pure: sheets in, rows/filters/
// visible rows out. Source labels strip the universe identity code for display
// and never rebuild an identity prefix.

import type { Character, UniverseSummary } from "../../../api/entities";
import { displayName } from "../../../collections/identity";
import type { FilterChip, SortOption } from "../../../collections/collection-list";

/** Human label for a character source (`universe:7L7_Harbor` -> "Harbor"). */
export function characterSourceLabel(source?: string | null): string {
  if (!source) return "user";
  return source.startsWith("universe:")
    ? displayName(source.slice("universe:".length))
    : source;
}

/** Stable filter/sort key for a character source. */
export function characterSourceKey(source?: string | null): string {
  return `source:${source || "user"}`;
}

/** One 64px character row (title, meta, badges, search keywords). */
export interface CharacterListItem {
  id: string;
  title: string;
  meta: string;
  badges: string[];
  keywords: string[];
  persona: boolean;
  source: string;
  tags: string[];
  updated: number;
}

/** `PICK_SORTS` plus recently updated. */
export const CHARACTER_SORTS: SortOption[] = [
  { id: "name-asc", label: "Name A-Z" },
  { id: "name-desc", label: "Name Z-A" },
  { id: "updated", label: "Recently updated" },
];

/** One sheet -> one 64px row. */
export function characterListItems(rows: readonly Character[]): CharacterListItem[] {
  return rows.map((row) => {
    const persona = row.persona === true;
    const tags = [...(row.tags ?? [])];
    const source = characterSourceKey(row.source);
    return {
      id: String(row.id),
      title: displayName(row.name),
      meta: `${characterSourceLabel(row.source)} / ${persona ? "persona" : "NPC"}`,
      badges: tags,
      keywords: [
        row.name,
        row.note ?? "",
        row.description?.content ?? "",
        row.notes?.content ?? "",
        ...tags,
      ],
      persona,
      source,
      tags,
      updated: row.updated_at ?? 0,
    };
  });
}

/** Persona, source, and tag chips; groups AND, members OR. */
export function characterFilters(items: readonly CharacterListItem[]): FilterChip[] {
  const count = (predicate: (item: CharacterListItem) => boolean): number =>
    items.filter(predicate).length;
  const chips: FilterChip[] = [
    {
      id: "persona:persona",
      label: "personas",
      count: count((item) => item.persona),
    },
    {
      id: "persona:npc",
      label: "NPCs",
      count: count((item) => !item.persona),
    },
  ];
  const sources = new Set<string>();
  for (const item of items) sources.add(item.source);
  for (const key of [...sources].sort()) {
    const raw = key.slice("source:".length);
    const label =
      raw === "user"
        ? "user"
        : raw.startsWith("universe:")
          ? `universe: ${displayName(raw.slice("universe:".length))}`
          : raw;
    chips.push({ id: key, label, count: count((item) => item.source === key) });
  }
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

/** Universe choices for the import picker. */
export interface ImportUniverseOption {
  id: string;
  title: string;
}

/** `UniverseSummary[]` -> import picker options. */
export function importUniverseOptions(
  universes: readonly UniverseSummary[],
): ImportUniverseOption[] {
  return universes
    .map((universe) => ({ id: universe.name, title: displayName(universe.name) }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

function groupOf(filterId: string): string {
  if (filterId.startsWith("tag:")) return "tag";
  if (filterId.startsWith("source:")) return "source";
  return "persona";
}

function matchesFilters(item: CharacterListItem, active: readonly string[]): boolean {
  if (active.length === 0) return true;
  const groups = new Map<string, string[]>();
  for (const id of active) {
    const group = groupOf(id);
    const list = groups.get(group) ?? [];
    list.push(id);
    groups.set(group, list);
  }
  for (const [group, ids] of groups) {
    const any = ids.some((id) => {
      if (group === "tag") return item.tags.includes(id.slice("tag:".length));
      if (group === "source") return item.source === id;
      return item.persona === (id === "persona:persona");
    });
    if (!any) return false;
  }
  return true;
}

function matchesQuery(item: CharacterListItem, query: string): boolean {
  if (query === "") return true;
  const needle = query.toLowerCase();
  return [item.title, item.meta, ...item.keywords].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

function compare(sortId: string): (a: CharacterListItem, b: CharacterListItem) => number {
  switch (sortId) {
    case "name-desc":
      return (a, b) => b.title.localeCompare(a.title);
    case "updated":
      return (a, b) => b.updated - a.updated || a.title.localeCompare(b.title);
    default:
      return (a, b) => a.title.localeCompare(b.title);
  }
}

/** Applies search, grouped filters, and the chosen sort. */
export function visibleCharacterItems(
  items: readonly CharacterListItem[],
  query: string,
  activeFilters: readonly string[],
  sortId: string,
): CharacterListItem[] {
  return items
    .filter((item) => matchesQuery(item, query.trim()) && matchesFilters(item, activeFilters))
    .sort(compare(sortId));
}
