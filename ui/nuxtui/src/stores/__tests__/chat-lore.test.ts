import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick, reactive } from 'vue';
import { BehaviorSubject } from 'rxjs';
import type {
  ChatLorebook,
  ChatLorebookEntry,
  ChatLorebookResponse,
  StarredListResponse,
  StarredNote,
} from '@/contracts/wire.generated';
import type { RecordDoc } from '@/sync';

const mocks = vi.hoisted(() => ({
  chat: null as null | { activeChatId: string | null },
  books$: null as null | BehaviorSubject<unknown[]>,
  entries$: null as null | BehaviorSubject<unknown[]>,
  starredById: new Map<string, BehaviorSubject<RecordDoc<StarredListResponse> | undefined>>(),
  starredList: vi.fn(),
  booksList: vi.fn(),
  bookGet: vi.fn(),
  bookCreate: vi.fn(),
  bookUpdate: vi.fn(),
  bookDelete: vi.fn(),
  entryCreate: vi.fn(),
  entryUpdate: vi.fn(),
  entryDelete: vi.fn(),
  starredCreate: vi.fn(),
  starredUpdate: vi.fn(),
  starredDelete: vi.fn(),
  starredReorder: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock('../chat', () => ({
  useChatStore: () => mocks.chat,
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject: Subject, of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const books$ = new Subject<unknown[]>([]);
  const entries$ = new Subject<unknown[]>([]);
  mocks.books$ = books$;
  mocks.entries$ = entries$;
  const sync = {
    status$: of(status),
    auth: { stepUp: mocks.stepUp },
    observeRecords: (kind: string) => {
      if (kind === 'chat_lorebook') return books$.asObservable();
      if (kind === 'chat_lorebook_entry') return entries$.asObservable();
      return of([]);
    },
    observeRecord: (kind: string, id: string) => {
      if (kind !== 'starred') return of(undefined);
      let subject = mocks.starredById.get(id);
      if (!subject) {
        subject = new Subject<RecordDoc<StarredListResponse> | undefined>(undefined);
        mocks.starredById.set(id, subject);
      }
      return subject.asObservable();
    },
    chats: {
      starredList: mocks.starredList,
      starredCreate: mocks.starredCreate,
      starredUpdate: mocks.starredUpdate,
      starredDelete: mocks.starredDelete,
      starredReorder: mocks.starredReorder,
      lorebooks: {
        list: mocks.booksList,
        get: mocks.bookGet,
        create: mocks.bookCreate,
        update: mocks.bookUpdate,
        delete: mocks.bookDelete,
        entries: {
          create: mocks.entryCreate,
          update: mocks.entryUpdate,
          delete: mocks.entryDelete,
        },
      },
    },
  };
  const chatScopePrefix = (chatId: string): string => `${encodeURIComponent(chatId)}:`;
  return { BOOTING_SYNC_STATUS, sync, chatScopePrefix };
});

import { useChatLoreStore } from '../chatLore';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function record<T>(kind: string, id: string, data: T) {
  return { kind, id, data, updatedAt: 1 };
}

function book(overrides: Partial<ChatLorebook> = {}): ChatLorebook {
  return {
    id: 'b1',
    name: 'Book',
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
  };
}

function entry(overrides: Partial<ChatLorebookEntry> = {}): ChatLorebookEntry {
  return {
    id: 'e1',
    book_id: 'b1',
    key: 'key',
    position: 0,
    revision: 1,
    spec: {},
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function note(overrides: Partial<StarredNote> = {}): StarredNote {
  return {
    id: 's1',
    entry_id: 'e1',
    lorebook_id: 'b1',
    book_scope: 'chat',
    position: 0,
    enabled: true,
    comment: '',
    title: 'Title',
    text: 'Text',
    missing: false,
    revision: 1,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function starredSubject(
  chatId: string,
): BehaviorSubject<RecordDoc<StarredListResponse> | undefined> {
  let subject = mocks.starredById.get(chatId);
  if (!subject) {
    subject = new BehaviorSubject<RecordDoc<StarredListResponse> | undefined>(undefined);
    mocks.starredById.set(chatId, subject);
  }
  return subject;
}

function setStarred(chatId: string, notes: StarredNote[]): void {
  starredSubject(chatId).next({
    kind: 'starred',
    id: chatId,
    updatedAt: 1,
    data: { notes },
  });
}

function bookKey(chatId: string, bookId: string): string {
  return `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}`;
}

function entryKey(chatId: string, bookId: string, entryId: string): string {
  return `${bookKey(chatId, bookId)}:${encodeURIComponent(entryId)}`;
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  for (const fn of Object.values(mocks)) {
    if (typeof fn === 'function') fn.mockReset();
  }
  mocks.starredById.clear();
  mocks.books$?.next([]);
  mocks.entries$?.next([]);
  mocks.chat = reactive({ activeChatId: 'c1' });
  mocks.stepUp.mockResolvedValue({ step_up: true });
});

describe('chat lore observables', () => {
  it('filters books/entries to the active chat scope and sorts them', async () => {
    const lore = useChatLoreStore();
    mocks.books$?.next([
      record('chat_lorebook', bookKey('c1', 'b2'), book({ id: 'b2', name: 'Zed' })),
      record('chat_lorebook', bookKey('c1', 'b1'), book({ id: 'b1', name: 'Alpha' })),
      record('chat_lorebook', bookKey('c1', 'b3'), book({ id: 'b3', name: 'Alpha' })),
      record('chat_lorebook', bookKey('c2', 'b1'), book({ id: 'b1', name: 'Other chat' })),
      record('chat_lorebook', 'raw-id', book({ id: 'raw', name: 'Unscoped' })),
    ]);
    mocks.entries$?.next([
      record('chat_lorebook_entry', entryKey('c1', 'b2', 'e2'), entry({ id: 'e2', book_id: 'b2', position: 1 })),
      record('chat_lorebook_entry', entryKey('c1', 'b1', 'e2'), entry({ id: 'e2', book_id: 'b1', position: 5 })),
      record('chat_lorebook_entry', entryKey('c1', 'b1', 'e1'), entry({ id: 'e1', book_id: 'b1', position: 1 })),
      record('chat_lorebook_entry', entryKey('c1', 'b1', 'e3'), entry({ id: 'e3', book_id: 'b1', position: 1 })),
      record('chat_lorebook_entry', entryKey('c2', 'b1', 'e1'), entry({ id: 'e1', book_id: 'b1', position: 0 })),
    ]);
    await nextTick();

    expect(lore.books.map((item) => `${item.id}:${item.name}`)).toEqual([
      'b1:Alpha',
      'b3:Alpha',
      'b2:Zed',
    ]);
    expect(lore.entries.map((item) => `${item.book_id}/${item.position}/${item.id}`)).toEqual([
      'b1/1/e1',
      'b1/1/e3',
      'b1/5/e2',
      'b2/1/e2',
    ]);

    // Switching chats re-filters and resets loaded flags/errors.
    lore.clearError();
    mocks.chat!.activeChatId = 'c2';
    await nextTick();
    expect(lore.books.map((item) => `${item.id}:${item.name}`)).toEqual(['b1:Other chat']);
    expect(lore.entries.map((item) => `${item.book_id}/${item.position}/${item.id}`)).toEqual([
      'b1/0/e1',
    ]);
    expect(lore.starredLoaded).toBe(false);
    expect(lore.error).toBeNull();

    mocks.chat!.activeChatId = null;
    await nextTick();
    expect(lore.books).toEqual([]);
    expect(lore.entries).toEqual([]);
    expect(lore.starred).toEqual([]);
  });

  it('exposes starred notes in cached server order and marks loaded when cached data arrives', async () => {
    mocks.books$?.next([]);
    const lore = useChatLoreStore();
    const first = note({ id: 's2', position: 1 });
    const second = note({ id: 's1', position: 0 });
    setStarred('c1', [first, second]);
    await nextTick();
    expect(lore.starred.map((item) => item.id)).toEqual(['s2', 's1']);
    expect(lore.starredLoaded).toBe(true);

    // Chat switch resets loaded and error; cached record for new chat shows its own notes.
    lore.error = { message: 'old error', code: 'error' };
    setStarred('c2', [note({ id: 's9' })]);
    mocks.chat!.activeChatId = 'c2';
    await nextTick();
    expect(lore.error).toBeNull();
    expect(lore.starred.map((item) => item.id)).toEqual(['s9']);
    expect(lore.starredLoaded).toBe(true);
  });
});

describe('chat lore loads', () => {
  it('loadStarred and loadBooks call the facade, set loaded flags, and return payloads', async () => {
    const lore = useChatLoreStore();
    const notes = [note()];
    mocks.starredList.mockResolvedValueOnce({ notes });
    const loadedStarred = await lore.loadStarred();
    expect(mocks.starredList).toHaveBeenCalledWith('c1');
    expect(loadedStarred).toEqual(notes);
    expect(lore.starredLoaded).toBe(true);
    expect(lore.error).toBeNull();
    expect(lore.loading).toBe(false);

    const books = [book()];
    mocks.booksList.mockResolvedValueOnce(books);
    const loadedBooks = await lore.loadBooks();
    expect(mocks.booksList).toHaveBeenCalledWith('c1');
    expect(loadedBooks).toEqual(books);
    expect(lore.booksLoaded).toBe(true);

    // loadStarred with explicit chat id targets that chat without touching active flags.
    mocks.starredList.mockResolvedValueOnce({ notes: [note({ id: 'other' })] });
    const other = await lore.loadStarred('c2');
    expect(mocks.starredList).toHaveBeenLastCalledWith('c2');
    expect(other?.map((item) => item.id)).toEqual(['other']);

    // Failures record the normalized error and return null.
    mocks.booksList.mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'offline' });
    const failed = await lore.loadBooks();
    expect(failed).toBeNull();
    expect(lore.error).toEqual({ status: 503, code: 'unavailable', message: 'offline' });
    expect(lore.booksLoaded).toBe(true);
  });

  it('loadBook tracks per-book entriesLoading and returns the book response', async () => {
    const lore = useChatLoreStore();
    const response: ChatLorebookResponse = {
      book: book(),
      entries: [entry()],
    };
    const pending = deferred<ChatLorebookResponse>();
    mocks.bookGet.mockReturnValueOnce(pending.promise);

    const run = lore.loadBook('b1');
    expect(mocks.bookGet).toHaveBeenCalledWith('c1', 'b1');
    expect(lore.entriesLoading.b1).toBe(true);
    expect(lore.loading).toBe(true);

    pending.resolve(response);
    await expect(run).resolves.toEqual(response);
    expect(lore.entriesLoading.b1).toBeUndefined();
    expect(lore.loading).toBe(false);
    expect(lore.error).toBeNull();

    mocks.bookGet.mockRejectedValueOnce({ status: 404, code: 'not_found', message: 'book gone' });
    await expect(lore.loadBook('b2')).resolves.toBeNull();
    expect(lore.error?.code).toBe('not_found');
    expect(lore.entriesLoading.b2).toBeUndefined();
  });

  it('refreshAll loads starred + books then entries for every listed book sequentially', async () => {
    const lore = useChatLoreStore();
    const b1 = book({ id: 'b1' });
    const b2 = book({ id: 'b2' });
    const calls: string[] = [];
    mocks.starredList.mockImplementationOnce(async (chatId: string) => {
      calls.push(`starred:${chatId}`);
      return { notes: [note()] };
    });
    mocks.booksList.mockImplementationOnce(async (chatId: string) => {
      calls.push(`books:${chatId}`);
      return [b2, b1];
    });
    const pendingB1 = deferred<ChatLorebookResponse>();
    mocks.bookGet.mockImplementation(async (chatId: string, bookId: string) => {
      calls.push(`get:${chatId}/${bookId}`);
      if (bookId === 'b2') return { book: b2, entries: [] };
      if (bookId === 'b1') return pendingB1.promise;
      return { book: b1, entries: [] };
    });

    const refresh = lore.refreshAll();
    await vi.waitFor(() => expect(calls).toEqual(['starred:c1', 'books:c1', 'get:c1/b2', 'get:c1/b1']));
    expect(lore.entriesLoading.b1).toBe(true);
    pendingB1.resolve({ book: b1, entries: [entry()] });
    await refresh;

    expect(mocks.starredList).toHaveBeenCalledWith('c1');
    expect(mocks.booksList).toHaveBeenCalledWith('c1');
    expect(lore.starredLoaded).toBe(true);
    expect(lore.booksLoaded).toBe(true);
    expect(lore.entriesLoading).toEqual({});
    expect(lore.loading).toBe(false);
    expect(lore.error).toBeNull();
  });

  it('refreshAll ignores stale responses after the active chat changes', async () => {
    const lore = useChatLoreStore();
    const pendingStarred = deferred<{ notes: StarredNote[] }>();
    const pendingBooks = deferred<ChatLorebook[]>();
    mocks.starredList.mockReturnValueOnce(pendingStarred.promise);
    mocks.booksList.mockReturnValueOnce(pendingBooks.promise);

    const refresh = lore.refreshAll();
    expect(lore.loading).toBe(true);
    mocks.chat!.activeChatId = 'c2';
    await nextTick();
    expect(lore.loading).toBe(false);

    pendingStarred.resolve({ notes: [note()] });
    pendingBooks.resolve([book()]);
    await refresh;

    expect(mocks.bookGet).not.toHaveBeenCalled();
    expect(lore.starredLoaded).toBe(false);
    expect(lore.booksLoaded).toBe(false);
    expect(lore.loading).toBe(false);
    expect(lore.error).toBeNull();
  });
});

describe('chat lore mutations', () => {
  it('passes starred mutations through the facade and clears error on success', async () => {
    const lore = useChatLoreStore();
    lore.error = { message: 'stale', code: 'error' };

    const created = note({ id: 'sn-new' });
    mocks.starredCreate.mockResolvedValueOnce(created);
    const input = {
      entry_id: '',
      lorebook_id: '',
      book_scope: '',
      title: 'Quick',
      text: 'Note text',
      comment: 'c',
      enabled: true,
    };
    await expect(lore.createStarred(input)).resolves.toEqual(created);
    expect(mocks.starredCreate).toHaveBeenCalledWith('c1', input);
    expect(lore.error).toBeNull();

    const updated = note({ id: 'sn-new', revision: 2 });
    const patch = { expected_revision: 1, comment: 'edited' };
    mocks.starredUpdate.mockResolvedValueOnce(updated);
    await expect(lore.updateStarred('sn-new', patch)).resolves.toEqual(updated);
    expect(mocks.starredUpdate).toHaveBeenCalledWith('c1', 'sn-new', patch);

    mocks.starredDelete.mockResolvedValueOnce({});
    await expect(lore.deleteStarred('sn-new', 2)).resolves.toBe(true);
    expect(mocks.starredDelete).toHaveBeenCalledWith('c1', 'sn-new', { expected_revision: 2 });

    const reordered = [note({ id: 'sn2' }), note({ id: 'sn1' })];
    mocks.starredReorder.mockResolvedValueOnce({ notes: reordered });
    await expect(lore.reorderStarred(['sn2', 'sn1'])).resolves.toEqual(reordered);
    expect(mocks.starredReorder).toHaveBeenCalledWith('c1', { ids: ['sn2', 'sn1'] });

    mocks.starredDelete.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'boom' });
    await expect(lore.deleteStarred('sn-new', 2)).resolves.toBe(false);
    expect(lore.error).toEqual({ status: 500, code: 'internal', message: 'boom' });
    lore.clearError();
    expect(lore.error).toBeNull();
  });

  it('passes chat lorebook and entry mutations with expected CAS revisions', async () => {
    const lore = useChatLoreStore();
    const createdBook = book({ id: 'nb', name: 'Notes' });
    mocks.bookCreate.mockResolvedValueOnce(createdBook);
    await expect(lore.createBook('Notes')).resolves.toEqual(createdBook);
    expect(mocks.bookCreate).toHaveBeenCalledWith('c1', { name: 'Notes' });

    const renamed = book({ id: 'nb', name: 'Renamed', revision: 2 });
    mocks.bookUpdate.mockResolvedValueOnce(renamed);
    await expect(lore.updateBook('nb', { expected_revision: 1, name: 'Renamed' })).resolves.toEqual(
      renamed,
    );
    expect(mocks.bookUpdate).toHaveBeenCalledWith('c1', 'nb', {
      expected_revision: 1,
      name: 'Renamed',
    });

    mocks.bookDelete.mockResolvedValueOnce({});
    await expect(lore.deleteBook('nb', 2)).resolves.toBe(true);
    expect(mocks.bookDelete).toHaveBeenCalledWith('c1', 'nb', { expected_revision: 2 });

    const createdEntry = entry({ id: 'ne', book_id: 'nb', key: 'k1' });
    const createBody = { key: 'k1', position: 0, spec: { enabled: true, description: 'd' } };
    mocks.entryCreate.mockResolvedValueOnce(createdEntry);
    await expect(lore.createEntry('nb', createBody)).resolves.toEqual(createdEntry);
    expect(mocks.entryCreate).toHaveBeenCalledWith('c1', 'nb', createBody);

    const updatedEntry = entry({ id: 'ne', book_id: 'nb', key: 'k2', revision: 2 });
    const updateBody = { expected_revision: 1, key: 'k2', position: 3, spec: { enabled: false } };
    mocks.entryUpdate.mockResolvedValueOnce(updatedEntry);
    await expect(lore.updateEntry('nb', 'ne', updateBody)).resolves.toEqual(updatedEntry);
    expect(mocks.entryUpdate).toHaveBeenCalledWith('c1', 'nb', 'ne', updateBody);

    mocks.entryDelete.mockResolvedValueOnce({});
    await expect(lore.deleteEntry('nb', 'ne', 2)).resolves.toBe(true);
    expect(mocks.entryDelete).toHaveBeenCalledWith('c1', 'nb', 'ne', { expected_revision: 2 });
  });

  it('refreshes quietly on 409 conflicts, keeps the conflict error, and returns null/false', async () => {
    const lore = useChatLoreStore();
    mocks.starredList.mockResolvedValue({ notes: [] });
    mocks.booksList.mockResolvedValue([book()]);
    mocks.bookGet.mockResolvedValue({ book: book(), entries: [entry()] });
    mocks.bookUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'chat lorebook revision conflict',
      current: book({ revision: 2 }),
    });

    await expect(lore.updateBook('b1', { expected_revision: 1, name: 'x' })).resolves.toBeNull();
    expect(lore.error).toEqual({
      status: 409,
      code: 'conflict',
      message: 'chat lorebook revision conflict',
      current: book({ revision: 2 }),
    });
    await vi.waitFor(() => expect(mocks.bookGet).toHaveBeenCalledWith('c1', 'b1'));
    expect(mocks.starredList).toHaveBeenCalledWith('c1');
    expect(mocks.booksList).toHaveBeenCalledWith('c1');
    // Refresh success never clears the inline conflict error.
    expect(lore.error?.code).toBe('conflict');
    expect(lore.booksLoaded).toBe(true);

    // Refresh failures are ignored and do not replace the conflict error.
    mocks.starredList.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'refresh boom' });
    mocks.booksList.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'refresh boom' });
    mocks.entryUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'entry conflict',
    });
    await expect(
      lore.updateEntry('b1', 'e1', { expected_revision: 1, key: 'k', position: 0, spec: {} }),
    ).resolves.toBeNull();
    expect(lore.error?.message).toBe('entry conflict');
    await nextTick();
    expect(lore.error?.message).toBe('entry conflict');
  });

  it('returns null/false without calls when no active chat or on non-conflict errors', async () => {
    const lore = useChatLoreStore();
    mocks.entryCreate.mockRejectedValueOnce({ status: 400, code: 'validation', message: 'bad key' });
    await expect(
      lore.createEntry('b1', { key: '', position: 0, spec: {} }),
    ).resolves.toBeNull();
    expect(lore.error).toEqual({ status: 400, code: 'validation', message: 'bad key' });
    expect(mocks.starredList).not.toHaveBeenCalled();

    mocks.chat!.activeChatId = null;
    await nextTick();
    mocks.bookCreate.mockClear();
    await expect(lore.createBook('X')).resolves.toBeNull();
    await expect(lore.deleteBook('b1', 1)).resolves.toBe(false);
    await expect(lore.deleteStarred('s1', 1)).resolves.toBe(false);
    expect(mocks.bookCreate).not.toHaveBeenCalled();
  });
});
