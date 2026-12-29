import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { BehaviorSubject, of, startWith, switchMap } from 'rxjs';
import { sync } from '@/sync';
import type { NoteEdit, NoteText, RecordDoc, RecordKind } from '@/sync';
import type {
  ChatLorebookEntry,
  ChatLorebookEntryCreateRequestStrict,
  ChatLorebookEntryUpdateRequestStrict,
  ChatLorebookResponse,
  StarredCreateRequestStrict,
  StarredListResponse,
  BundleImportResponse,
  JSONBundle,
  StarredEntry,
  StarredPatchRequestStrict,
} from '../contracts/wire.generated';
import { useChatStore } from './chat';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { createLatestRequest } from './resource';
import type { UiError } from './types';

// The lorebook of the open chat and its notes, which are starred entries. Both
// read the mirrored records of that chat (`chat_lorebook`, `starred`).
// Mutations only call the sync facade, which mirrors what they changed;
// conflicts surface inline and refresh.

export interface ChatLore {
  starred: StarredEntry[];
  lorebook: ChatLorebookResponse;
}

/** A note as the chat shows it: the stored one under the text being typed. */
export type ChatNote = StarredEntry & {
  edit?: NoteEdit;
  /** The character a note the server has not got yet is about. */
  about?: string;
};

function normalizeChatId(id: string | null | undefined): string | null {
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** A note the server does not know yet: only what was typed. */
export function newNote(edit: { id: string; title?: string; text?: string; character_id?: string }): ChatNote {
  return {
    entry_id: '',
    lorebook_id: '',
    book_scope: 'chat',
    position: 0,
    enabled: true,
    comment: '',
    missing: false,
    created_at: 0,
    updated_at: 0,
    revision: 0,
    id: edit.id,
    title: edit.title ?? '',
    text: edit.text ?? '',
    ...(edit.character_id ? { about: edit.character_id } : {}),
    ...('create' in edit ? { edit: edit as NoteEdit } : {}),
  };
}

export const useChatLoreStore = defineStore('chatLore', () => {
  const chat = useChatStore();
  const activeChatId = computed<string | null>(() => normalizeChatId(chat.activeChatId));

  // Books, their entries, and starred entries load together as one request; the
  // newest one wins. A mutation's error stands over a later load's.
  const request = createLatestRequest();
  const mutationError = ref<UiError | null>(null);
  const error = computed<UiError | null>({
    get: () => mutationError.value ?? request.error.value,
    set: (next) => {
      mutationError.value = next;
      if (next === null) request.error.value = null;
    },
  });
  const loading = computed<boolean>(() => request.loading.value);

  const chatId$ = new BehaviorSubject<string | null>(null);
  let lastChatId: string | null = null;

  watch(
    activeChatId,
    (next) => {
      const normalized = next ?? null;
      if (normalized !== lastChatId) {
        lastChatId = normalized;
        request.reset();
        mutationError.value = null;
      }
      if (chatId$.value !== normalized) chatId$.next(normalized);
    },
    { immediate: true, flush: 'sync' },
  );

  /** A record of the open chat, by kind. */
  function ofChat<T>(kind: RecordKind) {
    return useObservable(
      chatId$.pipe(
        switchMap((id) =>
          id
            ? sync.observeRecord<T>(kind, id).pipe(startWith(undefined as RecordDoc<T> | undefined))
            : of(undefined as RecordDoc<T> | undefined),
        ),
      ),
      {
        initialValue: undefined as RecordDoc<T> | undefined,
        onError: (err: unknown) => {
          error.value = toUiError(err);
        },
      },
    );
  }
  const lorebookObs = ofChat<ChatLorebookResponse>('chat_lorebook');
  const starredObs = ofChat<StarredListResponse>('starred');

  const noteEditsObs = useObservable(
    chatId$.pipe(switchMap((id) => (id ? sync.observeNoteEdits(id).pipe(startWith([])) : of([])))),
    { initialValue: [] as NoteEdit[], onError: (err: unknown) => (error.value = toUiError(err)) },
  );

  // --- Derived mirrors -------------------------------------------------------

  /** The entries of the chat's lorebook, sorted `(position, id)`. */
  const entries = computed<ChatLorebookEntry[]>(() =>
    [...(lorebookObs.value?.data?.entries ?? [])].sort(
      (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    ),
  );
  /** What the chat's lorebook holds, as the server counts it. */
  const size = computed(() => lorebookObs.value?.data?.size ?? undefined);

  /** Starred entries in server order from the cached `starred` record. */
  const starred = computed<StarredEntry[]>(() => {
    const notes = starredObs.value?.data?.notes;
    return Array.isArray(notes) ? notes : [];
  });

  /** The stored notes with their typed text, then those the server has not got yet. */
  const notes = computed<ChatNote[]>(() => {
    const edits = new Map(noteEditsObs.value.map((edit) => [edit.id, edit]));
    const stored = starred.value.map((note) => {
      const edit = edits.get(note.id);
      edits.delete(note.id);
      return edit ? { ...note, title: edit.title ?? note.title, text: edit.text ?? note.text, edit } : note;
    });
    const added = [...edits.values()].filter((edit) => edit.create).map((edit) => newNote(edit));
    return [...stored, ...added];
  });

  // --- Loads -----------------------------------------------------------------

  function isActive(id: string): boolean {
    return activeChatId.value === id;
  }

  async function read(id: string): Promise<ChatLore> {
    const [starredRes, lorebook] = await Promise.all([
      sync.chats.starredList(id),
      sync.chats.lorebook.get(id),
    ]);
    return { starred: starredRes.notes ?? [], lorebook };
  }

  /** Read the open chat's whole lore; null when it failed or was superseded. */
  function load(chatIdArg?: string): Promise<ChatLore | null> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id || !isActive(id)) return Promise.resolve(null);
    mutationError.value = null;
    return run(id);
  }

  function run(id: string): Promise<ChatLore | null> {
    return request.run(
      () => read(id),
      () => {},
      () => isActive(id),
    );
  }

  // --- Mutations -------------------------------------------------------------

  /** Post-conflict refresh; the conflict error stands over the load's. */
  function scheduleConflictRefresh(): void {
    const id = activeChatId.value;
    if (id) void run(id);
  }

  /** Whoever waited for something first names the chat, as another may be open by now. */
  async function mutate<T>(run: (chatId: string) => Promise<T>, id = activeChatId.value): Promise<T | null> {
    if (!id) return null;
    error.value = null;
    const result = await runStoreMutation(() => run(id), {
      isCurrent: () => isActive(id),
      onSuccess: () => {
        error.value = null;
      },
      onError: (ui) => {
        error.value = ui;
      },
      onConflict: (ui) => {
        error.value = ui;
        scheduleConflictRefresh();
      },
    });
    return result.ok ? result.value : null;
  }

  /** The lorebook as a bundle; the component downloads it. */
  async function exportLorebook(): Promise<JSONBundle | null> {
    return mutate((id) => sync.chats.lorebook.export(id));
  }

  /** A copy of the lorebook in the library, for other chats. */
  async function copyToLibrary(): Promise<BundleImportResponse | null> {
    return mutate((id) => sync.chats.lorebook.copy(id));
  }

  async function createStarred(input: StarredCreateRequestStrict): Promise<StarredEntry | null> {
    return mutate((id) => sync.chats.starredCreate(id, input));
  }

  async function updateStarred(
    noteId: string,
    body: StarredPatchRequestStrict,
  ): Promise<StarredEntry | null> {
    return mutate((id) => sync.chats.starredUpdate(id, noteId, body));
  }

  /** Keep typed text of a note, creating the note `noteId` names, about `characterId` if any, when it is new. */
  async function writeNote(noteId: string, typed: NoteText, characterId?: string): Promise<boolean> {
    const create = !starred.value.some((note) => note.id === noteId);
    const written = await mutate(async (id) => {
      await sync.chats.starredWrite(id, noteId, {
        ...typed,
        create,
        ...(create && characterId ? { character_id: characterId } : {}),
      });
      return true;
    });
    return written === true;
  }

  /**
   * Remove a star, with whatever was typed and not sent; the entry stays.
   * `withEntry` deletes the entry of the chat's lorebook too.
   */
  async function deleteNote(note: ChatNote, withEntry = false): Promise<boolean> {
    const chatId = activeChatId.value;
    const stored = starred.value.some((item) => item.id === note.id);
    if (chatId) await sync.chats.starredForget(chatId, note.id);
    if (!stored) return true;
    const res = await mutate(async (id) => {
      await sync.chats.starredDelete(id, note.id, {
        expected_revision: note.revision,
        ...(withEntry ? { with_entry: true } : {}),
      });
      return true;
    }, chatId);
    return res === true;
  }

  async function reorderStarred(ids: string[], chatId?: string | null): Promise<StarredEntry[] | null> {
    const res = await mutate((id) => sync.chats.starredReorder(id, { ids }), chatId ?? undefined);
    return res ? (res.notes ?? []) : null;
  }

  async function createEntry(
    body: ChatLorebookEntryCreateRequestStrict,
    chatId?: string,
  ): Promise<ChatLorebookEntry | null> {
    return mutate((id) => sync.chats.lorebook.entries.create(id, body), chatId);
  }

  async function updateEntry(
    entryId: string,
    body: ChatLorebookEntryUpdateRequestStrict,
  ): Promise<ChatLorebookEntry | null> {
    return mutate((id) => sync.chats.lorebook.entries.update(id, entryId, body));
  }

  /** Update an entry from what is stored by then: one saved meanwhile is read again and changed. */
  async function patchEntry(
    entryId: string,
    change: (spec: unknown) => ChatLorebookEntryUpdateRequestStrict['spec'],
  ): Promise<ChatLorebookEntry | null> {
    return mutate(async (id) => {
      const put = (list: readonly ChatLorebookEntry[]): Promise<ChatLorebookEntry> => {
        const entry = list.find((item) => item.id === entryId);
        if (!entry) throw new Error('This entry was deleted.');
        const { key, position, revision, spec, character_id } = entry;
        return sync.chats.lorebook.entries.update(id, entryId, {
          expected_revision: revision,
          key,
          position,
          character_id,
          spec: change(spec),
        });
      };
      try {
        return await put(entries.value);
      } catch (err) {
        if (toUiError(err).code !== 'conflict') throw err;
        return put((await sync.chats.lorebook.get(id)).entries ?? []);
      }
    });
  }

  async function deleteEntry(entryId: string, expectedRevision: number): Promise<boolean> {
    const res = await mutate(async (id) => {
      await sync.chats.lorebook.entries.delete(id, entryId, { expected_revision: expectedRevision });
      return true;
    });
    return res === true;
  }

  function clearError(): void {
    error.value = null;
  }

  return {
    exportLorebook,
    copyToLibrary,
    // context
    activeChatId,
    // derived
    entries,
    size,
    starred,
    notes,
    loading,
    error,
    // loads
    load,
    // starred mutations
    createStarred,
    updateStarred,
    writeNote,
    deleteNote,
    reorderStarred,
    // entry mutations
    createEntry,
    updateEntry,
    patchEntry,
    deleteEntry,
    // errors
    clearError,
  };
});
