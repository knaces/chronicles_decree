// Pure selection, sorting, payload, and badge helpers for the chat lore
// panel (starred entries + chat lorebooks). No store/DOM access so unit tests
// can exercise the logic directly; persistence stays in `stores/chatLore.ts`.

import type {
  BookSize,
  ChatLorebookEntry,
  EntryRecord,
  LorebookEntryUpdateRequestStrict,
  StarredEntry,
  StarredPatchRequestStrict,
} from '@/contracts/wire.generated';
import {
  DEFAULT_PRIORITY,
  IGNORE_BUDGET_HELP,
  IGNORE_BUDGET_LABEL,
  LORE_SURFACES,
  entryComesAndGoes,
  entryHasNoTrigger,
  entryIsSecret,
  normalizeLoreSpec,
} from '@/composables/entry-form';
import type { EntryVariant, LoreSpecValue } from '@/composables/entry-form';
import { idsAfterMove } from '@/shared/list-order';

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

/** Said once for a profile, when its first normal entry gets a star. */
export const NORMAL_ENTRY_HINT =
  "It isn't meant for constant edits: each one adds another updated copy to the prompt. Switch it to transient if you plan to edit it often.";
/** What the "Not transient" label of a starred entry says. */
const NOT_TRANSIENT_HELP = 'Each edit adds another updated copy to the prompt. Transient is better for text you edit often.';
const NOT_TRANSIENT_LABEL = 'Not transient';

/** Whether the entry joins the part of the prompt that stays: neither transient nor by chance. */
export function isNormalEntry(entry: LoreEntryText): boolean {
  const spec = normalizeLoreSpec(entry.spec, 'lorebook');
  return !spec.transient && spec.probability === undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareIds(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Starred entries in deterministic server order `(position, id)`; input untouched. */
export function sortStarredEntries(notes: readonly StarredEntry[]): StarredEntry[] {
  return [...notes].sort((a, b) => a.position - b.position || compareIds(a, b));
}

/** Next append position: max existing position + 1, or 0 when empty. */
export function nextEntryPosition(entries: readonly Pick<ChatLorebookEntry, 'position'>[]): number {
  let max = -1;
  for (const entry of entries) {
    if (Number.isInteger(entry.position) && entry.position > max) max = entry.position;
  }
  return max + 1;
}

export function buildStarredEnabledPatch(
  note: StarredEntry,
  enabled: boolean,
): StarredPatchRequestStrict {
  return { expected_revision: note.revision, enabled };
}

export function buildStarredCommentPatch(
  note: StarredEntry,
  comment: string,
): StarredPatchRequestStrict {
  return { expected_revision: note.revision, comment: comment.trim() };
}

/** The step the server leaves between the priorities of notes. */
const NOTE_STEP = 100;

/**
 * The priority that puts one entry before another (null: last) in a list that is
 * in prompt order; undefined when the one it has fits there.
 */
export function priorityAfterMove(
  list: readonly { id: string; priority: number }[],
  id: string,
  beforeId: string | null,
): number | undefined {
  const moved = list.find((item) => item.id === id);
  if (!moved || beforeId === id) return undefined;
  const rest = list.filter((item) => item !== moved);
  const found = rest.findIndex((item) => item.id === beforeId);
  const at = found < 0 ? rest.length : found;
  const before = rest[at - 1]?.priority;
  const after = rest[at]?.priority;
  if ((before ?? -Infinity) <= moved.priority && moved.priority <= (after ?? Infinity)) return undefined;
  if (before === undefined) return after! - NOTE_STEP;
  if (after === undefined) return before + NOTE_STEP;
  return Math.floor((before + after) / 2);
}

/** Full id list with `noteId` placed before `beforeId` (null = last); null when that changes nothing. */
export function noteIdsAfterMove(
  notes: readonly StarredEntry[],
  noteId: string,
  beforeId: string | null,
): string[] | null {
  return idsAfterMove(sortStarredEntries(notes).map((note) => note.id), noteId, beforeId);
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

/**
 * Library entry body with `enabled` set and everything else as it is, unknown
 * spec keys included. The stored spec is never mutated.
 */
export function buildEntryToggleUpdateBody(
  entry: Pick<EntryRecord, 'key' | 'position' | 'revision' | 'spec'>,
  enabled: boolean,
): LorebookEntryUpdateRequestStrict {
  const spec = normalizeLoreSpec(entry.spec, 'lorebook');
  spec.enabled = enabled;
  return { expected_revision: entry.revision, key: entry.key, position: entry.position, spec };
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

/** Shown when an entry changed while its editor was open; the next save replaces it. */
export const ENTRY_CONFLICT_MESSAGE =
  'This entry was changed somewhere else. Save again to replace that change with your text, or cancel to keep it.';

export function entryKeywords(entry: LoreEntryText, variant: EntryVariant = 'lorebook'): string[] {
  return normalizeLoreSpec(entry.spec, variant).match.keyword.list;
}

export function entryDescription(entry: LoreEntryText): string {
  const spec = entry.spec;
  if (!isPlainObject(spec) || typeof spec.description !== 'string') return '';
  return spec.description;
}

/** The label of an entry whose cadence is 1: the one way to be always there. */
export const EVERY_TURN_LABEL = 'Every turn';
const NO_TRIGGER_LABEL = 'No trigger on';
const SECRET_LABEL = 'Own replies only';

/** What decides that an entry joins the prompt. */
function entryTriggers(entry: LoreEntryText, variant: EntryVariant = 'lorebook'): string[] {
  const spec = normalizeLoreSpec(entry.spec, variant);
  if (entryHasNoTrigger(spec)) return [NO_TRIGGER_LABEL];
  const labels: string[] = [];
  if (spec.match.keyword.list.length > 0) labels.push('Keyword');
  if (spec.match.relevance) labels.push('Relevance');
  if (spec.on_turn_count > 0) {
    labels.push(spec.on_turn_count === 1 ? EVERY_TURN_LABEL : `Every ${spec.on_turn_count} turns`);
  }
  if (spec.probability !== undefined) labels.push(`${spec.probability}% chance`);
  return labels;
}

function comesAndGoesLabels(spec: LoreSpecValue): string[] {
  if (!entryComesAndGoes(spec)) return [];
  return [...(spec.sticky ? ['Stays a while'] : []), ...(spec.cooldown ? ['Does not repeat at once'] : [])];
}

/** Tooltip of a label from `entryLabels` or `noteDifferences`. */
export function entryLabelHelp(label: string): string | undefined {
  if (label === NOT_TRANSIENT_LABEL) return NOT_TRANSIENT_HELP;
  if (label === NO_TRIGGER_LABEL) return 'Every trigger is off, so it never joins. Cadence with 1 turn makes it join always.';
  if (label === SECRET_LABEL) {
    return "Only the AI's reply as this character gets it. The story, other members, world turns and suggestions do not.";
  }
  return label.startsWith(IGNORE_BUDGET_LABEL) ? IGNORE_BUDGET_HELP : undefined;
}

/** Labels that say an entry is not used the way one would expect. */
export function entryLabelColor(label: string): 'warning' | 'neutral' {
  return label === NO_TRIGGER_LABEL || label === SECRET_LABEL ? 'warning' : 'neutral';
}

/** Whether anything can bring the entry in: it is on and has a trigger. */
export function entryIsOn(entry: LoreEntryText): boolean {
  const spec = normalizeLoreSpec(entry.spec, 'lorebook');
  return spec.enabled && !entryHasNoTrigger(spec);
}

/** Notes start at 2000 and go up; 1000 is every other entry. A lower one was set by hand. */
const FIRST_NOTE_PRIORITY = 2000;

/** How a starred entry differs from what "Add note" creates; empty for a plain note. */
export function noteDifferences(entry: LoreEntryText): string[] {
  const spec = normalizeLoreSpec(entry.spec, 'lorebook');
  // None ticked means all of them.
  const everyReply = [0, LORE_SURFACES.length].includes(spec.surfaces.length);
  return [
    ...entryTriggers(entry).filter((label) => label !== EVERY_TURN_LABEL),
    ...comesAndGoesLabels(spec),
    ...(isNormalEntry(entry) ? [NOT_TRANSIENT_LABEL] : []),
    ...(spec.ignore_budget ? [] : [`${IGNORE_BUDGET_LABEL} off`]),
    ...(spec.priority === DEFAULT_PRIORITY || spec.priority >= FIRST_NOTE_PRIORITY ? [] : [`Priority ${spec.priority}`]),
    ...(entryIsSecret(spec) ? [SECRET_LABEL] : everyReply ? [] : ['Not for every reply']),
  ];
}

/** Labels of a lorebook entry row. */
export function entryLabels(entry: LoreEntryText): string[] {
  const flags = entrySpecFlags(entry);
  return [
    ...(entryIsSecret(normalizeLoreSpec(entry.spec, 'lorebook')) ? [SECRET_LABEL] : []),
    ...entryTriggers(entry),
    ...(flags.ignoreBudget ? [IGNORE_BUDGET_LABEL] : []),
    ...(flags.transient ? ['At the end'] : []),
  ];
}

/** Every label of an entry for someone who only reads. */
export function entryReadingLabels(entry: LoreEntryText, variant: EntryVariant = 'lorebook'): string[] {
  const spec = normalizeLoreSpec(entry.spec, variant);
  const triggers = [...entryTriggers(entry, variant), ...comesAndGoesLabels(spec)].filter(
    (label) => spec.enabled || label !== EVERY_TURN_LABEL,
  );
  const labels = [
    ...(entryIsSecret(spec) ? [SECRET_LABEL] : []),
    ...(spec.ignore_budget ? [IGNORE_BUDGET_LABEL] : []),
    ...(spec.transient ? ['At the end'] : []),
  ];
  return [...(spec.enabled ? [] : ['Triggers off']), ...triggers, ...labels];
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
  /** Entries that join every turn, beside the chat's lore limit when it is known. */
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
        ? `Every turn: ${groupText(size.always_entries, size.always_tokens)}${limit}`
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

// --- Filters of the chat's entry list, beside the lorebooks themselves ---------

export const ALL_ENTRIES = '*';
export const CHANGED_ENTRIES = '*changed';
export const REMOVED_ENTRIES = '*removed';

/** Whether a row belongs to a source, or to one of the filters above. */
export function entryMatchesSource(
  row: { source: { id: string }; removed: boolean; change?: unknown },
  by: string,
): boolean {
  if (by === REMOVED_ENTRIES) return row.removed;
  if (row.removed) return false;
  if (by === CHANGED_ENTRIES) return row.change !== undefined;
  return by === ALL_ENTRIES || row.source.id === by;
}
