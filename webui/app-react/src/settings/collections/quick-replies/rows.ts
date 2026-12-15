// Quick-reply row vocabulary (ui-collections-guided.md 6.3). Pure: no React, no
// store, no transport. The row is the list's projection of one persisted quick
// reply, and the draft is the form's projection of the same row, so the two can
// never disagree on a field name.
//
// Shortcut rules are the client half of the server contract: the six reserved
// composer tokens, no whitespace, and an auto `/` prefix. Uniqueness is the
// server's 409 and is shown inline by the footer's save error, never guessed
// here. Lowercasing is also the server's, so a `/Hi` draft stays as typed until
// the echo comes back.

import type { QuickReply } from "../../../api/entities";
import type { FilterChip } from "../../../collections/collection-list";

/** One-line rows: the title plus one meta line. */
export const QUICK_REPLY_ROW_HEIGHT = 56;

/** The typed selection kind; every key is `qr:<name>`. */
export const QUICK_REPLY_KIND = "qr";

/** The create row's id and name suffix (`qr:new`). */
export const QUICK_REPLY_NEW_ID = "new";

/** The reserved composer tokens a quick-reply shortcut may not take. */
export const RESERVED_SHORTCUTS: readonly string[] = [
  "/image",
  "/img",
  "/search",
  "/party",
  "/db",
  "/roll",
];

/** The list's sort modes; `position` is the stored run order. */
export type QuickReplySort = "position" | "name" | "category" | "updated";

/** The sort menu, in the plan's order. */
export const QUICK_REPLY_SORTS: readonly { id: QuickReplySort; label: string }[] = [
  { id: "position", label: "Position" },
  { id: "name", label: "Name" },
  { id: "category", label: "Category" },
  { id: "updated", label: "Updated" },
];

/** One list row, normalized from the wire row. */
export interface QuickReplyRow {
  name: string;
  text: string;
  shortcut: string;
  category: string;
  position: number;
  updated_at?: number;
  updated_at_token?: string;
}

/** One draft: the editable fields only; the name is identity. */
export interface QuickReplyDraft {
  name: string;
  text: string;
  shortcut: string;
  category: string;
}

/** The blank create form; never read from the server. */
export const EMPTY_QUICK_REPLY: QuickReplyDraft = {
  name: "",
  text: "",
  shortcut: "",
  category: "",
};

/** Wire row -> list row; absent optional fields become empty strings. */
export function toQuickReplyRow(reply: QuickReply): QuickReplyRow {
  const row: QuickReplyRow = {
    name: reply.name,
    text: reply.text ?? "",
    shortcut: reply.shortcut ?? "",
    category: reply.category ?? "",
    position: typeof reply.position === "number" ? reply.position : 0,
  };
  if (typeof reply.updated_at === "number") row.updated_at = reply.updated_at;
  // The DTO omits the envelope token; the A-12 writer still returns it, so it is
  // read structurally rather than by widening the shared wire type here.
  const token = (reply as { updated_at_token?: unknown }).updated_at_token;
  if (typeof token === "string") row.updated_at_token = token;
  return row;
}

/** List row -> draft value (the channel's form shape). */
export function toQuickReplyDraft(row: QuickReplyRow): QuickReplyDraft {
  return {
    name: row.name,
    text: row.text,
    shortcut: row.shortcut,
    category: row.category,
  };
}

/** Trims and prefixes `/`; an empty value stays empty. */
export function normalizeShortcut(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** The inline shortcut error, or null; uniqueness stays a server 409. */
export function shortcutError(value: string): string | null {
  const shortcut = normalizeShortcut(value);
  if (shortcut === "") return null;
  if (/\s/.test(shortcut)) return "Shortcuts cannot contain spaces.";
  if (RESERVED_SHORTCUTS.includes(shortcut.toLowerCase())) {
    return `The ${shortcut.toLowerCase()} shortcut is reserved.`;
  }
  return null;
}

/** The one meta line: `/shortcut` then `[category]`, absent when both are unset. */
export function quickReplyMeta(row: QuickReplyRow): string | undefined {
  const parts: string[] = [];
  if (row.shortcut !== "") parts.push(row.shortcut);
  if (row.category !== "") parts.push(`[${row.category}]`);
  return parts.length === 0 ? undefined : parts.join(" / ");
}

/** The row badges: the dirty marker first so it never overflows the limit. */
export function quickReplyBadges(row: QuickReplyRow, dirty: boolean): string[] {
  const badges: string[] = [];
  if (dirty) badges.push("unsaved");
  if (row.shortcut !== "") badges.push(row.shortcut);
  if (row.category !== "") badges.push(row.category);
  return badges;
}

/** One row's search match: name, shortcut, category, and text. */
export function quickReplyMatches(row: QuickReplyRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return [row.name, row.shortcut, row.category, row.text].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

/** Category chips in first-seen order, with the active ids the list owns. */
export function quickReplyCategories(
  rows: readonly QuickReplyRow[],
  active: readonly string[],
): FilterChip[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.category === "") continue;
    counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
  }
  return [...counts.entries()].map(([category, count]) => {
    const chip: FilterChip = { id: category, label: category, count };
    if (active.includes(category)) chip.active = true;
    return chip;
  });
}

/** Query and category filters, both conjunctive; order is preserved. */
export function filterQuickReplies(
  rows: readonly QuickReplyRow[],
  query: string,
  categories: readonly string[],
): QuickReplyRow[] {
  return rows.filter(
    (row) =>
      quickReplyMatches(row, query) &&
      (categories.length === 0 || categories.includes(row.category)),
  );
}

/** One sort, never mutating the input; `position` keeps the stored order. */
export function sortQuickReplies(
  rows: readonly QuickReplyRow[],
  sort: QuickReplySort,
): QuickReplyRow[] {
  const copy = [...rows];
  switch (sort) {
    case "position":
      return copy.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    case "name":
      return copy.sort((a, b) => a.name.localeCompare(b.name));
    case "category":
      return copy.sort(
        (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
      );
    case "updated":
      return copy.sort(
        (a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0) || a.name.localeCompare(b.name),
      );
  }
}

/**
 * The full ordered name array after one up/down move, or null when the row is
 * already at that end. The reorder request always carries this whole array.
 */
export function moveQuickReplyNames(
  rows: readonly QuickReplyRow[],
  name: string,
  delta: number,
): string[] | null {
  const names = rows.map((row) => row.name);
  const index = names.indexOf(name);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= names.length) return null;
  const next = [...names];
  next[index] = names[target] ?? "";
  next[target] = names[index] ?? "";
  return next;
}

/** One draft's field errors; the create form also requires a fresh name. */
export function validateQuickReplyDraft(
  value: unknown,
  creating: boolean,
): Record<string, string> | null {
  const draft = value as QuickReplyDraft | undefined;
  const errors: Record<string, string> = {};
  if (draft === undefined) return { "": "The quick reply did not load." };
  if (creating) {
    const name = draft.name.trim();
    if (name === "") errors.name = "Name is required.";
    else if (name.includes(":")) errors.name = 'Names cannot contain ":".';
  }
  if (draft.text.trim() === "") errors.text = "Text is required.";
  const shortcut = shortcutError(draft.shortcut);
  if (shortcut !== null) errors.shortcut = shortcut;
  return Object.keys(errors).length === 0 ? null : errors;
}
