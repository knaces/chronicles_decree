import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import {
  chatBookKey,
  chatEntryRecordId,
  getRecordDoc,
  listRecordDocs,
  putRecord,
} from '../records';
import { removeChatLocal } from '../resync';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse, makeChatLorebook, makeChatLorebookEntry } from './fixtures';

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
  protocol: 1,
  schemaVersion: 1,
};

function makeCtx(): WorkerContext {
  return {
    ready: async () => status,
    getStatus: () => status,
    refreshAuth: async () => undefined,
    kickDrain: vi.fn(),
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

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chat lorebook rpc record scoping', () => {
  it('replaces only the requesting chat books on list and prunes entries of vanished books', async () => {
    const keepBook = makeChatLorebook({ id: 'b1', name: 'Keep' });
    const goneBook = makeChatLorebook({ id: 'old', name: 'Old' });
    const otherBook = makeChatLorebook({ id: 'b1', name: 'Other chat book' });
    await putRecord('chat_lorebook', chatBookKey('c1', 'old'), goneBook);
    await putRecord('chat_lorebook', chatBookKey('c2', 'b1'), otherBook);
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'old', 'e-old'),
      makeChatLorebookEntry({ id: 'e-old', book_id: 'old' }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b1', 'e-keep'),
      makeChatLorebookEntry({ id: 'e-keep', book_id: 'b1' }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c2', 'b1', 'e-other'),
      makeChatLorebookEntry({ id: 'e-other', book_id: 'b1' }),
    );

    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ books: [keepBook] }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const res = await call('chats.lorebooks.list', { chatId: 'c1' }, makeCtx());
    expect(res).toEqual({ items: [keepBook] });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/chats/c1/lorebooks');

    const books = await listRecordDocs('chat_lorebook');
    expect(books.map((doc) => doc.id).sort()).toEqual(
      [chatBookKey('c1', 'b1'), chatBookKey('c2', 'b1')].sort(),
    );
    expect((await getRecordDoc('chat_lorebook', chatBookKey('c1', 'b1')))?.data).toEqual(keepBook);
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'old'))).toBeUndefined();
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c2', 'b1'))).toBeDefined();

    // Entry of the vanished book is pruned; entries of surviving books and other chats stay.
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'old', 'e-old')),
    ).toBeUndefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e-keep')),
    ).toBeDefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c2', 'b1', 'e-other')),
    ).toBeDefined();
  });

  it('replaces one book entries on get and keeps existing entries when entries is absent', async () => {
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b1', 'e1'),
      makeChatLorebookEntry({ id: 'e1', book_id: 'b1', revision: 1 }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b1', 'e2'),
      makeChatLorebookEntry({ id: 'e2', book_id: 'b1', revision: 1 }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b2', 'x'),
      makeChatLorebookEntry({ id: 'x', book_id: 'b2' }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c2', 'b1', 'y'),
      makeChatLorebookEntry({ id: 'y', book_id: 'b1' }),
    );
    const book = makeChatLorebook({ id: 'b1', revision: 2 });
    const keptEntry = makeChatLorebookEntry({
      id: 'e2',
      book_id: 'b1',
      key: 'updated',
      revision: 2,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ book, entries: [keptEntry] }))
      .mockResolvedValueOnce(jsonResponse({ book }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    const res = await call('chats.lorebooks.get', { chatId: 'c1', bookId: 'b1' }, makeCtx());
    expect(res).toEqual({ book, entries: [keptEntry] });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/chats/c1/lorebooks/b1');
    expect((await getRecordDoc('chat_lorebook', chatBookKey('c1', 'b1')))?.data).toEqual(book);
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')),
    ).toBeUndefined();
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e2')))?.data,
    ).toEqual(keptEntry);
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b2', 'x')),
    ).toBeDefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c2', 'b1', 'y')),
    ).toBeDefined();

    // A get response without entries leaves the cached entries untouched.
    await call('chats.lorebooks.get', { chatId: 'c1', bookId: 'b1' }, makeCtx());
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e2')),
    ).toBeDefined();
  });

  it('delete book cascades entries, treats 404 as success, and leaves records untouched on 409', async () => {
    const book = makeChatLorebook({ id: 'b1', revision: 2 });
    await putRecord('chat_lorebook', chatBookKey('c1', 'b1'), book);
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b1', 'e1'),
      makeChatLorebookEntry({ id: 'e1', book_id: 'b1' }),
    );
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b2', 'e2'),
      makeChatLorebookEntry({ id: 'e2', book_id: 'b2' }),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(errorResponse(404, 'not_found', 'chat lorebook not found'))
      .mockResolvedValueOnce(
        errorResponse(409, 'conflict', 'chat lorebook revision conflict', {
          current: { ...book, revision: 3 },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    const res = await call(
      'chats.lorebooks.delete',
      { chatId: 'c1', bookId: 'b1', body: { expected_revision: 2 } },
      makeCtx(),
    );
    expect(res).toEqual({});
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/chats/c1/lorebooks/b1');
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(String(init.body))).toEqual({ expected_revision: 2 });
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'b1'))).toBeUndefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')),
    ).toBeUndefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b2', 'e2')),
    ).toBeDefined();

    // 404 idempotent delete cleans the local book + entries and resolves as success.
    await putRecord('chat_lorebook', chatBookKey('c1', 'gone'), makeChatLorebook({ id: 'gone' }));
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'gone', 'e9'),
      makeChatLorebookEntry({ id: 'e9', book_id: 'gone' }),
    );
    const missing = await call(
      'chats.lorebooks.delete',
      { chatId: 'c1', bookId: 'gone', body: { expected_revision: 1 } },
      makeCtx(),
    );
    expect(missing).toEqual({});
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'gone'))).toBeUndefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'gone', 'e9')),
    ).toBeUndefined();

    // 409 propagates and does not touch local records.
    await putRecord('chat_lorebook', chatBookKey('c1', 'b1'), book);
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b1', 'e1'),
      makeChatLorebookEntry({ id: 'e1', book_id: 'b1' }),
    );
    await expect(
      call(
        'chats.lorebooks.delete',
        { chatId: 'c1', bookId: 'b1', body: { expected_revision: 1 } },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'b1'))).toBeDefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')),
    ).toBeDefined();
  });

  it('scopes entry create/update/delete records and treats 404 deletes as success', async () => {
    const created = makeChatLorebookEntry({ id: 'e1', book_id: 'b1', key: 'k1', position: 0 });
    const updated = makeChatLorebookEntry({
      id: 'e1',
      book_id: 'b1',
      key: 'k2',
      position: 3,
      revision: 2,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ entry: created }))
      .mockResolvedValueOnce(jsonResponse({ entry: updated }))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(errorResponse(404, 'not_found', 'chat lorebook entry not found'))
      .mockResolvedValueOnce(
        errorResponse(409, 'conflict', 'chat lorebook entry revision conflict', {
          current: updated,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    const entry = await call(
      'chats.lorebooks.entries.create',
      {
        chatId: 'c1',
        bookId: 'b1',
        body: { key: 'k1', position: 0, spec: { enabled: true, description: 'd' } },
      },
      makeCtx(),
    );
    expect(entry).toEqual(created);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')))?.data,
    ).toEqual(created);
    expect(await getRecordDoc('chat_lorebook_entry', 'e1')).toBeUndefined();

    const updateRes = await call(
      'chats.lorebooks.entries.update',
      {
        chatId: 'c1',
        bookId: 'b1',
        entryId: 'e1',
        body: {
          expected_revision: 1,
          key: 'k2',
          position: 3,
          spec: { enabled: false, description: 'd2' },
        },
      },
      makeCtx(),
    );
    expect(updateRes).toEqual(updated);
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')))?.data,
    ).toEqual(updated);
    const [, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(putInit.body))).toEqual({
      expected_revision: 1,
      key: 'k2',
      position: 3,
      spec: { enabled: false, description: 'd2' },
    });

    // Same book/entry ids in another chat stay untouched.
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c2', 'b1', 'e1'),
      makeChatLorebookEntry({ id: 'e1', book_id: 'b1', key: 'other' }),
    );

    const del = await call(
      'chats.lorebooks.entries.delete',
      { chatId: 'c1', bookId: 'b1', entryId: 'e1', body: { expected_revision: 2 } },
      makeCtx(),
    );
    expect(del).toEqual({});
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')),
    ).toBeUndefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c2', 'b1', 'e1')),
    ).toBeDefined();
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/chats/c1/lorebooks/b1/entries/e1');

    // 404 delete removes the stale record and resolves as success.
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1'), created);
    const missing = await call(
      'chats.lorebooks.entries.delete',
      { chatId: 'c1', bookId: 'b1', entryId: 'e1', body: { expected_revision: 1 } },
      makeCtx(),
    );
    expect(missing).toEqual({});
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')),
    ).toBeUndefined();

    // 409 propagates and leaves the record untouched.
    await putRecord('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1'), updated);
    await expect(
      call(
        'chats.lorebooks.entries.delete',
        { chatId: 'c1', bookId: 'b1', entryId: 'e1', body: { expected_revision: 1 } },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });
    expect(
      (await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')))?.data,
    ).toEqual(updated);
  });

  it('keeps same book ids in different chats distinct across create and update', async () => {
    const one = makeChatLorebook({ id: 'b1', name: 'One' });
    const two = makeChatLorebook({ id: 'b1', name: 'Two' });
    const renamed = makeChatLorebook({ id: 'b1', name: 'Two renamed', revision: 2 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ book: one }))
      .mockResolvedValueOnce(jsonResponse({ book: two }))
      .mockResolvedValueOnce(jsonResponse({ book: renamed }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();

    await call('chats.lorebooks.create', { chatId: 'chat:1', body: { name: 'One' } }, makeCtx());
    await call('chats.lorebooks.create', { chatId: 'chat:2', body: { name: 'Two' } }, makeCtx());
    expect(chatBookKey('chat:1', 'b1')).not.toBe(chatBookKey('chat:2', 'b1'));
    expect((await getRecordDoc('chat_lorebook', chatBookKey('chat:1', 'b1')))?.data).toEqual(one);
    expect((await getRecordDoc('chat_lorebook', chatBookKey('chat:2', 'b1')))?.data).toEqual(two);

    await call(
      'chats.lorebooks.update',
      { chatId: 'chat:2', bookId: 'b1', body: { expected_revision: 1, name: 'Two renamed' } },
      makeCtx(),
    );
    expect(
      (await getRecordDoc<typeof renamed>('chat_lorebook', chatBookKey('chat:2', 'b1')))?.data.name,
    ).toBe('Two renamed');
    expect(
      (await getRecordDoc<typeof one>('chat_lorebook', chatBookKey('chat:1', 'b1')))?.data.name,
    ).toBe('One');
  });

  it('removeChatLocal clears only the deleted chat scoped lorebooks/entries and keeps other chats', async () => {
    await putRecord('chat_lorebook', chatBookKey('c1', 'b1'), makeChatLorebook({ id: 'b1' }));
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c1', 'b1', 'e1'),
      makeChatLorebookEntry({ id: 'e1', book_id: 'b1' }),
    );
    await putRecord('chat_lorebook', chatBookKey('c2', 'b1'), makeChatLorebook({ id: 'b1' }));
    await putRecord(
      'chat_lorebook_entry',
      chatEntryRecordId('c2', 'b1', 'e1'),
      makeChatLorebookEntry({ id: 'e1', book_id: 'b1' }),
    );
    for (const kind of ['chat_actions', 'chat_extensions', 'party', 'starred']) {
      await putRecord(kind, 'c1', { marker: 'c1' });
      await putRecord(kind, 'c2', { marker: 'c2' });
    }

    await removeChatLocal('c1');

    expect(await getRecordDoc('chat_lorebook', chatBookKey('c1', 'b1'))).toBeUndefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c1', 'b1', 'e1')),
    ).toBeUndefined();
    expect(await getRecordDoc('chat_lorebook', chatBookKey('c2', 'b1'))).toBeDefined();
    expect(
      await getRecordDoc('chat_lorebook_entry', chatEntryRecordId('c2', 'b1', 'e1')),
    ).toBeDefined();
    for (const kind of ['chat_actions', 'chat_extensions', 'party', 'starred']) {
      expect(await getRecordDoc(kind, 'c1')).toBeUndefined();
      expect(await getRecordDoc(kind, 'c2')).toBeDefined();
    }
  });
});
