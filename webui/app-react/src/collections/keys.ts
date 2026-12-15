// Typed collection keys (ui-collections-guided.md 5.1). Pure: no React, no
// store, no transport. The row id is always the last `:` segment, so a
// composite key (`rx:<side>:<id>`, `book:<type>:<id>`, `entry:<book>:<name>`)
// can be pruned and filter-checked without re-deriving the prefix grammar.
//
// A `new` key is a create channel: it is never pruned, it remembers the row the
// user came from (`previousSelectionForNew`), and Cancel returns there.

import type { SelectionRow } from "./selection";
import type { BookType, EntryKey, EntryKind, RegexSide } from "./types";

/** The typed selection; `null` means no row and no create row. */
export type EntrySelection = EntryKey | null;

/** Simple kinds key by one id; `rx`, `book`, and `entry` use overloads. */
export interface EntryIdByKind {
  secret: string;
  api: number;
  connection: number;
  qr: string;
  user: number;
  universe: string;
  character: number;
  promptbook: string;
}

export function selectionKey<K extends keyof EntryIdByKind>(
  kind: K,
  id: EntryIdByKind[K],
): EntryKey;
export function selectionKey(kind: "rx", side: RegexSide, id: string): EntryKey;
export function selectionKey(kind: "book", type: BookType, id: string): EntryKey;
export function selectionKey(kind: "entry", book: string, name: string): EntryKey;
export function selectionKey(
  kind: EntryKind,
  ...parts: Array<string | number>
): EntryKey {
  return [kind, ...parts].join(":") as EntryKey;
}

const ENTRY_KINDS: ReadonlySet<string> = new Set<EntryKind>([
  "secret",
  "api",
  "connection",
  "qr",
  "rx",
  "user",
  "book",
  "entry",
  "universe",
  "character",
  "promptbook",
]);

/** True only for a create row this vocabulary can represent (`user` has none). */
export function isNewKey(key: string): boolean {
  if (!key.endsWith(":new")) return false;
  const kind = keyKind(key);
  if (kind === null || kind === "user") return false;
  const segments = key.slice(0, -":new".length).split(":");
  switch (kind) {
    case "rx":
      return (
        segments.length === 2 &&
        (segments[1] === "from_provider" || segments[1] === "to_provider")
      );
    case "entry":
      return segments.length === 2 && segments[1] !== "";
    default:
      return segments.length === 1;
  }
}

/** The first segment, or null when the key is not a known entry kind. */
export function keyKind(key: string): EntryKind | null {
  const index = key.indexOf(":");
  if (index <= 0) return null;
  const kind = key.slice(0, index);
  return ENTRY_KINDS.has(kind) ? (kind as EntryKind) : null;
}

/** The row id: the last segment of any key shape. */
function entityIdOf(key: string): string {
  return key.slice(key.lastIndexOf(":") + 1);
}

/** Replaces the row id, preserving a composite prefix. */
function withEntityId(key: EntryKey, id: string): EntryKey {
  return `${key.slice(0, key.lastIndexOf(":") + 1)}${id}` as EntryKey;
}

/**
 * The selection to restore when Cancel/Discard leaves a create row. Only a
 * `new` next selection remembers the previous real row; anything else clears
 * the memory, so a later Create cannot restore a stale row.
 */
export function previousSelectionForNew(
  current: EntrySelection,
  next: EntrySelection,
): EntrySelection | null {
  if (next === null || !isNewKey(next)) return null;
  if (current === null || isNewKey(current)) return null;
  return current;
}

/**
 * Drops a selection whose row disappeared from a fresh load. A `new` key is
 * never pruned; an absent id re-points to the first surviving row of the same
 * composite prefix, or to empty when the load is empty.
 */
export function pruneSelection(
  current: EntrySelection,
  rows: readonly SelectionRow[],
  kind: EntryKind,
): EntrySelection {
  if (current === null) return null;
  if (isNewKey(current)) return current;
  if (keyKind(current) !== kind) return null;
  const id = entityIdOf(current);
  if (rows.some((row) => row.id === id)) return current;
  const first = rows[0];
  return first === undefined ? null : withEntityId(current, first.id);
}

/**
 * True when the selected row is filtered out of the visible list. Selection is
 * kept (the detail stays open); the list header owns the "hidden" notice.
 */
export function selectionHiddenByFilter(
  selection: EntrySelection,
  visibleIds: readonly string[],
): boolean {
  if (selection === null || isNewKey(selection)) return false;
  return !visibleIds.includes(entityIdOf(selection));
}
