import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { BehaviorSubject, of, startWith, switchMap } from 'rxjs';
import { chatScopePrefix, sync } from '@/sync';
import type { NoteEdit, NoteText, RecordDoc } from '@/sync';
import type {
  ChatLorebook,
  ChatLorebookCreateRequestStrict,
  ChatLorebookEntry,
  ChatLorebookEntryCreateRequestStrict,
  ChatLorebookEntryUpdateRequestStrict,
  ChatLorebookResponse,
  ChatLorebookUpdateRequestStrict,
  StarredCreateRequestStrict,
  StarredListResponse,
  JSONBundle,
  StarredNote,
  StarredPatchRequestStrict,
} from '../contracts/wire.generated';
import { useChatStore } from './chat';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { createLatestRequest } from './resource';
import type { UiError } from './types';

// Chat-scoped lorebooks/entries/starred store bound to the active chat.
// Observables read the shared record mirrors: chat books (`chat_lorebook`
// keyed `<chat>:<book>`), chat entries (`chat_lorebook_entry` keyed
// `<chat>:<book>:<entry>`), and the cached `starred` record for the active
// chat. Mutations only call the sync facade RPCs (sync owns response/record
// mirroring and starred reconciliation); conflicts surface inline and refresh.

export interface ChatLore {
  starred: StarredNote[];
  books: ChatLorebookResponse[];
}

/** A note as the chat shows it: the stored one under the text being typed. */
export type ChatNote = StarredNote & { edit?: NoteEdit };

function normalizeChatId(id: string | null | undefined): string | null {
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** A note the server does not know yet: only what was typed. */
export function newNote(edit: { id: string; title?: string; text?: string }): ChatNote {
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
    ...('create' in edit ? { edit: edit as NoteEdit } : {}),
  };
}

export const useChatLoreStore = defineStore('chatLore', () => {
  const chat = useChatStore();
  const activeChatId = computed<string | null>(() => normalizeChatId(chat.activeChatId));

  // Books, their entries, and starred notes load together as one request; the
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

  const bookDocsObs = useObservable(sync.observeRecords<ChatLorebook>('chat_lorebook'), {
    initialValue: [] as RecordDoc<ChatLorebook>[],
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });
  const entryDocsObs = useObservable(sync.observeRecords<ChatLorebookEntry>('chat_lorebook_entry'), {
    initialValue: [] as RecordDoc<ChatLorebookEntry>[],
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });
  const starredObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync
              .observeRecord<StarredListResponse>('starred', id)
              .pipe(startWith(undefined as RecordDoc<StarredListResponse> | undefined))
          : of(undefined as RecordDoc<StarredListResponse> | undefined),
      ),
    ),
    {
      initialValue: undefined as RecordDoc<StarredListResponse> | undefined,
      onError: (err: unknown) => {
        error.value = toUiError(err);
      },
    },
  );

  const noteEditsObs = useObservable(
    chatId$.pipe(switchMap((id) => (id ? sync.observeNoteEdits(id).pipe(startWith([])) : of([])))),
    { initialValue: [] as NoteEdit[], onError: (err: unknown) => (error.value = toUiError(err)) },
  );

  // --- Derived mirrors -------------------------------------------------------

  /** Chat-scoped lorebooks sorted `(name, id)`. */
  const books = computed<ChatLorebook[]>(() => {
    const id = activeChatId.value;
    if (!id) return [];
    const prefix = chatScopePrefix(id);
    const list: ChatLorebook[] = [];
    for (const doc of bookDocsObs.value ?? []) {
      if (!doc.id.startsWith(prefix)) continue;
      if (doc.data && typeof doc.data === 'object') list.push(doc.data);
    }
    return list.sort((a, b) => {
      if (a.name !== b.name) return a.name < b.name ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  });

  /** Chat-scoped lorebook entries sorted `(book_id, position, id)`. */
  const entries = computed<ChatLorebookEntry[]>(() => {
    const id = activeChatId.value;
    if (!id) return [];
    const prefix = chatScopePrefix(id);
    const list: ChatLorebookEntry[] = [];
    for (const doc of entryDocsObs.value ?? []) {
      if (!doc.id.startsWith(prefix)) continue;
      if (doc.data && typeof doc.data === 'object') list.push(doc.data);
    }
    return list.sort((a, b) => {
      if (a.book_id !== b.book_id) return a.book_id < b.book_id ? -1 : 1;
      if (a.position !== b.position) return a.position - b.position;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  });

  /** Starred notes in server order from the cached `starred` record. */
  const starred = computed<StarredNote[]>(() => {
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
    const [starredRes, listed] = await Promise.all([
      sync.chats.starredList(id),
      sync.chats.lorebooks.list(id),
    ]);
    const books: ChatLorebookResponse[] = [];
    for (const book of listed) {
      if (!isActive(id)) break;
      books.push(await sync.chats.lorebooks.get(id, book.id));
    }
    return { starred: starredRes.notes ?? [], books };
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

  async function mutate<T>(run: (chatId: string) => Promise<T>): Promise<T | null> {
    const id = activeChatId.value;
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

  /** The book as a lorebook bundle; the component downloads it. */
  async function exportBook(bookId: string): Promise<JSONBundle | null> {
    return mutate((id) => sync.chats.lorebooks.export(id, bookId));
  }

  async function createStarred(input: StarredCreateRequestStrict): Promise<StarredNote | null> {
    return mutate((id) => sync.chats.starredCreate(id, input));
  }

  async function updateStarred(
    noteId: string,
    body: StarredPatchRequestStrict,
  ): Promise<StarredNote | null> {
    return mutate((id) => sync.chats.starredUpdate(id, noteId, body));
  }

  /** Keep typed text of a note, creating the note `noteId` names when it is new. */
  async function writeNote(noteId: string, typed: NoteText): Promise<boolean> {
    const create = !starred.value.some((note) => note.id === noteId);
    const written = await mutate(async (id) => {
      await sync.chats.starredWrite(id, noteId, { ...typed, create });
      return true;
    });
    return written === true;
  }

  /** Delete a note or remove a star, with whatever was typed and not sent. */
  async function deleteNote(note: ChatNote): Promise<boolean> {
    const id = activeChatId.value;
    if (id) await sync.chats.starredForget(id, note.id);
    if (!starred.value.some((item) => item.id === note.id)) return true;
    return deleteStarred(note.id, note.revision);
  }

  async function deleteStarred(noteId: string, expectedRevision: number): Promise<boolean> {
    const res = await mutate(async (id) => {
      await sync.chats.starredDelete(id, noteId, { expected_revision: expectedRevision });
      return true;
    });
    return res === true;
  }

  async function reorderStarred(ids: string[]): Promise<StarredNote[] | null> {
    const res = await mutate((id) => sync.chats.starredReorder(id, { ids }));
    return res ? (res.notes ?? []) : null;
  }

  async function createBook(name: string): Promise<ChatLorebook | null> {
    return mutate((id) => sync.chats.lorebooks.create(id, { name }));
  }

  async function updateBook(
    bookId: string,
    body: ChatLorebookUpdateRequestStrict,
  ): Promise<ChatLorebook | null> {
    return mutate((id) => sync.chats.lorebooks.update(id, bookId, body));
  }

  async function deleteBook(bookId: string, expectedRevision: number): Promise<boolean> {
    const res = await mutate(async (id) => {
      await sync.chats.lorebooks.delete(id, bookId, { expected_revision: expectedRevision });
      return true;
    });
    return res === true;
  }

  async function createEntry(
    bookId: string,
    body: ChatLorebookEntryCreateRequestStrict,
  ): Promise<ChatLorebookEntry | null> {
    return mutate((id) => sync.chats.lorebooks.entries.create(id, bookId, body));
  }

  async function updateEntry(
    bookId: string,
    entryId: string,
    body: ChatLorebookEntryUpdateRequestStrict,
  ): Promise<ChatLorebookEntry | null> {
    return mutate((id) => sync.chats.lorebooks.entries.update(id, bookId, entryId, body));
  }

  async function deleteEntry(
    bookId: string,
    entryId: string,
    expectedRevision: number,
  ): Promise<boolean> {
    const res = await mutate(async (id) => {
      await sync.chats.lorebooks.entries.delete(id, bookId, entryId, {
        expected_revision: expectedRevision,
      });
      return true;
    });
    return res === true;
  }

  function clearError(): void {
    error.value = null;
  }

  return {
    exportBook,
    // context
    activeChatId,
    // derived
    books,
    entries,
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
    deleteStarred,
    reorderStarred,
    // book mutations
    createBook,
    updateBook,
    deleteBook,
    // entry mutations
    createEntry,
    updateEntry,
    deleteEntry,
    // errors
    clearError,
  };
});
