// What one chat says differently about a lorebook entry it does not own (chat
// setting `lorebook.changes`): a patch over the entry as its lorebook has it now,
// or that the chat does not have it. The server applies the same rules
// (server/internal/lore/override.go).
import { entryFormOutput, entryHasNoTrigger, normalizeLoreSpec } from '@/composables/entry-form';
import type { LoreSpecValue } from '@/composables/entry-form';
import { isRecord } from '@/stores/helpers';

type Fields = Record<string, unknown>;

export interface LoreEntryChange {
  name: string;
  /** `universe` or a library book id. */
  book: string;
  /** The entry as it was when the chat changed it. */
  base: Fields;
  /** JSON merge patch: null takes a field out. */
  spec?: Fields;
  removed?: boolean;
}

/** What chats know an entry by: the id, which an entry of a card has once it is renamed. */
export const loreEntryId = (entry: { id?: string; key: string }): string => entry.id || entry.key;

export function applyPatch(base: Fields, patch: Fields): Fields {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else if (isRecord(value)) out[key] = applyPatch(isRecord(out[key]) ? out[key] : {}, value);
    else out[key] = value;
  }
  return out;
}

/** The patch that makes `to` of `from`. */
export function patchBetween(from: Fields, to: Fields): Fields {
  const patch: Fields = {};
  for (const key of Object.keys(from)) if (to[key] === undefined && from[key] !== undefined) patch[key] = null;
  for (const [key, value] of Object.entries(to)) {
    if (value === undefined) continue;
    const before = from[key];
    if (isRecord(value) && isRecord(before)) {
      const inner = patchBetween(before, value);
      if (Object.keys(inner).length > 0) patch[key] = inner;
    } else if (JSON.stringify(value) !== JSON.stringify(before)) patch[key] = value;
  }
  return patch;
}

/** What the chat's text changes of `source`, both in full so that defaults do not count. */
export function changedFields(key: string, source: unknown, spec: LoreSpecValue): Fields {
  const full = (value: unknown): Fields =>
    entryFormOutput({ key, spec: normalizeLoreSpec(value, 'lorebook') }, 'lorebook').spec as unknown as Fields;
  const { enabled: _, ...patch } = patchBetween(full(source), full(spec));
  // An entry that names no trigger joins every turn, so "none" has to be said.
  if (entryHasNoTrigger(spec)) patch.on_turn_count = 0;
  return patch;
}

/** The stored changes by entry name; anything malformed is left out. */
export function readLoreChanges(stored: unknown): Record<string, LoreEntryChange> {
  if (!isRecord(stored)) return {};
  return Object.fromEntries(
    Object.entries(stored).filter(([, change]) => isRecord(change) && isRecord(change.base)),
  ) as unknown as Record<string, LoreEntryChange>;
}
