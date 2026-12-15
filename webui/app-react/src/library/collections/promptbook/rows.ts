// Promptbook rows, list filters, and the scope vocabulary
// (ui-collections-guided.md 6.7). Pure: no React, no store, no transport.
//
// The scope vocabulary mirrors the Lit `instruction-scope.ts` (`allScopes`,
// `scopeSelection`, `scopeSummary`); it lives here so this collection never
// imports the universes collection, and a row's meta and the editor's checkbox
// group read one normalization.

import type { PromptbookEntry } from "../../../api/entities";
import { displayName } from "../../../collections/identity";
import type { CollectionRowData, FilterChip, SortOption } from "../../../collections/collection-list";

/** One generation surface a promptbook entry can scope to (server `promptscope`). */
export const SCOPE_SURFACES = [
  { key: "user", label: "user (main reply)" },
  { key: "party", label: "party generation" },
  { key: "universe", label: "universe reaction" },
] as const;

/** One generation surface key (`user|party|universe`). */
export type ScopeKey = (typeof SCOPE_SURFACES)[number]["key"];

const SCOPE_KEYS: ScopeKey[] = SCOPE_SURFACES.map((option) => option.key);
const SCOPE_LABELS = new Map<string, string>(
  SCOPE_SURFACES.map((option) => [option.key, option.label]),
);

/** Every surface in canonical order; the create form starts here. */
export function allScopes(): ScopeKey[] {
  return [...SCOPE_KEYS];
}

/** Canonical selected keys; an empty or omitted selection means every surface. */
export function scopeSelection(raw?: readonly string[]): ScopeKey[] {
  const picked = new Set(raw ?? []);
  if (picked.size === 0) return allScopes();
  const selected = SCOPE_KEYS.filter((key) => picked.has(key));
  return selected.length > 0 ? selected : allScopes();
}

/** Human-readable surface list for row meta and the editor hint. */
export function scopeSummary(raw?: readonly string[]): string {
  const selected = scopeSelection(raw);
  if (selected.length === SCOPE_SURFACES.length) return "all surfaces";
  return selected.map((key) => SCOPE_LABELS.get(key) ?? key).join(" · ");
}

/** The list kind; `promptbook:<name>` and `promptbook:new` are the row ids. */
export const PROMPTBOOK_KIND = "promptbook";

/** The pinned create row's id; the base list never filters it out. */
export const PROMPTBOOK_NEW_ID = "new";

/** `promptbook:<name>`, the key the surface selects and channel ids append. */
export function promptbookSelection(name: string): string {
  return `${PROMPTBOOK_KIND}:${name}`;
}

/** The row id inside a `promptbook:<id>` key; `null` for any other key. */
export function promptbookRowId(key: string | null): string | null {
  if (key === null) return null;
  const prefix = `${PROMPTBOOK_KIND}:`;
  return key.startsWith(prefix) ? key.slice(prefix.length) : null;
}

/** `instruction` is the static block; `post` is the volatile tail. */
export function placementLabel(entry: Pick<PromptbookEntry, "placement">): string {
  return entry.placement === "post" ? "post (tail)" : "instruction (static)";
}

/** Shipped/edited provenance only; an unshipped entry carries no badge. */
export function provenanceBadges(entry: PromptbookEntry): string[] {
  const badges: string[] = [];
  if (entry.shipped === true) badges.push("shipped");
  if (entry.edited === true) badges.push("edited");
  return badges;
}

/** One list row: name, `placement / scope` meta, and provenance badges. */
export function promptbookRow(entry: PromptbookEntry): CollectionRowData {
  return {
    id: entry.name,
    title: displayName(entry.name),
    meta: `${placementLabel(entry)} / ${scopeSummary(entry.scope)}`,
    badges: provenanceBadges(entry),
  };
}

/** The pinned create row rendered at index 0. */
export function newPromptbookRow(): CollectionRowData {
  return { id: PROMPTBOOK_NEW_ID, title: "New entry" };
}

/** Filter ids: reference state and placement, each pair mutually exclusive. */
export type PromptbookFilterId = "referenced" | "unreferenced" | "instruction" | "post";

/** Chip counts over the whole list, so a filter never disappears mid-search. */
export function promptbookFilters(
  entries: readonly PromptbookEntry[],
  referenced: readonly string[],
): FilterChip[] {
  const refs = new Set(referenced);
  const count = (test: (entry: PromptbookEntry) => boolean): number =>
    entries.filter(test).length;
  return [
    { id: "referenced", label: "referenced", count: count((e) => refs.has(e.name)) },
    { id: "unreferenced", label: "unreferenced", count: count((e) => !refs.has(e.name)) },
    {
      id: "instruction",
      label: "instruction",
      count: count((e) => e.placement !== "post"),
    },
    { id: "post", label: "post", count: count((e) => e.placement === "post") },
  ];
}

/** Search plus the active filter ids; every active filter must pass. */
export function filterPromptbook(
  entries: readonly PromptbookEntry[],
  referenced: readonly string[],
  query: string,
  filters: readonly string[],
): PromptbookEntry[] {
  const refs = new Set(referenced);
  const needle = query.trim().toLowerCase();
  const active = new Set(filters);
  return entries.filter((entry) => {
    if (needle !== "") {
      const haystack = `${displayName(entry.name)}\n${entry.name}\n${entry.note ?? ""}\n${entry.text}`;
      if (!haystack.toLowerCase().includes(needle)) return false;
    }
    if (active.has("referenced") && !refs.has(entry.name)) return false;
    if (active.has("unreferenced") && refs.has(entry.name)) return false;
    if (active.has("instruction") && entry.placement === "post") return false;
    if (active.has("post") && entry.placement !== "post") return false;
    return true;
  });
}

/** The one sort list; `updated` mirrors the Lit `PROMPT_SORTS` extension. */
export const PROMPTBOOK_SORTS: readonly SortOption[] = [
  { id: "name", label: "Name" },
  { id: "updated", label: "Recently updated" },
];

const FILTER_GROUP: Record<string, "reference" | "placement"> = {
  referenced: "reference",
  unreferenced: "reference",
  instruction: "placement",
  post: "placement",
};

/**
 * Keeps at most one filter per group: the chips are toggles, but the pairs are
 * exclusive, so the last toggled id wins and the groups combine with AND.
 */
export function normalizePromptbookFilters(ids: readonly string[]): string[] {
  const last = new Map<string, string>();
  for (const id of ids) {
    const group = FILTER_GROUP[id];
    if (group !== undefined) last.set(group, id);
  }
  return [...last.values()];
}

/** Stable sort for one sort id; ties fall back to the display name. */
export function sortPromptbook(
  entries: readonly PromptbookEntry[],
  sortId: string,
): PromptbookEntry[] {
  const rows = [...entries];
  rows.sort((a, b) => {
    if (sortId === "updated") {
      const delta = (b.updated_at ?? 0) - (a.updated_at ?? 0);
      if (delta !== 0) return delta;
    }
    return displayName(a.name).localeCompare(displayName(b.name));
  });
  return rows;
}
