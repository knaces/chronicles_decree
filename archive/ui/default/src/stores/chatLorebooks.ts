import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref } from 'vue';
import { Subscription } from 'rxjs';
import {
  chatBookKey,
  chatEntryScopePrefix,
  chatScopeOfRecordId,
  chatScopePrefix,
  sync,
} from '@/sync';
import type { RecordDoc } from '@/sync';
import type {
  ChatLorebook,
  ChatLorebookCreateRequestStrict,
  ChatLorebookDeleteRequestStrict,
  ChatLorebookEntry,
  ChatLorebookEntryCreateRequestStrict,
  ChatLorebookEntryDeleteRequestStrict,
  ChatLorebookEntryUpdateRequestStrict,
  ChatLorebookResponse,
  ChatLorebookUpdateRequestStrict,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { withStepUp } from './step-up';
import type { UiError } from './types';

// Chat-scoped lorebooks: books/entries live in Dexie `records` under scoped
// keys (`<chat>:<book>[:<entry>]`), observed reactively and grouped per chat /
// book. Actions call the sync facade and surface per-chat (list) or per-book
// (detail/entries) loading + error state; 404 deletes count as success; 409
// conflicts keep `current` in the stored error.

export interface ChatLorebookUpdateInput {
  name: string;
  expected_revision?: number;
}

export interface ChatLorebookEntryCreateInput {
  key: string;
  position?: number;
  spec: unknown;
}

export interface ChatLorebookEntryUpdateInput {
  key: string;
  position: number;
  spec: unknown;
  expected_revision?: number;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortBooks(a: ChatLorebook, b: ChatLorebook): number {
  return compareStrings(a.name, b.name) || compareStrings(a.id, b.id);
}

function sortEntries(a: ChatLorebookEntry, b: ChatLorebookEntry): number {
  return a.position - b.position || compareStrings(a.id, b.id);
}

function isNotFound(ui: UiError): boolean {
  return ui.status === 404 || ui.code === 'not_found';
}

export const useChatLorebooksStore = defineStore('chatLorebooks', () => {
  // --- Observed record documents ------------------------------------------

  const bookRecords = ref<RecordDoc<ChatLorebook>[]>([]);
  const entryRecords = ref<RecordDoc<ChatLorebookEntry>[]>([]);
  const observationError = ref<UiError | null>(null);

  const subscriptions: Subscription[] = [
    sync.observeRecords<ChatLorebook>('chat_lorebook').subscribe({
      next: (docs) => {
        bookRecords.value = docs;
      },
      error: (err: unknown) => {
        observationError.value = toUiError(err);
      },
    }),
    sync.observeRecords<ChatLorebookEntry>('chat_lorebook_entry').subscribe({
      next: (docs) => {
        entryRecords.value = docs;
      },
      error: (err: unknown) => {
        observationError.value = toUiError(err);
      },
    }),
  ];
  onScopeDispose(() => {
    for (const sub of subscriptions) sub.unsubscribe();
    subscriptions.length = 0;
  });

  // --- Derived readers -----------------------------------------------------

  const booksByChat = computed<Record<string, ChatLorebook[]>>(() => {
    const grouped: Record<string, ChatLorebook[]> = {};
    for (const doc of bookRecords.value) {
      const chatId = chatScopeOfRecordId(doc.id);
      if (!chatId) continue;
      const list = grouped[chatId] ?? (grouped[chatId] = []);
      list.push(doc.data);
    }
    for (const books of Object.values(grouped)) books.sort(sortBooks);
    return grouped;
  });

  function booksFor(chatId: string): ChatLorebook[] {
    if (!chatId) return [];
    return booksByChat.value[chatId] ?? [];
  }

  function entriesFor(chatId: string, bookId: string): ChatLorebookEntry[] {
    if (!chatId || !bookId) return [];
    const prefix = chatEntryScopePrefix(chatId, bookId);
    const entries = entryRecords.value
      .filter((doc) => doc.id.startsWith(prefix))
      .map((doc) => doc.data);
    return entries.sort(sortEntries);
  }

  function bookById(chatId: string, bookId: string): ChatLorebook | undefined {
    return booksFor(chatId).find((book) => book.id === bookId);
  }

  function entryById(
    chatId: string,
    bookId: string,
    entryId: string,
  ): ChatLorebookEntry | undefined {
    return entriesFor(chatId, bookId).find((entry) => entry.id === entryId);
  }

  function cachedBookResponse(chatId: string, bookId: string): ChatLorebookResponse | null {
    const book = bookById(chatId, bookId);
    if (!book) return null;
    return { book, entries: entriesFor(chatId, bookId) };
  }

  // --- Loading / error state ----------------------------------------------

  const listLoading = reactive<Record<string, boolean>>({});
  const listErrors = reactive<Record<string, UiError | null>>({});
  const bookLoading = reactive<Record<string, boolean>>({});
  const bookErrors = reactive<Record<string, UiError | null>>({});

  const loadedChats = new Set<string>();
  const loadedBookScopes = new Set<string>();

  function listError(chatId: string): UiError | null {
    return listErrors[chatId] ?? null;
  }

  function bookError(chatId: string, bookId: string): UiError | null {
    if (!chatId || !bookId) return null;
    return bookErrors[chatBookKey(chatId, bookId)] ?? null;
  }

  function clearError(chatId: string, bookId?: string): void {
    if (!chatId) return;
    if (bookId !== undefined) {
      bookErrors[chatBookKey(chatId, bookId)] = null;
      return;
    }
    listErrors[chatId] = null;
  }

  // --- Book list actions ---------------------------------------------------

  async function loadBooks(chatId: string, force = false): Promise<ChatLorebook[] | null> {
    if (!chatId) return null;
    if (!force && loadedChats.has(chatId)) return booksFor(chatId);
    if (listLoading[chatId]) return booksFor(chatId);
    listLoading[chatId] = true;
    listErrors[chatId] = null;
    try {
      const books = await withStepUp(() => sync.chats.lorebooks.list(chatId));
      loadedChats.add(chatId);
      return books;
    } catch (err) {
      listErrors[chatId] = toUiError(err);
      return null;
    } finally {
      listLoading[chatId] = false;
    }
  }

  async function ensureBooks(chatId: string): Promise<ChatLorebook[] | null> {
    if (!chatId) return null;
    if (loadedChats.has(chatId) || listLoading[chatId]) return booksFor(chatId);
    return loadBooks(chatId);
  }

  async function createBook(chatId: string, name: string): Promise<ChatLorebook | null> {
    if (!chatId) return null;
    const body: ChatLorebookCreateRequestStrict = { name };
    listErrors[chatId] = null;
    try {
      const book = await withStepUp(() => sync.chats.lorebooks.create(chatId, body));
      // Record observation inserts the book; mark the list current so a
      // subsequent ensureBooks does not refetch for this chat.
      loadedChats.add(chatId);
      return book;
    } catch (err) {
      listErrors[chatId] = toUiError(err);
      return null;
    }
  }

  async function updateBook(
    chatId: string,
    bookId: string,
    input: ChatLorebookUpdateInput,
  ): Promise<ChatLorebook | null> {
    if (!chatId || !bookId) return null;
    const body: ChatLorebookUpdateRequestStrict = {
      expected_revision: input.expected_revision ?? bookById(chatId, bookId)?.revision ?? 0,
      name: input.name,
    };
    listErrors[chatId] = null;
    try {
      return await withStepUp(() => sync.chats.lorebooks.update(chatId, bookId, body));
    } catch (err) {
      listErrors[chatId] = toUiError(err);
      return null;
    }
  }

  async function deleteBook(
    chatId: string,
    bookId: string,
    expectedRevision?: number,
  ): Promise<boolean> {
    if (!chatId || !bookId) return false;
    const existing = bookById(chatId, bookId);
    const body: ChatLorebookDeleteRequestStrict = {
      expected_revision: expectedRevision ?? existing?.revision ?? 0,
    };
    listErrors[chatId] = null;
    try {
      await withStepUp(() => sync.chats.lorebooks.delete(chatId, bookId, body));
      loadedBookScopes.delete(chatBookKey(chatId, bookId));
      return true;
    } catch (err) {
      const ui = toUiError(err);
      if (isNotFound(ui)) {
        listErrors[chatId] = null;
        loadedBookScopes.delete(chatBookKey(chatId, bookId));
        return true;
      }
      listErrors[chatId] = ui;
      return false;
    }
  }

  // --- Book detail / entry actions ----------------------------------------

  async function loadBook(
    chatId: string,
    bookId: string,
    force = false,
  ): Promise<ChatLorebookResponse | null> {
    if (!chatId || !bookId) return null;
    const key = chatBookKey(chatId, bookId);
    if (!force && loadedBookScopes.has(key)) return cachedBookResponse(chatId, bookId);
    if (bookLoading[key]) return cachedBookResponse(chatId, bookId);
    bookLoading[key] = true;
    bookErrors[key] = null;
    try {
      const res = await withStepUp(() => sync.chats.lorebooks.get(chatId, bookId));
      loadedBookScopes.add(key);
      return res;
    } catch (err) {
      bookErrors[key] = toUiError(err);
      return null;
    } finally {
      bookLoading[key] = false;
    }
  }

  async function ensureBook(
    chatId: string,
    bookId: string,
  ): Promise<ChatLorebookResponse | null> {
    if (!chatId || !bookId) return null;
    const key = chatBookKey(chatId, bookId);
    if (loadedBookScopes.has(key) || bookLoading[key]) {
      return cachedBookResponse(chatId, bookId);
    }
    return loadBook(chatId, bookId);
  }

  async function createEntry(
    chatId: string,
    bookId: string,
    input: ChatLorebookEntryCreateInput,
  ): Promise<ChatLorebookEntry | null> {
    if (!chatId || !bookId) return null;
    const key = chatBookKey(chatId, bookId);
    const entries = entriesFor(chatId, bookId);
    const nextPosition = entries.reduce((max, entry) => Math.max(max, entry.position), -1) + 1;
    const body: ChatLorebookEntryCreateRequestStrict = {
      key: input.key,
      position: input.position ?? nextPosition,
      spec: input.spec,
    };
    bookErrors[key] = null;
    try {
      return await withStepUp(() => sync.chats.lorebooks.entries.create(chatId, bookId, body));
    } catch (err) {
      bookErrors[key] = toUiError(err);
      return null;
    }
  }

  async function updateEntry(
    chatId: string,
    bookId: string,
    entryId: string,
    input: ChatLorebookEntryUpdateInput,
  ): Promise<ChatLorebookEntry | null> {
    if (!chatId || !bookId || !entryId) return null;
    const key = chatBookKey(chatId, bookId);
    const existing = entryById(chatId, bookId, entryId);
    const body: ChatLorebookEntryUpdateRequestStrict = {
      expected_revision: input.expected_revision ?? existing?.revision ?? 0,
      key: input.key,
      position: input.position,
      spec: input.spec,
    };
    bookErrors[key] = null;
    try {
      return await withStepUp(() =>
        sync.chats.lorebooks.entries.update(chatId, bookId, entryId, body),
      );
    } catch (err) {
      bookErrors[key] = toUiError(err);
      return null;
    }
  }

  async function deleteEntry(
    chatId: string,
    bookId: string,
    entryId: string,
    expectedRevision?: number,
  ): Promise<boolean> {
    if (!chatId || !bookId || !entryId) return false;
    const key = chatBookKey(chatId, bookId);
    const existing = entryById(chatId, bookId, entryId);
    const body: ChatLorebookEntryDeleteRequestStrict = {
      expected_revision: expectedRevision ?? existing?.revision ?? 0,
    };
    bookErrors[key] = null;
    try {
      await withStepUp(() =>
        sync.chats.lorebooks.entries.delete(chatId, bookId, entryId, body),
      );
      return true;
    } catch (err) {
      const ui = toUiError(err);
      if (isNotFound(ui)) {
        bookErrors[key] = null;
        return true;
      }
      bookErrors[key] = ui;
      return false;
    }
  }

  /** Drop cached list/book load flags and errors for one chat (panels refetch). */
  function invalidateChat(chatId: string): void {
    if (!chatId) return;
    loadedChats.delete(chatId);
    const scope = chatScopePrefix(chatId);
    for (const key of [...loadedBookScopes]) {
      if (key.startsWith(scope)) loadedBookScopes.delete(key);
    }
    delete listErrors[chatId];
    for (const key of Object.keys(bookErrors)) {
      if (key.startsWith(scope)) delete bookErrors[key];
    }
  }

  return {
    // state
    bookRecords,
    entryRecords,
    observationError,
    booksByChat,
    listLoading,
    listErrors,
    bookLoading,
    bookErrors,
    // readers
    booksFor,
    entriesFor,
    bookById,
    entryById,
    listError,
    bookError,
    // actions
    loadBooks,
    ensureBooks,
    createBook,
    updateBook,
    deleteBook,
    loadBook,
    ensureBook,
    createEntry,
    updateEntry,
    deleteEntry,
    invalidateChat,
    clearError,
  };
});
