// Every lorebook entry of the open chat, whoever owns it: the chat's own ones,
// and those of its universe and of the attached library lorebooks with this
// chat's changes over them. Nothing here writes to a universe or the library.
import { computed, watch } from 'vue';
import { createSharedComposable } from '@vueuse/core';
import { useToast } from '@nuxt/ui/composables/useToast';
import { useChatCard } from '@/composables/chat-card';
import { useChatSettingSaver } from '@/composables/chat-switches';
import { normalizeLoreSpec } from '@/composables/entry-form';
import type { LoreSpecValue } from '@/composables/entry-form';
import { applyPatch, changedFields, loreEntryId, readLoreChanges } from '@/composables/lore-changes';
import type { LoreEntryChange } from '@/composables/lore-changes';
import type { ChatLorebookEntry, StarredEntry } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { entityDisplayName } from '@/shared/entities';
import { useChatLoreStore, useChatStore, useCollectionsStore, useLibraryStore } from '@/stores';
import { isRecord } from '@/stores/helpers';

export const CHAT_SOURCE = 'chat';
export const UNIVERSE_SOURCE = 'universe';

/** Where entries of the chat come from; `id` is `chat`, `universe` or a library book. */
export interface LoreSource {
  id: string;
  name: string;
}

export interface LoreRow {
  /** `chat:<id>`, `card:<key>` or `book:<id>`; the server names entries alike. */
  ref: string;
  source: LoreSource;
  key: string;
  /** What this chat uses, its switch included. */
  spec: LoreSpecValue;
  /** The entry of the chat's own lorebook. */
  own?: ChatLorebookEntry;
  /** The entry as its lorebook has it; as the chat last saw it once it is gone there. */
  base: unknown;
  change?: LoreEntryChange;
  /** Taken out of this chat until the user brings it back. */
  removed: boolean;
  /** Its lorebook no longer has it; the chat keeps what it changed. */
  gone: boolean;
}

export function noteRef(note: Pick<StarredEntry, 'book_scope' | 'entry_id'>): string {
  const prefix = { universe: 'card', profile: 'book' }[note.book_scope] ?? 'chat';
  return `${prefix}:${note.entry_id}`;
}

export const useLoreRows = createSharedComposable(() => {
  const chat = useChatStore();
  const lore = useChatLoreStore();
  const collections = useCollectionsStore();
  const library = useLibraryStore();
  const toast = useToast();
  const { saving, store } = useChatSettingSaver();
  /** Save chat settings; an empty value is cleared. `label` names it when that fails. */
  function save(values: Record<string, object>, name: string, label: string): Promise<boolean> {
    const kept = Object.entries(values).map(([key, value]) => [key, Object.keys(value).length > 0 ? value : null]);
    return store(Object.fromEntries(kept), name, `${label} could not be saved`);
  }
  const { values, universeId, card, cardName } = useChatCard(() => chat.activeChatId ?? '');

  const attached = computed(() => {
    const refs = values.value['lorebook.refs'];
    return Array.isArray(refs) ? refs.filter((id): id is string => typeof id === 'string') : [];
  });
  watch(universeId, (id) => id && void collections.ensureLoaded('universes'), { immediate: true });
  watch(
    () => attached.value.join('|'),
    () => {
      if (attached.value.length === 0) return;
      void collections.ensureLoaded('lorebooks');
      for (const id of attached.value) void library.loadLorebookEntries(id);
    },
    { immediate: true },
  );

  const changes = computed(() => readLoreChanges(values.value['lorebook.changes']));
  const switches = computed(() => {
    const stored = values.value['toggles.lore_entries'];
    return isRecord(stored) ? (stored as Record<string, boolean>) : {};
  });

  const books = computed<LoreSource[]>(() =>
    attached.value.flatMap((id) => {
      const book = collections.lorebooks?.find((item) => item.id === id);
      return book ? [{ id, name: entityDisplayName(book) || id }] : [];
    }),
  );
  const universe = computed<LoreSource>(() => ({ id: UNIVERSE_SOURCE, name: cardName.value }));

  function inherited(source: LoreSource, prefix: string, entries: { id: string; key: string; spec: unknown }[]): LoreRow[] {
    const row = (ref: string, key: string, base: unknown, gone: boolean): LoreRow => {
      const change = changes.value[ref];
      const stored = isRecord(base) ? base : {};
      const spec = normalizeLoreSpec(change?.spec ? applyPatch(stored, change.spec) : stored, 'lorebook', key);
      spec.enabled = switches.value[ref] ?? spec.enabled;
      return { ref, source, key, spec, base, change, removed: change?.removed === true, gone };
    };
    const there = new Set(entries.map((entry) => prefix + entry.id));
    return [
      ...entries.map((entry) => row(prefix + entry.id, entry.key, entry.spec, false)),
      ...Object.entries(changes.value).flatMap(([ref, change]) =>
        change.book === source.id && ref.startsWith(prefix) && !change.removed && !there.has(ref)
          ? [row(ref, change.name, change.base, true)]
          : [],
      ),
    ];
  }

  const own = computed<LoreRow[]>(() =>
    lore.entries.map((entry) => ({
      ref: `chat:${entry.id}`,
      source: { id: CHAT_SOURCE, name: 'This chat' },
      key: entry.key,
      spec: normalizeLoreSpec(entry.spec, 'lorebook', entry.key),
      own: entry,
      base: entry.spec,
      removed: false,
      gone: false,
    })),
  );
  const shared = computed<LoreRow[]>(() => {
    // A card or book that is not read yet would make every change look orphaned.
    const byPosition = <Entry extends { position: number }>(list: readonly Entry[]) =>
      [...list].sort((a, b) => a.position - b.position);
    return [
      ...(card.value
        ? inherited(
            universe.value,
            'card:',
            byPosition(card.value.data?.lorebook ?? []).map((entry) => ({ ...entry, id: loreEntryId(entry) })),
          )
        : []),
      ...books.value.flatMap((book) => {
        const entries = library.entriesForBook(book.id);
        const size = collections.lorebooks?.find((item) => item.id === book.id)?.size?.entries ?? 0;
        return entries.length === 0 && size > 0 ? [] : inherited(book, 'book:', byPosition(entries));
      }),
    ];
  });
  const rows = computed(() => [...own.value, ...shared.value]);
  const byRef = computed(() => new Map(rows.value.map((row) => [row.ref, row])));
  const rowOf = (ref: string): LoreRow | undefined => byRef.value.get(ref);
  /** The universe when it has a lorebook, then the attached library lorebooks. */
  const sources = computed<LoreSource[]>(() => [
    ...(shared.value.some(({ source }) => source.id === UNIVERSE_SOURCE) ? [universe.value] : []),
    ...books.value,
  ]);

  // --- Changes -----------------------------------------------------------------

  function without<Value>(map: Record<string, Value>, ref: string): Record<string, Value> {
    const { [ref]: _, ...rest } = map;
    return rest;
  }
  function changesWith(ref: string, change: LoreEntryChange | undefined): Record<string, LoreEntryChange> {
    return change ? { ...changes.value, [ref]: change } : without(changes.value, ref);
  }
  /** The switches after turning `list` on or off; what a lorebook says itself is not kept. */
  function switchesWith(list: readonly LoreRow[], on: boolean): Record<string, boolean> {
    let next = switches.value;
    for (const row of list) {
      const initial = normalizeLoreSpec(row.base, 'lorebook', row.key).enabled;
      next = initial === on ? without(next, row.ref) : { ...next, [row.ref]: on };
    }
    return next;
  }

  function putOwn(row: LoreRow, spec: LoreSpecValue): Promise<boolean> {
    const entry = row.own!;
    return lore
      .updateEntry(entry.id, { expected_revision: entry.revision, key: entry.key, position: entry.position, spec })
      .then(Boolean);
  }

  function setOn(list: readonly LoreRow[], on: boolean): Promise<boolean> {
    const [row] = list;
    if (row?.own) return putOwn(row, { ...row.spec, enabled: on });
    return save({ 'toggles.lore_entries': switchesWith(list, on) }, list.length === 1 ? row!.ref : 'entries', 'The switch');
  }

  /** Keep the chat's version of an entry it does not own; one like the original is no change. */
  function saveChange(row: LoreRow, spec: LoreSpecValue): Promise<boolean> {
    const base = isRecord(row.base) ? row.base : {};
    const patch = changedFields(row.key, base, spec);
    // Without its original the entry lives on in the change alone.
    if (row.gone) patch.description = spec.description;
    const change =
      Object.keys(patch).length > 0 ? { name: row.key, book: row.source.id, base, spec: patch } : undefined;
    return save(
      { 'lorebook.changes': changesWith(row.ref, change), 'toggles.lore_entries': switchesWith([row], spec.enabled) },
      row.ref,
      row.key,
    );
  }

  /**
   * Change some settings of an entry over what is stored by now, so that text
   * saved meanwhile stays. In one of another lorebook only this chat changes.
   */
  function patchSettings(ref: string, patch: Record<string, unknown>): Promise<boolean> {
    const row = rowOf(ref);
    if (!row) return Promise.resolve(false);
    const changed = (spec: unknown): LoreSpecValue =>
      normalizeLoreSpec(applyPatch(isRecord(spec) ? spec : {}, patch), 'lorebook', row.key);
    return row.own ? lore.patchEntry(row.own.id, changed).then(Boolean) : saveChange(row, changed(row.spec));
  }

  function makeTransient(row: LoreRow): Promise<boolean> {
    const spec = { ...row.spec, transient: true };
    return row.own ? putOwn(row, spec) : saveChange(row, spec);
  }

  function put(row: LoreRow, change: LoreEntryChange | undefined): Promise<boolean> {
    return save({ 'lorebook.changes': changesWith(row.ref, change) }, row.ref, row.key);
  }
  /** Say what happened, with a way back. */
  function undoable(row: LoreRow, title: string, description: string): void {
    toast.add({
      title,
      description,
      color: 'neutral',
      actions: [
        { label: 'Undo', icon: icons.rotateCcw, color: 'neutral', variant: 'outline', onClick: () => void put(row, row.change) },
      ],
    });
  }
  async function reset(row: LoreRow): Promise<void> {
    if (!(await put(row, undefined))) return;
    undoable(
      row,
      `"${row.key}" is reset`,
      row.gone ? 'Its lorebook no longer has it, so it is gone from this chat too.' : `It is again as ${row.source.name} has it.`,
    );
  }
  async function remove(row: LoreRow): Promise<void> {
    const base = isRecord(row.base) ? row.base : {};
    const change = { ...(row.change ?? { name: row.key, book: row.source.id, base }), removed: true };
    if (!(await put(row, change))) return;
    undoable(row, `"${row.key}" is removed from this chat`, 'It stays out until you restore it, under Removed in the lorebook.');
  }
  /** Bring a removed entry back, with the changes it had. */
  function restore(row: LoreRow): Promise<boolean> {
    const { removed: _, ...change } = row.change!;
    return put(row, change.spec ? change : undefined);
  }

  // --- Library lorebooks ---------------------------------------------------------

  function setAttached(ids: string[], label: string): Promise<boolean> {
    return save({ 'lorebook.refs': ids }, 'refs', label);
  }
  const attach = (id: string, name: string): Promise<boolean> => setAttached([...attached.value, id], name);
  async function detach(book: LoreSource): Promise<void> {
    const before = attached.value;
    if (!(await setAttached(before.filter((id) => id !== book.id), book.name))) return;
    toast.add({
      title: `${book.name} is no longer used in this chat`,
      description: 'It stays in your library. What this chat changed in it is kept for when you attach it again.',
      color: 'neutral',
      actions: [
        { label: 'Undo', icon: icons.rotateCcw, color: 'neutral', variant: 'outline', onClick: () => void setAttached(before, book.name) },
      ],
    });
  }

  // --- Stars -----------------------------------------------------------------------

  const starOf = (row: LoreRow): StarredEntry | undefined => lore.starred.find((note) => noteRef(note) === row.ref);
  function star(row: LoreRow): Promise<StarredEntry | null> {
    return lore.createStarred({
      book_scope: row.own ? 'chat' : row.source.id === UNIVERSE_SOURCE ? 'universe' : 'profile',
      lorebook_id: row.own || row.source.id === UNIVERSE_SOURCE ? '' : row.source.id,
      entry_id: row.ref.slice(row.ref.indexOf(':') + 1),
      title: '',
      text: '',
      comment: '',
    });
  }

  /** Where the entry itself is edited, for every chat that uses it. */
  function libraryPath(source: LoreSource): string {
    return source.id === UNIVERSE_SOURCE
      ? `/library/universes/${encodeURIComponent(universeId.value)}`
      : `/library/lorebooks/${encodeURIComponent(source.id)}`;
  }

  return {
    rows, rowOf, sources, attached, universeId, saving,
    setOn, saveChange, patchSettings, makeTransient, reset, remove, restore,
    attach, detach, starOf, star, libraryPath,
  };
});

/** "31 of 37 on" */
export function onText(rows: readonly LoreRow[]): string {
  const used = rows.filter((row) => !row.removed);
  return `${used.filter((row) => row.spec.enabled).length} of ${used.length} on`;
}
