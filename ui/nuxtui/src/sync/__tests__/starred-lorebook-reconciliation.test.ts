import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import {
  chatBookKey,
  chatEntryRecordId,
  getRecordDoc,
  putRecord,
} from '../records';
import type { SyncStatus } from '../worker-rpc';
import {
  jsonResponse,
  makeChatLorebook,
  makeChatLorebookEntry,
  makeStarredNote,
} from './fixtures';
import type { StarredListResponse, StarredNote } from '../../contracts/wire.generated';

const status: SyncStatus = {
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
  updatedAt: 0,
  epoch: '',
};

function makeCtx(): WorkerContext {
  return {
    ready: async () => status,
    getStatus: () => status,
    refreshAuth: async () => undefined,
    openChat: async () => {
      throw new Error('openChat not stubbed');
    },
    attachJob: async () => undefined,
    onChatDeleted: async () => undefined,
    notifyChatDeleted: () => undefined,
    reportCleanupError: async () => undefined,
  };
}

function errorResponse(
  httpStatus: number,
  code: string,
  error: string,
  extra: Record<string, unknown> = {},
): Response {
  return jsonResponse({ error, code, ...extra }, httpStatus);
}

async function cachedStarred(chatId: string): Promise<StarredNote[] | undefined> {
  const doc = await getRecordDoc<StarredListResponse>('starred', chatId);
  return doc?.data.notes;
}

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('starred note <-> chat lorebook reconciliation', () => {
  it('quick-note create patches cached starred and refreshes chat lorebooks (list then book get)', async () => {
    const existingNote = makeStarredNote({ id: 'sn1', position: 3, title: 'Older' });
    const createdNote = makeStarredNote({
      id: 'sn2',
      entry_id: 'cenNotes',
      lorebook_id: 'cbNotes',
      book_scope: 'chat',
      position: 1,
      title: 'Quick',
      text: 'note text',
      revision: 1,
    });
    const notesBook = makeChatLorebook({ id: 'cbNotes', name: 'Notes' });
    const otherBook = makeChatLorebook({ id: 'cbOther', name: 'Other' });
    const notesEntry = makeChatLorebookEntry({
      id: 'cenNotes',
      book_id: 'cbNotes',
      key: 'Quick',
      spec: { enabled: true, description: 'note text' },
    });
    await putRecord('starred', 'c1', { notes: [existingNote] });
    await putRecord(
      'chat_lorebook',
      chatBookKey('c1', 'cbOld'),
      makeChatLorebook({ id: 'cbOld', name: 'Old' }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'cbOld', 'eOld'),
      makeChatLorebookEntry({ id: 'eOld', book_id: 'cbOld' }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'cbNotes', 'stale'),
      makeChatLorebookEntry({ id: 'stale', book_id: 'cbNotes' }),
    );
    await putRecord(
      'chat_lorebook',
      chatBookKey('c2', 'cbNotes'),
      makeChatLorebook({ id: 'cbNotes', name: 'Other chat notes' }),
    );

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ note: createdNote }))
      .mockResolvedValueOnce(jsonResponse({ books: [notesBook, otherBook] }))
      .mockResolvedValueOnce(jsonResponse({ book: notesBook, entries: [notesEntry] }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    const result = await call(
      'chats.starred.create',
      {
        chatId: 'c1',
        body: {
          book_scope: 'chat',
          comment: '',
          entry_id: '',
          lorebook_id: '',
          position: null,
          text: 'note text',
          title: 'Quick',
        },
      },
      makeCtx(),
    );
    expect(result).toEqual(createdNote);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/chats/c1/starred',
      '/chats/c1/lorebooks',
      '/chats/c1/lorebooks/cbNotes',
    ]);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('GET');
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('GET');

    // Cached starred notes patched and sorted by (position asc, id asc).
    expect((await cachedStarred('c1'))?.map((note) => note.id)).toEqual(['sn2', 'sn1']);
    expect((await cachedStarred('c1'))?.[0]).toEqual(createdNote);

    // Chat lorebook cache replaced (old book pruned, other chat untouched) and
    // the Notes book entries refreshed through get.
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'cbOld'))).toBeUndefined();
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'cbNotes'))).toBeDefined();
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'cbOther'))).toBeDefined();
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c2', 'cbNotes'))).toBeDefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cbOld', 'eOld')),
    ).toBeUndefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cbNotes', 'stale')),
    ).toBeUndefined();
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cbNotes', 'cenNotes')))
        ?.data,
    ).toEqual(notesEntry);
  });

  it('creating a starred note for an existing entry does not fetch extra lorebooks', async () => {
    const note = makeStarredNote({
      id: 'sn9',
      entry_id: 'cen1',
      lorebook_id: 'cb1',
      book_scope: 'chat',
      position: 0,
      title: 'Title',
      text: 'Text',
    });
    const book = makeChatLorebook({ id: 'cb1' });
    const entry = makeChatLorebookEntry({ id: 'cen1', book_id: 'cb1' });
    await putRecord('starred', 'c1', { notes: [] });
    await putRecord('chat_lorebook', chatBookKey('c1', 'cb1'), book);
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'cen1'), entry);

    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ note }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    const result = await call(
      'chats.starred.create',
      {
        chatId: 'c1',
        body: {
          book_scope: 'chat',
          comment: '',
          entry_id: 'cen1',
          lorebook_id: 'cb1',
          text: 'Text',
          title: 'Title',
        },
      },
      makeCtx(),
    );
    expect(result).toEqual(note);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/chats/c1/starred');
    expect(await cachedStarred('c1')).toEqual([note]);
    expect((await getRecordDoc('chat_lorebook', chatBookKey('c1', 'cb1')))?.data).toEqual(book);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'cen1')))?.data,
    ).toEqual(entry);
  });

  it('initializes the shared starred cache from the server list when none is cached yet', async () => {
    const note = makeStarredNote({ id: 'sn9', entry_id: 'cen1', lorebook_id: 'cb1' });
    const other = makeStarredNote({ id: 'sn1', entry_id: 'cen2', lorebook_id: 'cb1', position: 1 });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ note }))
        .mockResolvedValueOnce(jsonResponse({ notes: [note, other] })),
    );
    const call = createRpcMethods();
    await call(
      'chats.starred.create',
      {
        chatId: 'c1',
        body: {
          book_scope: 'chat',
          comment: '',
          entry_id: 'cen1',
          lorebook_id: 'cb1',
          text: 'Text',
          title: 'Title',
        },
      },
      makeCtx(),
    );
    expect((await cachedStarred('c1'))?.map((entry) => entry.id)).toEqual(['sn9', 'sn1']);
  });

  it('chat-scope starred update patches the cached note and refreshes that book entries', async () => {
    const oldNote = makeStarredNote({
      id: 'sn1',
      entry_id: 'e1',
      lorebook_id: 'cb1',
      book_scope: 'chat',
      revision: 1,
      title: 'old',
      text: 'old text',
    });
    const updatedNote = makeStarredNote({
      id: 'sn1',
      entry_id: 'e1',
      lorebook_id: 'cb1',
      book_scope: 'chat',
      position: 0,
      enabled: false,
      revision: 2,
      title: 'new title',
      text: 'new text',
    });
    const book = makeChatLorebook({ id: 'cb1', revision: 1 });
    const oldEntry = makeChatLorebookEntry({
      id: 'e1',
      book_id: 'cb1',
      key: 'old',
      revision: 1,
      spec: { enabled: true, description: 'old text' },
    });
    const updatedEntry = makeChatLorebookEntry({
      id: 'e1',
      book_id: 'cb1',
      key: 'new title',
      revision: 2,
      spec: { enabled: false, description: 'new text' },
    });
    await putRecord('starred', 'c1', { notes: [oldNote] });
    await putRecord('chat_lorebook', chatBookKey('c1', 'cb1'), book);
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1'), oldEntry);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ note: updatedNote }))
      .mockResolvedValueOnce(jsonResponse({ book, entries: [updatedEntry] }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    const result = await call(
      'chats.starred.update',
      {
        chatId: 'c1',
        noteId: 'sn1',
        body: { expected_revision: 1, title: 'new title', text: 'new text', enabled: false },
      },
      makeCtx(),
    );
    expect(result).toEqual(updatedNote);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/chats/c1/starred/sn1',
      '/chats/c1/lorebooks/cb1',
    ]);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('PATCH');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('GET');
    expect(await cachedStarred('c1')).toEqual([updatedNote]);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1')))?.data,
    ).toEqual(updatedEntry);
  });

  it('profile-scope starred update patches the cached note without refreshing chat lorebooks', async () => {
    const oldNote = makeStarredNote({
      id: 'sn1',
      entry_id: 'le1',
      lorebook_id: 'lb1',
      book_scope: 'profile',
      revision: 1,
      title: 'Library',
      text: 'library text',
    });
    const updatedNote = { ...oldNote, comment: 'hey', position: 2, revision: 2 };
    const book = makeChatLorebook({ id: 'cb1' });
    const entry = makeChatLorebookEntry({ id: 'e1', book_id: 'cb1' });
    await putRecord('starred', 'c1', { notes: [oldNote] });
    await putRecord('chat_lorebook', chatBookKey('c1', 'cb1'), book);
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1'), entry);

    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ note: updatedNote }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const result = await call(
      'chats.starred.update',
      {
        chatId: 'c1',
        noteId: 'sn1',
        body: { expected_revision: 1, comment: 'hey', position: 2 },
      },
      makeCtx(),
    );
    expect(result).toEqual(updatedNote);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/chats/c1/starred/sn1');
    expect(await cachedStarred('c1')).toEqual([updatedNote]);
    expect((await getRecordDoc('chat_lorebook', chatBookKey('c1', 'cb1')))?.data).toEqual(book);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1')))?.data,
    ).toEqual(entry);
  });

  it('starred delete removes the note from the cached starred record without touching entries', async () => {
    const first = makeStarredNote({ id: 'sn1', position: 0 });
    const second = makeStarredNote({ id: 'sn2', position: 1 });
    const entry = makeChatLorebookEntry({ id: 'cen1', book_id: 'cb1' });
    await putRecord('starred', 'c1', { notes: [first, second] });
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'cen1'), entry);

    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const result = await call(
      'chats.starred.delete',
      { chatId: 'c1', noteId: 'sn1', body: { expected_revision: 1 } },
      makeCtx(),
    );
    expect(result).toEqual({});
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/chats/c1/starred/sn1');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('DELETE');
    // A quick note takes its entry with it, so its book is read again.
    expect(fetchMock.mock.calls.slice(1).map((call) => call[0])).toEqual([
      expect.stringContaining('/chats/c1/lorebooks/'),
    ]);
    expect(await cachedStarred('c1')).toEqual([second]);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'cen1')))?.data,
    ).toEqual(entry);
  });

  it('starred reorder and list replace the cached starred record with the full response', async () => {
    const first = makeStarredNote({ id: 'sn1', position: 0 });
    const second = makeStarredNote({ id: 'sn2', position: 1 });
    const reordered = [second, first];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ notes: reordered }))
      .mockResolvedValueOnce(jsonResponse({ notes: [first, second] }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    await call(
      'chats.starred.reorder',
      { chatId: 'c1', body: { ids: ['sn2', 'sn1'] } },
      makeCtx(),
    );
    expect((await getRecordDoc<StarredListResponse>('starred', 'c1'))?.data).toEqual({
      notes: reordered,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/chats/c1/starred/reorder');

    await call('chats.starred.list', { chatId: 'c1' }, makeCtx());
    expect((await getRecordDoc<StarredListResponse>('starred', 'c1'))?.data).toEqual({
      notes: [first, second],
    });
  });

  it('entries.update refreshes a cached starred record when present', async () => {
    const oldNote = makeStarredNote({
      id: 'sn1',
      entry_id: 'e1',
      lorebook_id: 'cb1',
      book_scope: 'chat',
      enabled: true,
      revision: 1,
    });
    const refreshedNote = makeStarredNote({
      id: 'sn1',
      entry_id: 'e1',
      lorebook_id: 'cb1',
      book_scope: 'chat',
      enabled: false,
      revision: 2,
    });
    const book = makeChatLorebook({ id: 'cb1' });
    const oldEntry = makeChatLorebookEntry({
      id: 'e1',
      book_id: 'cb1',
      revision: 1,
      spec: { enabled: true, description: 'old' },
    });
    const updatedEntry = makeChatLorebookEntry({
      id: 'e1',
      book_id: 'cb1',
      revision: 2,
      spec: { enabled: false, description: 'new' },
    });
    await putRecord('starred', 'c1', { notes: [oldNote] });
    await putRecord('chat_lorebook', chatBookKey('c1', 'cb1'), book);
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1'), oldEntry);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ entry: updatedEntry }))
      .mockResolvedValueOnce(jsonResponse({ notes: [refreshedNote] }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const result = await call(
      'chats.lorebooks.entries.update',
      {
        chatId: 'c1',
        bookId: 'cb1',
        entryId: 'e1',
        body: {
          expected_revision: 1,
          key: 'entry-key',
          position: 0,
          spec: { enabled: false, description: 'new' },
        },
      },
      makeCtx(),
    );
    expect(result).toEqual(updatedEntry);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/chats/c1/lorebooks/cb1/entries/e1',
      '/chats/c1/starred',
    ]);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('PUT');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('GET');
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1')))?.data,
    ).toEqual(updatedEntry);
    expect(await cachedStarred('c1')).toEqual([refreshedNote]);
  });

  it('entries.update skips the starred refresh when no starred record is cached', async () => {
    const book = makeChatLorebook({ id: 'cb1' });
    const oldEntry = makeChatLorebookEntry({ id: 'e1', book_id: 'cb1', revision: 1 });
    const updatedEntry = makeChatLorebookEntry({ id: 'e1', book_id: 'cb1', revision: 2 });
    await putRecord('chat_lorebook', chatBookKey('c1', 'cb1'), book);
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1'), oldEntry);

    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ entry: updatedEntry }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const result = await call(
      'chats.lorebooks.entries.update',
      {
        chatId: 'c1',
        bookId: 'cb1',
        entryId: 'e1',
        body: {
          expected_revision: 1,
          key: 'entry-key',
          position: 0,
          spec: { enabled: false, description: 'new' },
        },
      },
      makeCtx(),
    );
    expect(result).toEqual(updatedEntry);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/chats/c1/lorebooks/cb1/entries/e1');
    expect(await getRecordDoc('starred', 'c1')).toBeUndefined();
  });

  it('entries.update keeps the committed entry when the secondary starred refresh fails', async () => {
    const oldNote = makeStarredNote({
      id: 'sn1',
      entry_id: 'e1',
      lorebook_id: 'cb1',
      enabled: true,
      revision: 1,
    });
    const book = makeChatLorebook({ id: 'cb1' });
    const oldEntry = makeChatLorebookEntry({ id: 'e1', book_id: 'cb1', revision: 1 });
    const updatedEntry = makeChatLorebookEntry({
      id: 'e1',
      book_id: 'cb1',
      revision: 2,
      spec: { enabled: false, description: 'new' },
    });
    await putRecord('starred', 'c1', { notes: [oldNote] });
    await putRecord('chat_lorebook', chatBookKey('c1', 'cb1'), book);
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1'), oldEntry);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ entry: updatedEntry }))
      .mockResolvedValueOnce(errorResponse(500, 'internal', 'boom'));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const result = await call(
      'chats.lorebooks.entries.update',
      {
        chatId: 'c1',
        bookId: 'cb1',
        entryId: 'e1',
        body: {
          expected_revision: 1,
          key: 'entry-key',
          position: 0,
          spec: { enabled: false, description: 'new' },
        },
      },
      makeCtx(),
    );
    expect(result).toEqual(updatedEntry);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1')))?.data,
    ).toEqual(updatedEntry);
    expect(await cachedStarred('c1')).toEqual([oldNote]);
  });

  it('entries.update propagates primary 409 errors without refreshing starred', async () => {
    const book = makeChatLorebook({ id: 'cb1' });
    const oldEntry = makeChatLorebookEntry({ id: 'e1', book_id: 'cb1', revision: 1 });
    await putRecord('starred', 'c1', { notes: [makeStarredNote({ id: 'sn1' })] });
    await putRecord('chat_lorebook', chatBookKey('c1', 'cb1'), book);
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1'), oldEntry);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        errorResponse(409, 'conflict', 'chat lorebook entry revision conflict', {
          current: { ...oldEntry, revision: 2 },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    await expect(
      call(
        'chats.lorebooks.entries.update',
        {
          chatId: 'c1',
          bookId: 'cb1',
          entryId: 'e1',
          body: {
            expected_revision: 1,
            key: 'entry-key',
            position: 0,
            spec: { enabled: false, description: 'new' },
          },
        },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'cb1', 'e1')))?.data,
    ).toEqual(oldEntry);
  });
});
