// Collection selection (ui-editor-shell.md 6). One typed key `"<kind>:<id>"`,
// so a list and its workspace never agree on a bare id by accident. Pure: no
// React, no store, no writer. Selection survives filtering and is pruned (never
// re-pointed to a different row) once the selected row is gone.

export type CollectionSelection = string | null;

/** The only row shape these helpers need; consumers pass their full rows. */
export interface SelectionRow {
  id: string;
}

/** Builds `"<kind>:<id>"`. An id containing `:` is unrepresentable by design. */
export function selectionKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

/** Splits a key; rejects a missing, extra, or empty segment (never guesses). */
export function parseSelectionKey(key: string): { kind: string; id: string } | null {
  const parts = key.split(":");
  if (parts.length !== 2) return null;
  const [kind, id] = parts;
  if (kind === "" || id === "") return null;
  return { kind, id };
}

export function isSelected(
  selection: CollectionSelection,
  kind: string,
  id: string,
): boolean {
  if (selection === null) return false;
  const parsed = parseSelectionKey(selection);
  return parsed !== null && parsed.kind === kind && parsed.id === id;
}

/**
 * Keeps `previous` when its row is still present after filtering; returns null
 * when the row is gone. A different kind or an unparseable key is null.
 */
export function preserveSelection(
  previous: CollectionSelection,
  rows: readonly SelectionRow[],
  kind: string,
): CollectionSelection {
  if (previous === null) return null;
  const parsed = parseSelectionKey(previous);
  if (parsed === null || parsed.kind !== kind) return null;
  return rows.some((row) => row.id === parsed.id) ? previous : null;
}

/**
 * Nearest sibling of a deleted row: the next row, else the previous one, else
 * null. A `deletedId` absent from `rows` yields null (nothing to anchor on).
 */
export function nextSelectionAfterDelete(
  rows: readonly SelectionRow[],
  kind: string,
  deletedId: string,
): CollectionSelection {
  const index = rows.findIndex((row) => row.id === deletedId);
  if (index < 0) return null;
  const sibling = rows[index + 1] ?? rows[index - 1];
  return sibling === undefined ? null : selectionKey(kind, sibling.id);
}
