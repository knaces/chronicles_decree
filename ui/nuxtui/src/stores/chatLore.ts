import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { BehaviorSubject, of, startWith, switchMap } from 'rxjs';
import { chatScopePrefix, sync } from '@/sync';
import type { RecordDoc } from '@/sync';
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
import { withStepUp } from './step-up';
import type { UiError } from './types';

// Chat-scoped lorebooks/entries/starred store bound to the active chat.
// Observables read the shared record mirrors: chat books (`chat_lorebook`
// keyed `<chat>:<book>`), chat entries (`chat_lorebook_entry` keyed
// `<chat>:<book>:<entry>`), and the cached `starred` record for the active
// chat. Mutations only call the sync facade RPCs (sync owns response/record
// mirroring and starred reconciliation); conflicts surface inline and refresh.

function normalizeChatId(id: string | null | undefined): string | null {
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export const useChatLoreStore = defineStore('chatLore', () => {
  const chat = useChatStore();
  const activeChatId = computed<string | null>(() => normalizeChatId(chat.activeChatId));

  const error = ref<UiError | null>(null);
  const entriesLoading = ref<Record<string, boolean>>({});
  const starredLoaded = ref(false);
  const booksLoaded = ref(false);

  const pendingLoads = ref(0);
  const loading = computed<boolean>(() => pendingLoads.value > 0);
  const activeLoadTokens = new Set<number>();
  let loadTokenSeq = 0;

  function beginLoad(): number {
    const token = ++loadTokenSeq;
    activeLoadTokens.add(token);
    pendingLoads.value = activeLoadTokens.size;
    return token;
  }

  function endLoad(token: number): void {
    if (activeLoadTokens.delete(token)) pendingLoads.value = activeLoadTokens.size;
  }

  let starredReqSeq = 0;
  let booksReqSeq = 0;
  let refreshSeq = 0;
  const bookLoadSeq = new Map<string, number>();

  const chatId$ = new BehaviorSubject<string | null>(null);
  let lastChatId: string | null = null;

  watch(
    activeChatId,
    (next) => {
      const normalized = next ?? null;
      if (normalized !== lastChatId) {
        lastChatId = normalized;
        error.value = null;
        entriesLoading.value = {};
        starredLoaded.value = false;
        booksLoaded.value = false;
        activeLoadTokens.clear();
        pendingLoads.value = 0;
        starredReqSeq++;
        booksReqSeq++;
        refreshSeq++;
        bookLoadSeq.clear();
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

  watch(starredObs, (doc) => {
    if (doc?.data) starredLoaded.value = true;
  });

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

  // --- Loads -----------------------------------------------------------------

  // Scope-token loader stays local: chat-scoped reads combine per-chat and
  // per-book request sequence tokens with active-chat and pending-load
  // counters (stale-response rejection and entriesLoading per book), which
  // the generic single-flight resource loader does not model.

  function isActive(id: string): boolean {
    return activeChatId.value === id;
  }

  async function loadStarredInternal(
    id: string,
    reportError: boolean,
  ): Promise<StarredNote[] | null> {
    const seq = ++starredReqSeq;
    const token = beginLoad();
    try {
      const res = await withStepUp(() => sync.chats.starredList(id));
      if (seq === starredReqSeq && isActive(id)) starredLoaded.value = true;
      return res.notes ?? [];
    } catch (err) {
      if (reportError && seq === starredReqSeq && isActive(id)) {
        error.value = toUiError(err);
      }
      return null;
    } finally {
      endLoad(token);
    }
  }

  async function loadBooksInternal(
    id: string,
    reportError: boolean,
  ): Promise<ChatLorebook[] | null> {
    const seq = ++booksReqSeq;
    const token = beginLoad();
    try {
      const res = await withStepUp(() => sync.chats.lorebooks.list(id));
      if (seq === booksReqSeq && isActive(id)) booksLoaded.value = true;
      return res;
    } catch (err) {
      if (reportError && seq === booksReqSeq && isActive(id)) {
        error.value = toUiError(err);
      }
      return null;
    } finally {
      endLoad(token);
    }
  }

  async function loadBookInternal(
    id: string,
    bookId: string,
    reportError: boolean,
  ): Promise<ChatLorebookResponse | null> {
    const seqKey = `${id}:${bookId}`;
    const seq = (bookLoadSeq.get(seqKey) ?? 0) + 1;
    bookLoadSeq.set(seqKey, seq);
    const token = beginLoad();
    if (isActive(id)) {
      entriesLoading.value = { ...entriesLoading.value, [bookId]: true };
    }
    try {
      const res = await withStepUp(() => sync.chats.lorebooks.get(id, bookId));
      if (!isActive(id) || bookLoadSeq.get(seqKey) !== seq) return null;
      return res;
    } catch (err) {
      if (reportError && isActive(id) && bookLoadSeq.get(seqKey) === seq) {
        error.value = toUiError(err);
      }
      return null;
    } finally {
      endLoad(token);
      if (isActive(id) && bookLoadSeq.get(seqKey) === seq) {
        const next = { ...entriesLoading.value };
        delete next[bookId];
        entriesLoading.value = next;
      }
    }
  }

  async function loadStarred(chatIdArg?: string): Promise<StarredNote[] | null> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return null;
    if (isActive(id)) error.value = null;
    return loadStarredInternal(id, true);
  }

  async function loadBooks(chatIdArg?: string): Promise<ChatLorebook[] | null> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return null;
    if (isActive(id)) error.value = null;
    return loadBooksInternal(id, true);
  }

  async function loadBook(bookId: string): Promise<ChatLorebookResponse | null> {
    const id = activeChatId.value;
    if (!id || !bookId) return null;
    error.value = null;
    return loadBookInternal(id, bookId, true);
  }

  async function runRefresh(id: string, reportError: boolean): Promise<void> {
    const seq = ++refreshSeq;
    const current = (): boolean => seq === refreshSeq && isActive(id);
    const token = beginLoad();
    try {
      const [, booksRes] = await Promise.all([
        loadStarredInternal(id, reportError),
        loadBooksInternal(id, reportError),
      ]);
      if (!current() || !booksRes) return;
      for (const book of booksRes) {
        if (!current()) return;
        await loadBookInternal(id, book.id, reportError);
        if (!current()) return;
      }
    } finally {
      endLoad(token);
    }
  }

  /** Lore panel load: starred + chat books, then entries for every listed book. */
  async function refreshAll(chatIdArg?: string): Promise<void> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return;
    if (isActive(id)) error.value = null;
    await runRefresh(id, true);
  }

  /** Quiet post-conflict refresh; failures never overwrite the conflict error. */
  function scheduleConflictRefresh(): void {
    const id = activeChatId.value;
    if (!id) return;
    void runRefresh(id, false);
  }

  // --- Mutations -------------------------------------------------------------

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
    loading,
    error,
    entriesLoading,
    starredLoaded,
    booksLoaded,
    // loads
    refreshAll,
    loadStarred,
    loadBooks,
    loadBook,
    // starred mutations
    createStarred,
    updateStarred,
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
