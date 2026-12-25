// Pure selection, sorting, payload, and badge helpers for the chat lore
// panel (starred notes + chat lorebooks). No store/DOM access so unit tests
// can exercise the logic directly; persistence stays in `stores/chatLore.ts`.

import type {
  ChatLorebook,
  ChatLorebookEntry,
  ChatLorebookEntryCreateRequestStrict,
  ChatLorebookEntryUpdateRequestStrict,
  StarredCreateRequestStrict,
  StarredNote,
  StarredPatchRequestStrict,
} from '@/contracts/wire.generated';
import { normalizeLoreSpec } from '@/composables/entry-form';
import type { EntryEditorOutput } from '@/composables/entry-form';

export type LoreBadgeKind =
  | 'missing'
  | 'enabled'
  | 'disabled'
  | 'scope-chat'
  | 'scope-profile'
  | 'scope-other'
  | 'transient'
  | 'ignore-budget';

export interface LoreBadge {
  kind: LoreBadgeKind;
  label: string;
}

export interface EntrySpecFlags {
  transient: boolean;
  ignoreBudget: boolean;
  enabled: boolean;
}

export interface StarredDraft {
  title: string;
  text: string;
}

export interface StarredCreateDraft extends StarredDraft {
  comment?: string;
  enabled?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareIds(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Starred notes in deterministic server order `(position, id)`; input untouched. */
export function sortStarredNotes(notes: readonly StarredNote[]): StarredNote[] {
  return [...notes].sort((a, b) => a.position - b.position || compareIds(a, b));
}

/** Entries of one book in deterministic order `(position, id)`; input untouched. */
export function sortBookEntries(
  entries: readonly ChatLorebookEntry[],
  bookId: string,
): ChatLorebookEntry[] {
  return entries
    .filter((entry) => entry.book_id === bookId)
    .sort((a, b) => a.position - b.position || compareIds(a, b));
}

/** Keep the selected book while it still exists; otherwise fall back to the first. */
export function selectBookId(
  books: readonly ChatLorebook[],
  currentId: string | null | undefined,
): string | null {
  if (typeof currentId === 'string' && books.some((book) => book.id === currentId)) {
    return currentId;
  }
  return books.length > 0 ? books[0]!.id : null;
}

/** Next append position for a book: max existing position + 1, or 0 when empty. */
export function nextEntryPosition(entries: readonly ChatLorebookEntry[]): number {
  let max = -1;
  for (const entry of entries) {
    if (Number.isInteger(entry.position) && entry.position > max) max = entry.position;
  }
  return max + 1;
}

/** Quick-create UX validation (server requires non-blank title and text). */
export function validateStarredDraft(draft: StarredDraft): string | null {
  if (draft.title.trim().length === 0) return 'Title is required';
  if (draft.text.trim().length === 0) return 'Text is required';
  return null;
}

/** Starred quick-note create body (`entry_id:''` makes the server reuse the Notes book). */
export function buildStarredCreatePayload(draft: StarredCreateDraft): StarredCreateRequestStrict {
  return {
    entry_id: '',
    lorebook_id: '',
    book_scope: '',
    title: draft.title.trim(),
    text: draft.text.trim(),
    comment: (draft.comment ?? '').trim(),
    enabled: draft.enabled ?? true,
  };
}

export function buildStarredEnabledPatch(
  note: StarredNote,
  enabled: boolean,
): StarredPatchRequestStrict {
  return { expected_revision: note.revision, enabled };
}

export function buildStarredPromotePatch(note: StarredNote, bookId: string): StarredPatchRequestStrict {
  return { expected_revision: note.revision, to_lorebook: bookId };
}

export function buildStarredCommentPatch(
  note: StarredNote,
  comment: string,
): StarredPatchRequestStrict {
  return { expected_revision: note.revision, comment: comment.trim() };
}

/**
 * Full ordered id list with `noteId` swapped one slot up/down; null when the
 * note is unknown or already at the end in that direction.
 */
export function starredReorderIds(
  notes: readonly StarredNote[],
  noteId: string,
  direction: 'up' | 'down',
): string[] | null {
  const ordered = sortStarredNotes(notes);
  const index = ordered.findIndex((note) => note.id === noteId);
  if (index < 0) return null;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= ordered.length) return null;
  const ids = ordered.map((note) => note.id);
  const moved = ids[index]!;
  ids[index] = ids[target]!;
  ids[target] = moved;
  return ids;
}

/** Safely read spec flags from unknown JSON (server defaults: enabled true). */
export function readEntrySpecFlags(spec: unknown): EntrySpecFlags {
  const record = isPlainObject(spec) ? spec : {};
  return {
    transient: record.transient === true,
    ignoreBudget: record.ignore_budget === true,
    enabled: typeof record.enabled === 'boolean' ? record.enabled : true,
  };
}

export function entrySpecFlags(entry: ChatLorebookEntry): EntrySpecFlags {
  return readEntrySpecFlags(entry.spec);
}

export function findEntry(
  entries: readonly ChatLorebookEntry[],
  bookId: string,
  entryId: string,
): ChatLorebookEntry | undefined {
  if (!bookId || !entryId) return undefined;
  return entries.find((entry) => entry.book_id === bookId && entry.id === entryId);
}

/** Underlying chat-scope entry for a non-missing pin; undefined otherwise. */
export function findChatEntryForNote(
  note: StarredNote,
  entries: readonly ChatLorebookEntry[],
): ChatLorebookEntry | undefined {
  if (note.missing || note.book_scope !== 'chat') return undefined;
  return findEntry(entries, note.lorebook_id, note.entry_id);
}

/** Promote applies only to chat-scope pins whose entry still has transient/ignore-budget set. */
export function canPromoteStarredNote(
  note: StarredNote,
  entries: readonly ChatLorebookEntry[],
): boolean {
  if (note.missing || note.book_scope !== 'chat') return false;
  const entry = findChatEntryForNote(note, entries);
  if (!entry) return false;
  const flags = entrySpecFlags(entry);
  return flags.transient || flags.ignoreBudget;
}

/**
 * Entry enable/disable body: full `{expected_revision, key, position, spec}`
 * with normalized lore spec (unknown extra spec keys preserved) and `enabled`
 * set. The stored spec is never mutated.
 */
export function buildEntryToggleUpdateBody(
  entry: ChatLorebookEntry,
  enabled: boolean,
): ChatLorebookEntryUpdateRequestStrict {
  const spec = normalizeLoreSpec(entry.spec, 'lorebook', entry.key);
  spec.enabled = enabled;
  return {
    expected_revision: entry.revision,
    key: entry.key,
    position: entry.position,
    spec,
  };
}

/** Shown when an entry changed while its editor was open; the next save replaces it. */
export const ENTRY_CONFLICT_MESSAGE =
  'This entry was changed somewhere else. Save again to replace that change with your text, or cancel to keep it.';

/**
 * Entry save body from an EntryEditor output (full PUT shape + revision CAS).
 * `revision` is the one the editor opened with: the live entry follows other
 * windows, and its revision would let a save replace a change nobody saw.
 */
export function buildEntryUpdateBody(
  entry: ChatLorebookEntry,
  output: EntryEditorOutput,
  revision: number,
): ChatLorebookEntryUpdateRequestStrict {
  return {
    expected_revision: revision,
    key: output.key,
    position: entry.position,
    spec: output.spec,
  };
}

export function buildEntryCreateBody(
  output: EntryEditorOutput,
  position: number,
): ChatLorebookEntryCreateRequestStrict {
  return {
    key: output.key,
    position,
    spec: output.spec,
  };
}

export function entryDescription(entry: ChatLorebookEntry): string {
  const spec = entry.spec;
  if (!isPlainObject(spec) || typeof spec.description !== 'string') return '';
  return spec.description;
}

/** Deterministic badge list for a starred note row (missing first, then state/scope/spec). */
export function starredNoteBadges(
  note: StarredNote,
  entry?: ChatLorebookEntry | null,
): LoreBadge[] {
  const badges: LoreBadge[] = [];
  if (note.missing) badges.push({ kind: 'missing', label: 'Missing' });
  badges.push(
    note.enabled ? { kind: 'enabled', label: 'Enabled' } : { kind: 'disabled', label: 'Disabled' },
  );
  if (note.book_scope === 'chat') {
    badges.push({ kind: 'scope-chat', label: 'Chat' });
  } else if (note.book_scope === 'profile') {
    badges.push({ kind: 'scope-profile', label: 'Profile' });
  } else {
    badges.push({ kind: 'scope-other', label: note.book_scope || 'Note' });
  }
  if (entry && !note.missing) {
    const flags = entrySpecFlags(entry);
    if (flags.transient) badges.push({ kind: 'transient', label: 'Transient' });
    if (flags.ignoreBudget) badges.push({ kind: 'ignore-budget', label: 'Ignore budget' });
  }
  return badges;
}

/** Spec badges for a chat lorebook entry row (enabled state is the toggle itself). */
export function entryBadges(entry: ChatLorebookEntry): LoreBadge[] {
  const flags = entrySpecFlags(entry);
  const badges: LoreBadge[] = [];
  if (flags.transient) badges.push({ kind: 'transient', label: 'Transient' });
  if (flags.ignoreBudget) badges.push({ kind: 'ignore-budget', label: 'Ignore budget' });
  return badges;
}
