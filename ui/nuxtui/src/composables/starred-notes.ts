// The starred entries of the open chat as its lists show them: in the order the
// prompt has them, by the character they are about, with the ones that are open
// kept for each chat in this browser. A note just added exists only here until
// it has text.
import { computed, ref } from 'vue';
import { useLocalStorage } from '@vueuse/core';
import { DEFAULT_PRIORITY } from '@/composables/entry-form';
import { noteRef, useLoreRows } from '@/composables/lore-rows';
import type { LoreCharacter, LoreRow } from '@/composables/lore-rows';
import { newNote, useChatLoreStore, useChatStore } from '@/stores';
import type { ChatNote } from '@/stores';
import { randomToken } from '@/shared/ids';
import { ownKey } from '@/shared/ui-id';

export interface StarredItem {
  note: ChatNote;
  /** The entry the star is on; none while a new note is on its way or once it is gone. */
  row: LoreRow | undefined;
  /** Whom it is about; empty for no one. */
  characterId: string;
  priority: number;
}

export interface StarredGroup {
  character: LoreCharacter | undefined;
  items: StarredItem[];
}

/** Chats whose open notes are remembered; the ones used longest ago go first. */
const REMEMBERED_CHATS = 50;
export const openNotes = useLocalStorage<Record<string, string[]>>(ownKey('chronicles-open-notes'), {});

/** `about` limits the list to one character, and is whom a new note is made for. */
export function useStarredNotes(about?: () => string) {
  const lore = useChatLoreStore();
  const chat = useChatStore();
  const { rowOf, characterOf } = useLoreRows();

  // --- Open and folded ---------------------------------------------------------

  const open = computed(() => new Set(openNotes.value[lore.activeChatId ?? ''] ?? []));
  function setOpen(ids: readonly string[], on: boolean): void {
    const chatId = lore.activeChatId;
    if (!chatId) return;
    const kept = [...open.value].filter((id) => !ids.includes(id));
    const { [chatId]: _, ...others } = openNotes.value;
    const chats = Object.entries(others).slice(1 - REMEMBERED_CHATS);
    openNotes.value = { ...Object.fromEntries(chats), [chatId]: on ? [...kept, ...ids] : kept };
  }

  // --- The list ------------------------------------------------------------------

  const blank = ref<{ id: string; characterId: string } | null>(null);
  const addedId = ref<string | null>(null);

  /** Every starred entry of the chat, in prompt order. */
  const all = computed<StarredItem[]>(() => {
    const notes =
      blank.value === null || lore.notes.some((note) => note.id === blank.value?.id)
        ? lore.notes
        : [...lore.notes, newNote({ id: blank.value.id, character_id: blank.value.characterId })];
    return notes
      .map((note) => {
        const row = note.entry_id ? rowOf(noteRef(note)) : undefined;
        // One the server has not got yet comes last there too.
        const priority = row?.spec.priority ?? (note.entry_id ? DEFAULT_PRIORITY : Infinity);
        return { note, row, characterId: row?.character?.id ?? note.about ?? '', priority };
      })
      .sort((a, b) => (a.priority === b.priority ? a.note.position - b.note.position : a.priority - b.priority));
  });
  const items = computed(() => (about ? all.value.filter((item) => item.characterId === about()) : all.value));
  /** The chat's own first, then one for each party member and for whoever else has notes. */
  const groups = computed<StarredGroup[]>(() => {
    const members = (chat.party?.members ?? []).map((member) => member.character_id).filter(Boolean);
    return [...new Set(['', ...members, ...items.value.map((item) => item.characterId)])].map((id) => ({
      character: id ? characterOf(id) : undefined,
      items: items.value.filter((item) => item.characterId === id),
    }));
  });

  // --- Add note --------------------------------------------------------------------

  /** A new note belongs to the chat; the character is only whom it is about. */
  function add(characterId = about?.() ?? ''): void {
    if (blank.value?.characterId !== characterId) blank.value = { id: randomToken(), characterId };
    addedId.value = blank.value.id;
    setOpen([blank.value.id], true);
  }
  /** Leaving a new note without typing takes it away again. */
  function leave(event: FocusEvent, note: ChatNote): void {
    if (note.id !== blank.value?.id) return;
    const card = event.currentTarget as HTMLElement;
    if (event.relatedTarget instanceof Node && card.contains(event.relatedTarget)) return;
    const typed = [...card.querySelectorAll<HTMLInputElement>('input, textarea')].some((field) => field.value.trim());
    const stored = lore.notes.some(({ id }) => id === note.id);
    if (typed && !stored) return;
    blank.value = null;
    if (!stored) setOpen([note.id], false);
  }

  return { all, items, groups, open, setOpen, addedId, add, leave };
}

export type StarredNotes = ReturnType<typeof useStarredNotes>;
