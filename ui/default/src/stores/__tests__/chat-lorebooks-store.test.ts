import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Subject } from 'rxjs';
import type { RecordDoc } from '@/sync';
import type {
  ChatLorebook,
  ChatLorebookEntry,
  ChatLorebookResponse,
} from '../../contracts/wire.generated';
import { makeChatLorebook, makeChatLorebookEntry } from '../../sync/__tests__/fixtures';

const mocks = vi.hoisted(() => ({
  bookDocs$: undefined as unknown as Subject<RecordDoc<ChatLorebook>[]>,
  entryDocs$: undefined as unknown as Subject<RecordDoc<ChatLorebookEntry>[]>,
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  entryCreate: vi.fn(),
  entryUpdate: vi.fn(),
  entryDelete: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { Subject, of } = await import('rxjs');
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
  const bookDocs$ = new Subject<RecordDoc<ChatLorebook>[]>();
  const entryDocs$ = new Subject<RecordDoc<ChatLorebookEntry>[]>();
  mocks.bookDocs$ = bookDocs$;
  mocks.entryDocs$ = entryDocs$;

  const chatScopePrefix = (chatId: string): string => `${encodeURIComponent(chatId)}:`;
  const chatBookKey = (chatId: string, bookId: string): string =>
    chatScopePrefix(chatId) + encodeURIComponent(bookId);
  const chatEntryScopePrefix = (chatId: string, bookId: string): string =>
    `${chatBookKey(chatId, bookId)}:`;
  const chatEntryRecordId = (chatId: string, bookId: string, entryId: string): string =>
    chatEntryScopePrefix(chatId, bookId) + encodeURIComponent(entryId);
  const chatScopeOfRecordId = (id: string): string | null => {
    const index = id.indexOf(':');
    if (index <= 0) return null;
    try {
      return decodeURIComponent(id.slice(0, index));
    } catch {
      return null;
    }
  };

  const sync = {
    status$: of(status),
    observeRecords: (kind: string) =>
      kind === 'chat_lorebook'
        ? bookDocs$.asObservable()
        : kind === 'chat_lorebook_entry'
          ? entryDocs$.asObservable()
          : new Subject().asObservable(),
    chats: {
      lorebooks: {
        list: mocks.list,
        get: mocks.get,
        create: mocks.create,
        update: mocks.update,
        delete: mocks.remove,
        entries: {
          create: mocks.entryCreate,
          update: mocks.entryUpdate,
          delete: mocks.entryDelete,
        },
      },
    },
  };
  return {
    sync,
    chatScopePrefix,
    chatBookKey,
    chatEntryScopePrefix,
    chatEntryRecordId,
    chatScopeOfRecordId,
  };
});

import { useChatLorebooksStore } from '../chatLorebooks';

function bookDoc(chatId: string, data: ChatLorebook): RecordDoc<ChatLorebook> {
  return {
    kind: 'chat_lorebook',
    id: `${encodeURIComponent(chatId)}:${encodeURIComponent(data.id)}`,
    data,
    updatedAt: 1,
  };
}

function entryDoc(
  chatId: string,
  bookId: string,
  data: ChatLorebookEntry,
): RecordDoc<ChatLorebookEntry> {
  return {
    kind: 'chat_lorebook_entry',
    id: `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}:${encodeURIComponent(data.id)}`,
    data,
    updatedAt: 1,
  };
}

function emitBooks(docs: RecordDoc<ChatLorebook>[]): void {
  mocks.bookDocs$.next(docs);
}

function emitEntries(docs: RecordDoc<ChatLorebookEntry>[]): void {
  mocks.entryDocs$.next(docs);
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
});

describe('chat lorebooks store', () => {
  it('groups observed books and entries per chat/book scope without cross-chat bleed', () => {
    const store = useChatLorebooksStore();
    const zeta = makeChatLorebook({ id: 'b1', name: 'Zeta' });
    const alpha = makeChatLorebook({ id: 'b2', name: 'Alpha' });
    const colonChatBook = makeChatLorebook({ id: 'b1', name: 'Colon chat' });
    const otherSameId = makeChatLorebook({ id: 'b1', name: 'Other chat same id' });
    emitBooks([
      bookDoc('c1', zeta),
      bookDoc('c1', alpha),
      bookDoc('chat:1', colonChatBook),
      bookDoc('c2', otherSameId),
    ]);

    expect(store.booksByChat['c1']?.map((book) => book.name)).toEqual(['Alpha', 'Zeta']);
    expect(store.booksFor('c1').map((book) => book.id)).toEqual(['b2', 'b1']);
    expect(store.booksFor('chat:1').map((book) => book.name)).toEqual(['Colon chat']);
    expect(store.booksFor('c2').map((book) => book.name)).toEqual(['Other chat same id']);
    expect(store.booksFor('c1').some((book) => book.name === 'Other chat same id')).toBe(false);
    expect(store.booksFor('missing')).toEqual([]);
    expect(store.bookById('c1', 'b2')?.name).toBe('Alpha');
    expect(store.bookById('c1', 'missing')).toBeUndefined();

    const e2 = makeChatLorebookEntry({ id: 'e2', book_id: 'b1', position: 2 });
    const e1 = makeChatLorebookEntry({ id: 'e1', book_id: 'b1', position: 0 });
    const e0 = makeChatLorebookEntry({ id: 'e0', book_id: 'b1', position: 0 });
    const otherChatSameIds = makeChatLorebookEntry({
      id: 'e1',
      book_id: 'b1',
      position: 0,
      key: 'other-chat',
    });
    const otherBookEntry = makeChatLorebookEntry({ id: 'e3', book_id: 'b2', position: 0 });
    emitEntries([
      entryDoc('c1', 'b1', e2),
      entryDoc('c1', 'b1', e1),
      entryDoc('c1', 'b1', e0),
      entryDoc('c2', 'b1', otherChatSameIds),
      entryDoc('c1', 'b2', otherBookEntry),
    ]);

    expect(store.entriesFor('c1', 'b1').map((entry) => entry.id)).toEqual(['e0', 'e1', 'e2']);
    expect(store.entriesFor('c1', 'b1')[0]?.key).toBe('entry-key');
    expect(store.entriesFor('c2', 'b1').map((entry) => entry.key)).toEqual(['other-chat']);
    expect(store.entriesFor('c1', 'b2').map((entry) => entry.id)).toEqual(['e3']);
    expect(store.entryById('c1', 'b1', 'e2')?.position).toBe(2);
    expect(store.entryById('c1', 'b1', 'missing')).toBeUndefined();
  });

  it('caches loadBooks, dedupes in-flight loads, supports force and surfaces list errors', async () => {
    const store = useChatLorebooksStore();
    const book = makeChatLorebook({ id: 'b1' });
    mocks.list.mockResolvedValueOnce([book]);
    expect(await store.loadBooks('c1')).toEqual([book]);
    expect(mocks.list).toHaveBeenCalledWith('c1');
    expect(store.listLoading['c1']).toBe(false);

    emitBooks([bookDoc('c1', book)]);
    expect(await store.loadBooks('c1')).toEqual([book]);
    expect(mocks.list).toHaveBeenCalledTimes(1);

    mocks.list.mockResolvedValueOnce([]);
    expect(await store.loadBooks('c1', true)).toEqual([]);
    expect(mocks.list).toHaveBeenCalledTimes(2);

    // In-flight load is deduped and flagged in listLoading.
    let resolveLoad: ((books: ChatLorebook[]) => void) | undefined;
    mocks.list.mockReturnValueOnce(
      new Promise<ChatLorebook[]>((resolve) => {
        resolveLoad = resolve;
      }),
    );
    const pending = store.loadBooks('c2');
    expect(store.listLoading['c2']).toBe(true);
    expect(await store.loadBooks('c2')).toEqual([]);
    expect(mocks.list).toHaveBeenCalledTimes(3);
    resolveLoad?.([book]);
    expect(await pending).toEqual([book]);
    expect(store.listLoading['c2']).toBe(false);

    emitBooks([bookDoc('c2', book)]);
    expect(await store.ensureBooks('c2')).toEqual([book]);
    expect(mocks.list).toHaveBeenCalledTimes(3);

    mocks.list.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'boom' });
    expect(await store.ensureBooks('c3')).toBeNull();
    expect(store.listError('c3')).toMatchObject({
      code: 'internal',
      message: 'boom',
      status: 500,
    });
    expect(store.listErrors['c3']?.code).toBe('internal');
    store.clearError('c3');
    expect(store.listError('c3')).toBeNull();
  });

  it('creates/updates/deletes books with strict bodies, cached revisions and 409/404 handling', async () => {
    const store = useChatLorebooksStore();
    const book = makeChatLorebook({ id: 'b1', name: 'Lore', revision: 3 });
    mocks.create.mockResolvedValueOnce(book);
    expect(await store.createBook('c1', 'Lore')).toEqual(book);
    expect(mocks.create).toHaveBeenCalledWith('c1', { name: 'Lore' });
    // Successful create marks the chat list loaded for subsequent ensureBooks.
    await store.ensureBooks('c1');
    expect(mocks.list).not.toHaveBeenCalled();

    emitBooks([bookDoc('c1', book)]);
    mocks.update.mockResolvedValueOnce({ ...book, name: 'Renamed', revision: 4 });
    expect((await store.updateBook('c1', 'b1', { name: 'Renamed' }))?.name).toBe('Renamed');
    expect(mocks.update).toHaveBeenLastCalledWith('c1', 'b1', {
      expected_revision: 3,
      name: 'Renamed',
    });

    mocks.update.mockResolvedValueOnce({ ...book, name: 'Explicit', revision: 8 });
    await store.updateBook('c1', 'b1', { name: 'Explicit', expected_revision: 7 });
    expect(mocks.update).toHaveBeenLastCalledWith('c1', 'b1', {
      expected_revision: 7,
      name: 'Explicit',
    });

    const conflictCurrent = { ...book, name: 'Server copy', revision: 5 };
    mocks.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'revision conflict',
      current: conflictCurrent,
    });
    expect(await store.updateBook('c1', 'b1', { name: 'Stale' })).toBeNull();
    expect(store.listError('c1')).toMatchObject({
      code: 'conflict',
      status: 409,
      message: 'revision conflict',
    });
    expect(store.listError('c1')?.current).toEqual(conflictCurrent);
    store.clearError('c1');
    expect(store.listError('c1')).toBeNull();

    mocks.remove.mockResolvedValueOnce({});
    expect(await store.deleteBook('c1', 'b1')).toBe(true);
    expect(mocks.remove).toHaveBeenCalledWith('c1', 'b1', { expected_revision: 3 });

    mocks.remove.mockResolvedValueOnce({});
    expect(await store.deleteBook('c1', 'b1', 9)).toBe(true);
    expect(mocks.remove).toHaveBeenLastCalledWith('c1', 'b1', { expected_revision: 9 });

    mocks.remove.mockRejectedValueOnce({ status: 404, code: 'not_found', message: 'gone' });
    expect(await store.deleteBook('c1', 'b1')).toBe(true);
    expect(store.listError('c1')).toBeNull();

    const deleteConflict = { ...book, revision: 12 };
    mocks.remove.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'conflict',
      current: deleteConflict,
    });
    expect(await store.deleteBook('c1', 'b1')).toBe(false);
    expect(store.listError('c1')?.code).toBe('conflict');
    expect(store.listError('c1')?.current).toEqual(deleteConflict);
  });

  it('loads a book through get, caches it, supports force and stores book errors', async () => {
    const store = useChatLorebooksStore();
    const book = makeChatLorebook({ id: 'b1' });
    const entry = makeChatLorebookEntry({ id: 'e1', book_id: 'b1' });
    const res: ChatLorebookResponse = { book, entries: [entry] };
    mocks.get.mockResolvedValueOnce(res);
    expect(await store.loadBook('c1', 'b1')).toEqual(res);
    expect(mocks.get).toHaveBeenCalledWith('c1', 'b1');
    expect(store.bookLoading['c1:b1']).toBe(false);

    emitBooks([bookDoc('c1', book)]);
    emitEntries([entryDoc('c1', 'b1', entry)]);
    expect(await store.loadBook('c1', 'b1')).toEqual(res);
    expect(mocks.get).toHaveBeenCalledTimes(1);

    mocks.get.mockResolvedValueOnce(res);
    await store.loadBook('c1', 'b1', true);
    expect(mocks.get).toHaveBeenCalledTimes(2);

    // In-flight book load exposes bookLoading and dedupes ensureBook.
    let resolveBook: ((value: ChatLorebookResponse) => void) | undefined;
    mocks.get.mockReturnValueOnce(
      new Promise<ChatLorebookResponse>((resolve) => {
        resolveBook = resolve;
      }),
    );
    const pending = store.loadBook('c1', 'b2');
    expect(store.bookLoading['c1:b2']).toBe(true);
    expect(await store.ensureBook('c1', 'b2')).toBeNull();
    expect(mocks.get).toHaveBeenCalledTimes(3);
    const b2 = makeChatLorebook({ id: 'b2' });
    resolveBook?.({ book: b2, entries: [] });
    expect(await pending).toEqual({ book: b2, entries: [] });
    expect(store.bookLoading['c1:b2']).toBe(false);

    emitBooks([bookDoc('c1', book), bookDoc('c1', b2)]);
    expect((await store.ensureBook('c1', 'b2'))?.book.id).toBe('b2');
    expect(mocks.get).toHaveBeenCalledTimes(3);

    mocks.get.mockRejectedValueOnce({ status: 404, code: 'not_found', message: 'missing book' });
    expect(await store.loadBook('c1', 'b3')).toBeNull();
    expect(store.bookError('c1', 'b3')).toMatchObject({ code: 'not_found', status: 404 });
    expect(store.bookErrors['c1:b3']?.code).toBe('not_found');
    expect(store.bookLoading['c1:b3']).toBe(false);
    store.clearError('c1', 'b3');
    expect(store.bookError('c1', 'b3')).toBeNull();
  });

  it('creates entries with computed default position and always sends the full strict update body', async () => {
    const store = useChatLorebooksStore();
    const book = makeChatLorebook({ id: 'b1' });
    emitBooks([bookDoc('c1', book)]);
    const existing = [
      makeChatLorebookEntry({ id: 'e1', book_id: 'b1', position: 0 }),
      makeChatLorebookEntry({ id: 'e2', book_id: 'b1', position: 4, revision: 3 }),
    ];
    emitEntries(existing.map((entry) => entryDoc('c1', 'b1', entry)));

    const created = makeChatLorebookEntry({ id: 'e3', book_id: 'b1', position: 5, key: 'k3' });
    mocks.entryCreate.mockResolvedValueOnce(created);
    expect(await store.createEntry('c1', 'b1', { key: 'k3', spec: { enabled: true } })).toEqual(
      created,
    );
    expect(mocks.entryCreate).toHaveBeenLastCalledWith('c1', 'b1', {
      key: 'k3',
      position: 5,
      spec: { enabled: true },
    });

    mocks.entryCreate.mockResolvedValueOnce(
      makeChatLorebookEntry({ id: 'e4', book_id: 'b1', position: 2, key: 'k4' }),
    );
    await store.createEntry('c1', 'b1', { key: 'k4', position: 2, spec: { enabled: false } });
    expect(mocks.entryCreate).toHaveBeenLastCalledWith('c1', 'b1', {
      key: 'k4',
      position: 2,
      spec: { enabled: false },
    });

    // Empty book defaults to position 0.
    mocks.entryCreate.mockResolvedValueOnce(
      makeChatLorebookEntry({ id: 'e5', book_id: 'b2', position: 0 }),
    );
    await store.createEntry('c1', 'b2', { key: 'k5', spec: {} });
    expect(mocks.entryCreate).toHaveBeenLastCalledWith('c1', 'b2', {
      key: 'k5',
      position: 0,
      spec: {},
    });

    mocks.entryCreate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'duplicate key',
      current: existing[0],
    });
    expect(await store.createEntry('c1', 'b1', { key: 'dup', spec: {} })).toBeNull();
    expect(store.bookError('c1', 'b1')).toMatchObject({
      code: 'conflict',
      status: 409,
      message: 'duplicate key',
    });
    expect(store.bookError('c1', 'b1')?.current).toEqual(existing[0]);
    store.clearError('c1', 'b1');
    expect(store.bookError('c1', 'b1')).toBeNull();

    const updatedEntry = makeChatLorebookEntry({
      id: 'e2',
      book_id: 'b1',
      position: 9,
      key: 'renamed',
      revision: 4,
      spec: { enabled: false, description: 'd' },
    });
    mocks.entryUpdate.mockResolvedValueOnce(updatedEntry);
    expect(
      await store.updateEntry('c1', 'b1', 'e2', {
        key: 'renamed',
        position: 9,
        spec: { enabled: false, description: 'd' },
      }),
    ).toEqual(updatedEntry);
    expect(mocks.entryUpdate).toHaveBeenLastCalledWith('c1', 'b1', 'e2', {
      expected_revision: 3,
      key: 'renamed',
      position: 9,
      spec: { enabled: false, description: 'd' },
    });

    mocks.entryUpdate.mockResolvedValueOnce({ ...updatedEntry, revision: 13 });
    await store.updateEntry('c1', 'b1', 'e2', {
      key: 'renamed',
      position: 9,
      spec: {},
      expected_revision: 12,
    });
    expect(mocks.entryUpdate).toHaveBeenLastCalledWith('c1', 'b1', 'e2', {
      expected_revision: 12,
      key: 'renamed',
      position: 9,
      spec: {},
    });

    // Missing cached entry defaults expected_revision to 0.
    mocks.entryUpdate.mockResolvedValueOnce(
      makeChatLorebookEntry({ id: 'missing', book_id: 'b1' }),
    );
    await store.updateEntry('c1', 'b1', 'missing', { key: 'k', position: 0, spec: {} });
    expect(mocks.entryUpdate).toHaveBeenLastCalledWith('c1', 'b1', 'missing', {
      expected_revision: 0,
      key: 'k',
      position: 0,
      spec: {},
    });
  });

  it('stores entry update/delete conflicts under the book error and treats 404 deletes as success', async () => {
    const store = useChatLorebooksStore();
    const entry = makeChatLorebookEntry({ id: 'e1', book_id: 'b1', revision: 4 });
    emitBooks([bookDoc('c1', makeChatLorebook({ id: 'b1' }))]);
    emitEntries([entryDoc('c1', 'b1', entry)]);

    const conflict = { ...entry, revision: 5 };
    mocks.entryUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'entry conflict',
      current: conflict,
    });
    expect(
      await store.updateEntry('c1', 'b1', 'e1', { key: 'k', position: 1, spec: {} }),
    ).toBeNull();
    expect(store.bookError('c1', 'b1')).toMatchObject({ code: 'conflict', status: 409 });
    expect(store.bookError('c1', 'b1')?.current).toEqual(conflict);

    mocks.entryDelete.mockResolvedValueOnce({});
    expect(await store.deleteEntry('c1', 'b1', 'e1')).toBe(true);
    expect(mocks.entryDelete).toHaveBeenLastCalledWith('c1', 'b1', 'e1', {
      expected_revision: 4,
    });
    expect(store.bookError('c1', 'b1')).toBeNull();

    mocks.entryDelete.mockResolvedValueOnce({});
    expect(await store.deleteEntry('c1', 'b1', 'e1', 11)).toBe(true);
    expect(mocks.entryDelete).toHaveBeenLastCalledWith('c1', 'b1', 'e1', {
      expected_revision: 11,
    });

    mocks.entryDelete.mockRejectedValueOnce({ status: 404, code: 'not_found', message: 'gone' });
    expect(await store.deleteEntry('c1', 'b1', 'e1')).toBe(true);
    expect(store.bookError('c1', 'b1')).toBeNull();

    mocks.entryDelete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'delete conflict',
      current: conflict,
    });
    expect(await store.deleteEntry('c1', 'b1', 'e1')).toBe(false);
    expect(store.bookError('c1', 'b1')?.current).toEqual(conflict);
  });

  it('invalidateChat drops cached load flags and per-chat errors so panels refetch', async () => {
    const store = useChatLorebooksStore();
    const book = makeChatLorebook({ id: 'b1' });
    mocks.list.mockResolvedValue([book]);
    mocks.get.mockResolvedValue({ book, entries: [] });
    await store.loadBooks('c1');
    await store.loadBooks('c2');
    await store.loadBook('c1', 'b1');
    await store.loadBook('c2', 'b1');
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.get).toHaveBeenCalledTimes(2);

    mocks.list.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'c1 list failed' });
    expect(await store.loadBooks('c1', true)).toBeNull();
    expect(store.listError('c1')?.code).toBe('internal');
    mocks.get.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'c1 book failed' });
    expect(await store.loadBook('c1', 'b1', true)).toBeNull();
    expect(store.bookError('c1', 'b1')?.code).toBe('internal');

    mocks.list.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'c2 list failed' });
    await store.loadBooks('c2', true);
    mocks.get.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'c2 book failed' });
    await store.loadBook('c2', 'b1', true);
    mocks.list.mockClear();
    mocks.get.mockClear();

    store.invalidateChat('c1');
    expect(store.listError('c1')).toBeNull();
    expect(store.bookError('c1', 'b1')).toBeNull();
    expect(store.listError('c2')?.code).toBe('internal');
    expect(store.bookError('c2', 'b1')?.code).toBe('internal');

    mocks.list.mockResolvedValueOnce([book]);
    mocks.get.mockResolvedValueOnce({ book, entries: [] });
    await store.ensureBooks('c1');
    await store.ensureBook('c1', 'b1');
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(mocks.get).toHaveBeenCalledTimes(1);

    await store.ensureBooks('c2');
    await store.ensureBook('c2', 'b1');
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });
});
