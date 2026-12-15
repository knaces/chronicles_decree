// Lorebook keys, row shapes, and list filters (ui-collections-guided.md 6.5).
// Pure: no React, no store, no transport.
//
// Keys: a book is `book:<type>:<id>`; an entry is `entry:<bookKey>:<name>`, so
// the entry key embeds its book key and the base's last-segment rule still names
// the entry. `entry:<bookKey>:new` is the pinned create row.
//
// The base `CollectionList` compares selections with `parseSelectionKey`, which
// only accepts two segments, so the lorebook drives its own panes through this
// module; `entryMeta`/`entryTags` come from `spec.ts`.

import type { LorebookBook, LorebookSpec, LorebookType } from "../../../api/entities";
import { displayName } from "../../../collections/identity";
import type { FilterChip, SortOption } from "../../../collections/collection-list";
import { entryMeta, entryTags } from "./spec";

/** Book scope labels; the wire vocabulary (`user|universe|chat`). */
export const TYPE_LABEL: Record<LorebookType, string> = {
  user: "user",
  universe: "universe",
  chat: "chat",
};

/** The book key `book:<type>:<id>`; entry keys embed it verbatim. */
export function bookKeyOf(type: LorebookType, id: string): string {
  return `book:${type}:${id}`;
}

/** The book key of one list row. */
export function bookKey(book: Pick<LorebookBook, "type" | "id">): string {
  return bookKeyOf(book.type, book.id);
}

/** Splits `book:<type>:<id>`; any other shape is not a book key. */
export function parseBookKey(key: string | null): { type: LorebookType; id: string } | null {
  if (key === null) return null;
  const parts = key.split(":");
  if (parts.length < 3 || parts[0] !== "book") return null;
  const type = parts[1];
  if (type !== "user" && type !== "universe" && type !== "chat") return null;
  return { type, id: parts.slice(2).join(":") };
}

/** The book row id inside a `book:<type>:<id>` key (`<type>:<id>`). */
export function bookRowId(key: string): string {
  const parsed = parseBookKey(key);
  return parsed === null ? "" : `${parsed.type}:${parsed.id}`;
}

/** The entry key `entry:<bookKey>:<name>`; `name` may be the create marker. */
export function entryKeyOf(bookKeyValue: string, name: string): string {
  return `entry:${bookKeyValue}:${name}`;
}

/** Splits `entry:<bookKey>:<name>` back into its book key and entry name. */
export function parseEntryKey(
  key: string | null,
): { bookKey: string; name: string } | null {
  if (key === null) return null;
  const prefix = "entry:";
  if (!key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  const index = rest.lastIndexOf(":");
  if (index <= 0) return null;
  const book = rest.slice(0, index);
  const name = rest.slice(index + 1);
  if (parseBookKey(book) === null || name === "") return null;
  return { bookKey: book, name };
}

/** The pinned create row's entry name. */
export const ENTRY_NEW = "new";

/** User books show the display part of the canonical identity. */
export function bookLabel(book: Pick<LorebookBook, "type" | "name">): string {
  return book.type === "user" ? displayName(book.name) : book.name;
}

/** The one entry-name list of a book; a name-array payload is not a detail. */
export function bookEntries(book: LorebookBook | undefined): Record<string, LorebookSpec> {
  const entries = book?.entries;
  if (entries === undefined || Array.isArray(entries)) return {};
  return entries;
}

/** One book row: display name, entry count, type and attachment badges. */
export interface BookRowView {
  key: string;
  rowId: string;
  title: string;
  meta: string;
  badges: string[];
  type: LorebookType;
  attached: boolean;
}

/** Rows for the books pane in the given order. */
export function bookRows(
  books: readonly LorebookBook[],
  attachedNames: readonly string[],
): BookRowView[] {
  const attached = new Set(attachedNames);
  return books.map((book) => {
    const count = Object.keys(bookEntries(book)).length || book.count;
    return {
      key: bookKey(book),
      rowId: `${book.type}:${book.id}`,
      title: bookLabel(book),
      meta: `${count} ${count === 1 ? "entry" : "entries"}`,
      badges: [
        TYPE_LABEL[book.type],
        ...(attached.has(book.name) ? ["attached"] : []),
      ],
      type: book.type,
      attached: attached.has(book.name),
    };
  });
}

/** Type chips with counts; `all` is the cleared filter (no active type). */
export function bookTypeChips(rows: readonly BookRowView[]): FilterChip[] {
  const count = (type: LorebookType): number =>
    rows.filter((row) => row.type === type).length;
  return [
    { id: "all", label: "All", count: rows.length },
    { id: "chat", label: TYPE_LABEL.chat, count: count("chat") },
    { id: "universe", label: TYPE_LABEL.universe, count: count("universe") },
    { id: "user", label: TYPE_LABEL.user, count: count("user") },
  ];
}

/** Search plus one type filter (`null` = all types). */
export function filterBooks(
  books: readonly LorebookBook[],
  query: string,
  type: LorebookType | null,
): LorebookBook[] {
  const needle = query.trim().toLowerCase();
  return books.filter((book) => {
    if (type !== null && book.type !== type) return false;
    if (needle === "") return true;
    return bookLabel(book).toLowerCase().includes(needle) || book.name.toLowerCase().includes(needle);
  });
}

/** The book sort list: type, name, entry count. */
export const BOOK_SORTS: readonly SortOption[] = [
  { id: "type", label: "Type" },
  { id: "name", label: "Name" },
  { id: "count", label: "Most entries" },
];

/** Stable book sort with a name tiebreak. */
export function sortBooks(books: readonly LorebookBook[], sortId: string): LorebookBook[] {
  const rows = [...books];
  rows.sort((a, b) => {
    if (sortId === "count") {
      const delta = (b.count ?? 0) - (a.count ?? 0);
      if (delta !== 0) return delta;
    }
    if (sortId === "type" && a.type !== b.type) return a.type.localeCompare(b.type);
    return bookLabel(a).localeCompare(bookLabel(b));
  });
  return rows;
}

/** One entry row: name, trigger summary, `off`/`transient` badges, enable gate. */
export interface EntryRowView {
  name: string;
  title: string;
  meta: string;
  badges: string[];
  enabled: boolean;
  transient: boolean;
  tags: string[];
}

/** Rows for the entries pane (`[name, spec]` pairs, filtered and sorted). */
export function entryRows(
  entries: ReadonlyArray<readonly [string, LorebookSpec]>,
): EntryRowView[] {
  return entries.map(([name, spec]) => ({
    name,
    title: name,
    meta: entryMeta(spec),
    badges: spec.transient === true ? ["transient"] : [],
    enabled: spec.enabled !== false,
    transient: spec.transient === true,
    tags: entryTags(spec),
  }));
}

/** Only offer trigger filters at least one row uses. */
export function entryTagChips(rows: readonly EntryRowView[]): FilterChip[] {
  const count = (tag: string): number =>
    rows.filter((row) => row.tags.includes(tag)).length;
  return [
    { id: "turn", label: "turn", count: count("turn") },
    { id: "keyword", label: "keyword/BM25", count: count("keyword") },
    { id: "probability", label: "probability", count: count("probability") },
  ].filter((chip) => (chip.count ?? 0) > 0);
}

/** Search plus the active trigger tags; every active tag must be present. */
export function filterEntries(
  entries: ReadonlyArray<readonly [string, LorebookSpec]>,
  query: string,
  filters: readonly string[],
): Array<readonly [string, LorebookSpec]> {
  const needle = query.trim().toLowerCase();
  const active = filters;
  return entries.filter(([name, spec]) => {
    if (needle !== "") {
      const haystack = `${name}\n${spec.description}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    if (active.length === 0) return true;
    const tags = entryTags(spec);
    return active.every((tag) => tags.includes(tag));
  });
}

/** The entry sort list: name, turn cadence, probability. */
export const ENTRY_SORTS: readonly SortOption[] = [
  { id: "name", label: "Name" },
  { id: "turn", label: "Turn cadence" },
  { id: "probability", label: "Probability" },
];

/** Stable entry sort with a name tiebreak. */
export function sortEntries(
  entries: ReadonlyArray<readonly [string, LorebookSpec]>,
  sortId: string,
): Array<readonly [string, LorebookSpec]> {
  const rows = [...entries];
  rows.sort((a, b) => {
    if (sortId === "turn") {
      const delta = (b[1].on_turn_count ?? 0) - (a[1].on_turn_count ?? 0);
      if (delta !== 0) return delta;
    }
    if (sortId === "probability") {
      const delta = (b[1].probability ?? 0) - (a[1].probability ?? 0);
      if (delta !== 0) return delta;
    }
    return a[0].localeCompare(b[0]);
  });
  return rows;
}
