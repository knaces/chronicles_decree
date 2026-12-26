// Pure selection, sorting, payload, and badge helpers for the chat lore
// panel (starred notes + chat lorebooks). No store/DOM access so unit tests
// can exercise the logic directly; persistence stays in `stores/chatLore.ts`.

import type {
  BookSize,
  ChatLorebook,
  ChatLorebookEntry,
  ChatLorebookEntryCreateRequestStrict,
  ChatLorebookEntryUpdateRequestStrict,
  StarredNote,
  StarredPatchRequestStrict,
} from '@/contracts/wire.generated';
import { IGNORE_BUDGET_HELP, IGNORE_BUDGET_LABEL, entryComesAndGoes, normalizeLoreSpec } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryVariant } from '@/composables/entry-form';
import { idsAfterMove } from '@/shared/list-order';

/** The chat lorebook the server keeps quick notes in; it is storage, not a book to browse. */
export const NOTES_BOOK_NAME = 'Notes';

/** What an entry says for itself, wherever it is stored. */
export interface LoreEntryText {
  key: string;
  spec: unknown;
}

export interface EntrySpecFlags {
  transient: boolean;
  ignoreBudget: boolean;
  enabled: boolean;
}

/** Shown when an entry that is not transient gets a star, and on its note. */
export const NOT_TRANSIENT_HINT =
  "This entry isn't transient. Each change adds an updated copy to the chat's prompt, and many copies can confuse the model. Best for text you rarely change.";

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

/** Next append position for a book: max existing position + 1, or 0 when empty. */
export function nextEntryPosition(entries: readonly ChatLorebookEntry[]): number {
  let max = -1;
  for (const entry of entries) {
    if (Number.isInteger(entry.position) && entry.position > max) max = entry.position;
  }
  return max + 1;
}

export function buildStarredEnabledPatch(
  note: StarredNote,
  enabled: boolean,
): StarredPatchRequestStrict {
  return { expected_revision: note.revision, enabled };
}

export function buildStarredMovePatch(note: StarredNote, bookId: string): StarredPatchRequestStrict {
  return { expected_revision: note.revision, to_lorebook: bookId };
}

export function buildStarredCommentPatch(
  note: StarredNote,
  comment: string,
): StarredPatchRequestStrict {
  return { expected_revision: note.revision, comment: comment.trim() };
}

/** Full id list with `noteId` placed before `beforeId` (null = last); null when that changes nothing. */
export function noteIdsAfterMove(
  notes: readonly StarredNote[],
  noteId: string,
  beforeId: string | null,
): string[] | null {
  return idsAfterMove(sortStarredNotes(notes).map((note) => note.id), noteId, beforeId);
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

export function entrySpecFlags(entry: LoreEntryText): EntrySpecFlags {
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

/** A quick note's entry lives only among the notes; any other note is a starred entry. */
export function isQuickNote(note: StarredNote, books: readonly ChatLorebook[]): boolean {
  return (
    note.book_scope === 'chat' &&
    books.some((book) => book.id === note.lorebook_id && book.name === NOTES_BOOK_NAME)
  );
}

export function starredNoteFor(
  entry: ChatLorebookEntry,
  notes: readonly StarredNote[],
): StarredNote | undefined {
  return notes.find(
    (note) =>
      note.book_scope === 'chat' &&
      note.lorebook_id === entry.book_id &&
      note.entry_id === entry.id,
  );
}

/** Lorebooks to browse. The storage of quick notes shows only if something in it lost its note. */
export function browsableBooks(
  books: readonly ChatLorebook[],
  entries: readonly ChatLorebookEntry[],
  notes: readonly StarredNote[],
): ChatLorebook[] {
  return books.filter(
    (book) =>
      book.name !== NOTES_BOOK_NAME ||
      entries.some((entry) => entry.book_id === book.id && !starredNoteFor(entry, notes)),
  );
}

export function filterBookEntries<Entry extends LoreEntryText>(
  entries: readonly Entry[],
  search: string,
): Entry[] {
  const query = search.trim().toLowerCase();
  if (!query) return [...entries];
  return entries.filter((entry) => {
    return [entry.key, entryDescription(entry), ...entryKeywords(entry)].some((text) =>
      text.toLowerCase().includes(query),
    );
  });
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

/** Entry save body that makes the entry transient and keeps everything else. */
export function buildEntryTransientBody(
  entry: ChatLorebookEntry,
): ChatLorebookEntryUpdateRequestStrict {
  const body = buildEntryToggleUpdateBody(entry, entrySpecFlags(entry).enabled);
  return { ...body, spec: { ...(body.spec as object), transient: true } };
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

export function entryKeywords(entry: LoreEntryText, variant: EntryVariant = 'lorebook'): string[] {
  return normalizeLoreSpec(entry.spec, variant, entry.key).match.keyword.list;
}

export function entryDescription(entry: LoreEntryText): string {
  const spec = entry.spec;
  if (!isPlainObject(spec) || typeof spec.description !== 'string') return '';
  return spec.description;
}

/** What decides that an entry joins the prompt; empty when it is always in. */
function entryTriggers(entry: LoreEntryText, variant: EntryVariant = 'lorebook'): string[] {
  const spec = normalizeLoreSpec(entry.spec, variant, entry.key);
  const labels: string[] = [];
  if (spec.match.keyword.list.length > 0) labels.push('Keyword');
  if (spec.match.score_match?.enabled) labels.push('Similar wording');
  if (spec.on_turn_count !== undefined) {
    labels.push(spec.on_turn_count === 1 ? 'Every turn' : `Every ${spec.on_turn_count} turns`);
  }
  if (spec.probability !== undefined) labels.push(`${spec.probability}% chance`);
  return labels;
}

/** Tooltip of a label from `entryLabels` or `noteDifferences`. */
export function entryLabelHelp(label: string): string | undefined {
  return label.startsWith(IGNORE_BUDGET_LABEL) ? IGNORE_BUDGET_HELP : undefined;
}

/** How a starred entry differs from what "Add note" creates; empty for a plain note. */
export function noteDifferences(entry: ChatLorebookEntry): string[] {
  const flags = entrySpecFlags(entry);
  return [
    ...entryTriggers(entry),
    ...(flags.ignoreBudget ? [] : [`${IGNORE_BUDGET_LABEL} off`]),
  ];
}

/** Labels of a lorebook entry row; an ordinary always-on entry has none. */
export function entryLabels(entry: LoreEntryText): string[] {
  const flags = entrySpecFlags(entry);
  return [
    ...entryTriggers(entry),
    ...(flags.ignoreBudget ? [IGNORE_BUDGET_LABEL] : []),
    ...(flags.transient ? ['At the end'] : []),
  ];
}

/** Every label of an entry for someone who only reads, "Always active" included. */
export function entryReadingLabels(entry: LoreEntryText, variant: EntryVariant = 'lorebook'): string[] {
  const spec = normalizeLoreSpec(entry.spec, variant, entry.key);
  const timed = entryComesAndGoes(spec);
  const triggers = [
    ...entryTriggers(entry, variant),
    ...(timed && spec.sticky ? ['Stays a while'] : []),
    ...(timed && spec.cooldown ? ['Does not repeat at once'] : []),
  ];
  const labels = [
    ...(spec.ignore_budget ? [IGNORE_BUDGET_LABEL] : []),
    ...(spec.transient ? ['At the end'] : []),
  ];
  if (!spec.enabled) return ['Off', ...triggers, ...labels];
  return [...(triggers.length > 0 ? triggers : ['Always active']), ...labels];
}

// --- Lorebook size ----------------------------------------------------------

const TOKENS = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** "about 130": the server counts with one tokenizer, whichever connection is used. */
export function aboutTokens(tokens: number): string {
  const rounded = tokens >= 100 ? Math.round(tokens / 10) * 10 : tokens;
  return `about ${TOKENS.format(rounded).replace('K', 'k')}`;
}

/** What lorebook lists say: "140 entries, about 18.2k tokens". */
export function bookSizeText(entries: number, tokens: number): string {
  const count = entries === 1 ? '1 entry' : `${entries} entries`;
  return entries > 0 ? `${count}, ${aboutTokens(tokens)} tokens` : count;
}

function groupText(entries: number, tokens: number): string {
  const text = bookSizeText(entries, tokens);
  return entries > 1 ? `${text}, ${aboutTokens(Math.round(tokens / entries))} each` : text;
}

/** From this share of the context on, entries that ignore the budget get a mark. */
const LARGE_IGNORE_SHARE = 0.1;

export interface BookSizeLines {
  total: string;
  /** Entries without a trigger, beside the chat's lore limit when it is known. */
  always: string;
  ignoreBudget: string;
  /** Why the ignore-budget entries are marked; empty when they are not. */
  large: string;
}

export function bookSizeLines(
  size: BookSize,
  room: { contextSize?: number; loreLimit?: number } = {},
): BookSizeLines {
  const limit = room.loreLimit ? ` (this chat's lore limit: ${aboutTokens(room.loreLimit)})` : '';
  const share = room.contextSize ? size.ignore_budget_tokens / room.contextSize : 0;
  return {
    total: groupText(size.entries, size.tokens),
    always:
      size.always_entries > 0
        ? `Always active: ${groupText(size.always_entries, size.always_tokens)}${limit}`
        : '',
    ignoreBudget:
      size.ignore_budget_entries > 0
        ? `${IGNORE_BUDGET_LABEL}: ${groupText(size.ignore_budget_entries, size.ignore_budget_tokens)}`
        : '',
    large:
      share >= LARGE_IGNORE_SHARE
        ? `Together they can take ${Math.round(share * 100)}% of the context.`
        : '',
  };
}
