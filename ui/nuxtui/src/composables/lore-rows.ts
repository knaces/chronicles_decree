// Every lorebook entry of the open chat, whoever owns it: the chat's own ones,
// and those of its universe, of the characters in the party and of the attached
// library lorebooks with this chat's changes over them. Nothing here writes to a universe or the library.
import { computed, watch } from 'vue';
import { createSharedComposable } from '@vueuse/core';
import { useChatCard } from '@/composables/chat-card';
import { useChatToast } from '@/composables/chat-toast';
import { useChatSettingSaver } from '@/composables/chat-switches';
import { normalizeLoreSpec } from '@/composables/entry-form';
import type { LoreSpecValue } from '@/composables/entry-form';
import { applyPatch, changedFields, loreEntryId, readLoreChanges } from '@/composables/lore-changes';
import { entryIsOn } from '@/components/panels/lore-helpers';
import type { LoreEntryChange } from '@/composables/lore-changes';
import type { ChatLorebookEntry, StarredEntry } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { entityDisplayName } from '@/shared/entities';
import { useChatLoreStore, useChatStore, useCollectionsStore, useLibraryStore } from '@/stores';
import { isRecord } from '@/stores/helpers';

export const CHAT_SOURCE = 'chat';
export const UNIVERSE_SOURCE = 'universe';

/** Where entries of the chat come from; `id` is `chat`, `universe`, or that of a character or a library book. */
export interface LoreSource {
  id: string;
  name: string;
  kind: 'chat' | 'universe' | 'character' | 'book';
}

export interface LoreCharacter {
  id: string;
  name: string;
  /** Not in the party, so entries about them rest. */
  away: boolean;
}

export interface LoreRow {
  /** `chat:<id>`, `card:<key>`, `character:<id>:<key>` or `book:<id>`; the server names entries alike. */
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
  /** Whom the entry is about: the character it belongs to, or the one a note was made for. */
  character?: LoreCharacter;
}

export function noteRef(note: Pick<StarredEntry, 'book_scope' | 'entry_id' | 'lorebook_id'>): string {
  if (note.book_scope === 'character') return `character:${note.lorebook_id}:${note.entry_id}`;
  const prefix = { universe: 'card', profile: 'book' }[note.book_scope] ?? 'chat';
  return `${prefix}:${note.entry_id}`;
}

export const useLoreRows = createSharedComposable(() => {
  const chat = useChatStore();
  const lore = useChatLoreStore();
  const collections = useCollectionsStore();
  const library = useLibraryStore();
  const chatToast = useChatToast();
  const { saving, store, storeNext } = useChatSettingSaver();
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
  /** The characters in the party, the user's persona included. */
  const cast = computed(() => {
    const members = chat.party?.members ?? [];
    return [...new Set([...members, ...(chat.party ? [chat.party.user] : [])].map((one) => one.character_id).filter(Boolean))];
  });
  watch(
    () => cast.value.length > 0 || lore.entries.some((entry) => entry.character_id),
    (needed) => needed && void collections.ensureLoaded('characters'),
    { immediate: true },
  );
  function characterOf(id: string): LoreCharacter {
    const sheet = collections.characters?.find((item) => item.id === id);
    const inParty = chat.party?.members.find((member) => member.character_id === id);
    return {
      id,
      name: (sheet && entityDisplayName(sheet)) || inParty?.name || 'A character no longer in your library',
      away: chat.party != null && !cast.value.includes(id),
    };
  }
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
      return book ? [{ id, name: entityDisplayName(book) || id, kind: 'book' as const }] : [];
    }),
  );
  const universe = computed<LoreSource>(() => ({ id: UNIVERSE_SOURCE, name: cardName.value, kind: 'universe' }));

  function inherited(source: LoreSource, prefix: string, entries: { id: string; key: string; spec: unknown }[]): LoreRow[] {
    const about = source.kind === 'character' ? { character: characterOf(source.id) } : {};
    const row = (ref: string, key: string, base: unknown, gone: boolean): LoreRow => {
      const change = changes.value[ref];
      const stored = isRecord(base) ? base : {};
      const spec = normalizeLoreSpec(change?.spec ? applyPatch(stored, change.spec) : stored, 'lorebook');
      spec.enabled = switches.value[ref] ?? spec.enabled;
      return { ref, source, key, spec, base, change, removed: change?.removed === true, gone, ...about };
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
      source: { id: CHAT_SOURCE, name: 'This chat', kind: 'chat' },
      key: entry.key,
      spec: normalizeLoreSpec(entry.spec, 'lorebook'),
      own: entry,
      base: entry.spec,
      removed: false,
      gone: false,
      ...(entry.character_id ? { character: characterOf(entry.character_id) } : {}),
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
      ...cast.value.flatMap((id) => {
        const sheet = collections.characters?.find((item) => item.id === id);
        if (!sheet) return [];
        const source: LoreSource = { id, name: characterOf(id).name, kind: 'character' };
        return inherited(
          source,
          `character:${id}:`,
          byPosition(sheet.data?.entries ?? []).map((entry) => ({ ...entry, id: loreEntryId(entry) })),
        );
      }),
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
  /** The lorebooks beside the chat's own, also those without an entry: universe, attached ones, characters. */
  const sources = computed<LoreSource[]>(() => [
    ...(card.value ? [universe.value] : []),
    ...books.value,
    ...cast.value.flatMap((id) =>
      collections.characters?.some((item) => item.id === id) ? [{ id, name: characterOf(id).name, kind: 'character' as const }] : [],
    ),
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
      const initial = normalizeLoreSpec(row.base, 'lorebook').enabled;
      next = initial === on ? without(next, row.ref) : { ...next, [row.ref]: on };
    }
    return next;
  }

  function putOwn(row: LoreRow, spec: LoreSpecValue): Promise<boolean> {
    const entry = row.own!;
    return lore
      .updateEntry(entry.id, {
        expected_revision: entry.revision,
        key: entry.key,
        position: entry.position,
        character_id: entry.character_id,
        spec,
      })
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
      normalizeLoreSpec(applyPatch({ ...normalizeLoreSpec(spec, 'lorebook') }, patch), 'lorebook');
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
  function undoable(chatId: string | null, row: LoreRow, title: string, description: string): void {
    chatToast(chatId, {
      title,
      description,
      color: 'neutral',
      actions: [
        { label: 'Undo', icon: icons.rotateCcw, color: 'neutral', variant: 'outline', onClick: () => void put(row, row.change) },
      ],
    });
  }
  async function reset(row: LoreRow): Promise<void> {
    const chatId = chat.activeChatId;
    if (!(await put(row, undefined))) return;
    undoable(
      chatId,
      row,
      `"${row.key}" is reset`,
      row.gone ? 'Its lorebook no longer has it, so it is gone from this chat too.' : `It is again as ${row.source.name} has it.`,
    );
  }
  async function remove(row: LoreRow): Promise<void> {
    const base = isRecord(row.base) ? row.base : {};
    const change = { ...(row.change ?? { name: row.key, book: row.source.id, base }), removed: true };
    const chatId = chat.activeChatId;
    if (!(await put(row, change))) return;
    undoable(chatId, row, `"${row.key}" is removed from this chat`, 'It stays out until you restore it, under Removed in the lorebook.');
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
  function attach(id: string, name: string): Promise<boolean> {
    return storeNext(() => ({ 'lorebook.refs': [...attached.value, id] }), 'refs', `${name} could not be saved`);
  }
  async function detach(book: LoreSource): Promise<void> {
    const before = attached.value;
    const chatId = chat.activeChatId;
    if (!(await setAttached(before.filter((id) => id !== book.id), book.name))) return;
    chatToast(chatId, {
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
    const { kind, id } = row.source;
    const owned = kind === 'book' || kind === 'character';
    return lore.createStarred({
      book_scope: kind === 'book' ? 'profile' : kind,
      lorebook_id: owned ? id : '',
      entry_id: row.ref.slice(kind === 'character' ? `character:${id}:`.length : row.ref.indexOf(':') + 1),
      title: '',
      text: '',
      comment: '',
    });
  }

  /** Where the entry itself is edited, for every chat that uses it. */
  function libraryPath(source: LoreSource): string {
    if (source.kind === 'universe') return `/library/universes/${encodeURIComponent(universeId.value)}`;
    return `/library/${source.kind === 'character' ? 'characters' : 'lorebooks'}/${encodeURIComponent(source.id)}`;
  }

  return {
    rows, rowOf, sources, characterOf, attached, universeId, saving,
    setOn, saveChange, patchSettings, makeTransient, reset, remove, restore,
    attach, detach, starOf, star, libraryPath,
  };
});

/** Whether the AI can get it: switched on with a trigger, and not about someone who is not in the party. */
export function rowIsOn(row: LoreRow): boolean {
  return entryIsOn(row) && !row.character?.away;
}

/** "4 lorebooks, 52 of 58 entries on"; the chat's own always counts. */
export function loreSummary(rows: readonly LoreRow[]): string {
  const used = rows.filter((row) => !row.removed);
  const books = new Set([CHAT_SOURCE, ...used.map((row) => row.source.id)]).size;
  return `${books === 1 ? '1 lorebook' : `${books} lorebooks`}, ${used.filter(rowIsOn).length} of ${used.length} entries on`;
}

/** "31 of 37 on" */
export function onText(rows: readonly LoreRow[]): string {
  const used = rows.filter((row) => !row.removed);
  return `${used.filter(rowIsOn).length} of ${used.length} on`;
}
