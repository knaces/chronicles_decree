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
  IGNORE_BUDGET_HELP,
  IGNORE_BUDGET_LABEL,
  LORE_SURFACES,
  entryComesAndGoes,
  normalizeLoreSpec,
  variantDefaults,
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
  const spec = normalizeLoreSpec(entry.spec, 'lorebook', entry.key);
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
export function nextEntryPosition(entries: readonly ChatLorebookEntry[]): number {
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
  const spec = normalizeLoreSpec(entry.spec, 'lorebook', entry.key);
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
  if (spec.on_turn_count !== undefined) {
    labels.push(spec.on_turn_count === 1 ? 'Every turn' : `Every ${spec.on_turn_count} turns`);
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
  return label.startsWith(IGNORE_BUDGET_LABEL) ? IGNORE_BUDGET_HELP : undefined;
}

/** How a starred entry differs from what "Add note" creates; empty for a plain note. */
export function noteDifferences(entry: LoreEntryText): string[] {
  const spec = normalizeLoreSpec(entry.spec, 'lorebook', entry.key);
  const plain = variantDefaults('starred');
  // None ticked means all of them.
  const everyReply = [0, LORE_SURFACES.length].includes(spec.surfaces.length);
  return [
    ...entryTriggers(entry),
    ...comesAndGoesLabels(spec),
    ...(isNormalEntry(entry) ? [NOT_TRANSIENT_LABEL] : []),
    ...(spec.ignore_budget ? [] : [`${IGNORE_BUDGET_LABEL} off`]),
    ...(spec.priority === plain.priority ? [] : [`Priority ${spec.priority}`]),
    ...(everyReply ? [] : ['Not for every reply']),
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

export const ALWAYS_ACTIVE_LABEL = 'Always active';

/** Every label of an entry for someone who only reads, "Always active" included. */
export function entryReadingLabels(entry: LoreEntryText, variant: EntryVariant = 'lorebook'): string[] {
  const spec = normalizeLoreSpec(entry.spec, variant, entry.key);
  const triggers = [...entryTriggers(entry, variant), ...comesAndGoesLabels(spec)];
  const labels = [
    ...(spec.ignore_budget ? [IGNORE_BUDGET_LABEL] : []),
    ...(spec.transient ? ['At the end'] : []),
  ];
  if (!spec.enabled) return ['Triggers off', ...triggers, ...labels];
  return [...(triggers.length > 0 ? triggers : [ALWAYS_ACTIVE_LABEL]), ...labels];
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

// --- Filters of the chat's entry list, beside the lorebooks themselves ---------

export const ALL_ENTRIES = '*';
export const CHANGED_ENTRIES = '*changed';
export const REMOVED_ENTRIES = '*removed';
