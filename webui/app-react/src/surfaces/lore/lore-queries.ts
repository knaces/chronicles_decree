// Lore rail data (ui-remaining-surfaces.md 9.2, Phase 2 P5.2b). One TanStack
// Query over the lorebook list is the only entry-count source; the attachment
// set and its one full-array `PATCH { lorebook_refs }` writer stay in
// `library/collections/lorebook/attachments.tsx` (`useChatLorebookAttachments`),
// which this module re-exports no second copy of.
//
// The list call and its key mirror the lorebook workspace exactly
// (`library/collections/lorebook/surface.tsx`: `BOOKS_KEY = ["lorebook","books"]`,
// `listBooks({ return: "complete" })`), so a panel row, the badge, and the
// workspace share one cache entry and one `lorebook` invalidation. The chat-refs
// key mirrors the attachment hook's own key for the same reason: a `lorebook`
// domain invalidation refreshes both, never a second store.

import { useQuery } from "@tanstack/react-query";
import { listBooks } from "../../api/entities";
import type { LorebookBook, LorebookSpec } from "../../api/entities";
import { bookEntries, bookLabel } from "../../library/collections/lorebook/rows";

/** The workspace's list key; one entry count source, no second fetch. */
export const LOREBOOK_BOOKS_KEY = ["lorebook", "books"] as const;

/** `useChatLorebookAttachments`' own key, read here only to expose its status. */
export function chatRefsKey(chatId: number | null) {
  return ["lorebook", "chat-refs", chatId] as const;
}

/** The lorebook list every panel row and the badge count derive from. */
export function useLorebookBooks(enabled = true) {
  return useQuery({
    queryKey: LOREBOOK_BOOKS_KEY,
    queryFn: () => listBooks({ return: "complete" }),
    enabled,
  });
}

/** The entry count a row shows: the loaded entry map first, then the list count. */
export function bookEntryCount(book: LorebookBook | undefined): number {
  if (book === undefined) return 0;
  const explicit = Object.keys(bookEntries(book)).length;
  return explicit > 0 ? explicit : book.count;
}

/** One attached book as the rail renders it; `book` is absent for a stale ref. */
export interface AttachedBookRow {
  /** The canonical name stored in `lorebook_refs`. */
  name: string;
  label: string;
  count: number;
  book: LorebookBook | undefined;
}

/** Attached refs in their stored order, joined to the list query by book name. */
export function attachedBookRows(
  books: readonly LorebookBook[],
  refs: readonly string[],
): AttachedBookRow[] {
  const byName = new Map(books.map((book) => [book.name, book]));
  return refs.map((name) => {
    const book = byName.get(name);
    return {
      name,
      label: book === undefined ? name : bookLabel(book),
      count: bookEntryCount(book),
      book,
    };
  });
}

/**
 * Attachable user books: the server attaches named user lorebooks
 * (`chat/settings.go`), and the workspace strip offers the same `type === "user"`
 * set. A chat or universe book is already in scope and is never a ref.
 */
export function attachableBooks(
  books: readonly LorebookBook[],
  refs: readonly string[],
): LorebookBook[] {
  const attached = new Set(refs);
  return books
    .filter((book) => book.type === "user" && !attached.has(book.name))
    .sort((left, right) => bookLabel(left).localeCompare(bookLabel(right)));
}

/** The rail preview is bounded; the editor lives in the lorebook surface. */
export const PREVIEW_ENTRIES = 5;

/** One read-only preview row: the entry name and a one-line description. */
export interface PreviewEntry {
  name: string;
  excerpt: string;
}

/** A one-line description excerpt for the preview row. */
export function entryExcerpt(spec: LorebookSpec): string {
  const firstLine = spec.description.split(/\r\n|\n|\r/, 1)[0] ?? "";
  return firstLine.replace(/\s+/g, " ").trim();
}

/**
 * The first `PREVIEW_ENTRIES` entries, read-only. A `complete` list carries a
 * spec map; a name-array payload still yields bounded names with no excerpt.
 */
export function previewEntries(book: LorebookBook | undefined): PreviewEntry[] {
  if (book === undefined) return [];
  const raw = book.entries;
  if (Array.isArray(raw)) {
    return raw.slice(0, PREVIEW_ENTRIES).map((name) => ({ name, excerpt: "" }));
  }
  return Object.entries(bookEntries(book))
    .slice(0, PREVIEW_ENTRIES)
    .map(([name, spec]) => ({ name, excerpt: entryExcerpt(spec) }));
}
