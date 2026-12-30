import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import { getRecordDoc, putRecord } from '../records';
import { removeChatLocal } from '../resync';
import type { SyncStatus } from '../worker-rpc';
import {
  jsonResponse,
  makeChatLorebook,
  makeChatLorebookEntry,
  makeSize,
  makeStarredEntry,
} from './fixtures';
import type { ChatLorebookResponse, StarredListResponse, StarredEntry } from '../../contracts/wire.generated';

const status: SyncStatus = {
  state: 'authenticated',
  capabilities: null,
  authStatus: null,
  account: null,
  authMode: 'single',
  hasAccounts: true,
  setupAllowed: false,
  needsSetup: false,
  opening: false,
  error: null,
  online: true,
  updatedAt: 0,
  epoch: '',
};

function makeCtx(): WorkerContext {
  return {
    ready: async () => status,
    getStatus: () => status,
    logout: async () => ({ left: null }),
    refreshAuth: async () => undefined,
    openProfile: async () => undefined,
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

async function cachedStarred(chatId: string): Promise<StarredEntry[] | undefined> {
  const doc = await getRecordDoc<StarredListResponse>('starred', chatId);
  return doc?.data.notes;
}

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const cachedLorebook = async (chatId = 'c1') =>
  (await getRecordDoc<ChatLorebookResponse>('chat_lorebook', chatId))?.data;

/** Answer the coming requests in order. */
function answer(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    asked: () => fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`),
  };
}
const run = (method: Parameters<ReturnType<typeof createRpcMethods>>[0], params: Record<string, unknown>) =>
  createRpcMethods()(method, { chatId: 'c1', ...params } as never, makeCtx());
const star = { book_scope: 'chat', entry_id: 'e1', lorebook_id: '', title: '', text: '', comment: '' };
const body = { key: 'entry-key', position: 0, spec: { description: 'entry text' } };

describe('the lorebook of a chat', () => {
  it('is one record per chat, replaced by each read', async () => {
    await putRecord('chat_lorebook', 'c2', makeChatLorebook(makeChatLorebookEntry({ id: 'other' })));
    const read = makeChatLorebook(makeChatLorebookEntry());
    const { asked } = answer(jsonResponse(read));
    expect(await run('chats.lorebook.get', {})).toEqual(read);
    expect(asked()).toEqual(['GET /chats/c1/lorebook']);
    expect(await cachedLorebook()).toEqual(read);
    expect((await cachedLorebook('c2'))?.entries[0]?.id).toBe('other');
  });

  it('takes over each saved entry and the size its answer brings', async () => {
    const [first, second] = [makeChatLorebookEntry({ id: 'e1' }), makeChatLorebookEntry({ id: 'e2', key: 'Two' })];
    const changed = { ...second, key: 'Three', revision: 2 };
    await putRecord('chat_lorebook', 'c1', makeChatLorebook(first));
    const { asked } = answer(
      jsonResponse({ entry: second, size: makeSize(2) }),
      jsonResponse({ entry: changed, size: makeSize(3) }),
      jsonResponse({ size: makeSize(1) }),
    );
    await run('chats.lorebook.entries.create', { body });
    expect(await cachedLorebook()).toEqual({ entries: [first, second], size: makeSize(2) });
    await run('chats.lorebook.entries.update', { entryId: 'e2', body: { ...body, expected_revision: 1 } });
    expect(await cachedLorebook()).toEqual({ entries: [first, changed], size: makeSize(3) });
    await run('chats.lorebook.entries.delete', { entryId: 'e2', body: { expected_revision: 2 } });
    expect(await cachedLorebook()).toEqual({ entries: [first], size: makeSize(1) });
    expect(asked()).toEqual([
      'POST /chats/c1/lorebook/entries',
      'PUT /chats/c1/lorebook/entries/e2',
      'DELETE /chats/c1/lorebook/entries/e2',
    ]);
  });

  it('leaves the record as it is when the server refuses a change', async () => {
    const entry = makeChatLorebookEntry({ id: 'e1' });
    await putRecord('chat_lorebook', 'c1', makeChatLorebook(entry));
    await putRecord('starred', 'c1', { notes: [makeStarredEntry({ id: 'sn1' })] });
    const { fetchMock } = answer(errorResponse(409, 'conflict', 'changed', { current: { ...entry, revision: 2, key: 'x' } }));
    await expect(
      run('chats.lorebook.entries.update', { entryId: 'e1', body: { ...body, expected_revision: 1, key: 'Mine' } }),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await cachedLorebook())?.entries).toEqual([entry]);
  });

  it('goes with its chat', async () => {
    for (const kind of ['chat_lorebook', 'chat_actions', 'chat_extensions', 'party', 'starred']) {
      await putRecord(kind, 'c1', { marker: 'c1' });
      await putRecord(kind, 'c2', { marker: 'c2' });
    }
    await removeChatLocal('c1');
    for (const kind of ['chat_lorebook', 'chat_actions', 'chat_extensions', 'party', 'starred']) {
      expect(await getRecordDoc(kind, 'c1')).toBeUndefined();
      expect(await getRecordDoc(kind, 'c2')).toBeDefined();
    }
  });
});

describe('notes and the lorebook of the chat', () => {
  it('reads the lorebook again after a new note, which is a new entry of it', async () => {
    const older = makeStarredEntry({ id: 'sn1', position: 3 });
    const note = makeStarredEntry({ id: 'sn2', entry_id: 'e2', position: 1, title: 'Quick' });
    const lorebook = makeChatLorebook(makeChatLorebookEntry({ id: 'e2', key: 'Quick' }));
    await putRecord('starred', 'c1', { notes: [older] });
    const { asked } = answer(jsonResponse({ note }), jsonResponse(lorebook));
    await run('chats.starred.create', { body: { ...star, entry_id: '', text: 'note text', title: 'Quick' } });
    expect(asked()).toEqual(['POST /chats/c1/starred', 'GET /chats/c1/lorebook']);
    expect(await cachedStarred('c1')).toEqual([note, older]);
    expect(await cachedLorebook()).toEqual(lorebook);
  });

  it('stars an entry without reading its lorebook again', async () => {
    const note = makeStarredEntry({ id: 'sn9', entry_id: 'e1' });
    await putRecord('starred', 'c1', { notes: [] });
    const { fetchMock } = answer(jsonResponse({ note }));
    await run('chats.starred.create', { body: star });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await cachedStarred('c1')).toEqual([note]);
  });

  it('reads all notes when none are cached yet', async () => {
    const note = makeStarredEntry({ id: 'sn9' });
    const other = makeStarredEntry({ id: 'sn1', position: 1 });
    answer(jsonResponse({ note }), jsonResponse({ notes: [note, other] }));
    await run('chats.starred.create', { body: star });
    expect((await cachedStarred('c1'))?.map(({ id }) => id)).toEqual(['sn9', 'sn1']);
  });

  it.each([
    { scope: 'chat', asked: ['PATCH /chats/c1/starred/sn1', 'GET /chats/c1/lorebook'] },
    { scope: 'profile', asked: ['PATCH /chats/c1/starred/sn1'] },
  ])('changing a note of scope $scope asks $asked', async ({ scope, asked: expected }) => {
    const before = makeStarredEntry({ id: 'sn1', book_scope: scope, revision: 1 });
    const after = { ...before, comment: 'hey', revision: 2 };
    await putRecord('starred', 'c1', { notes: [before] });
    const { asked } = answer(jsonResponse({ note: after }), jsonResponse(makeChatLorebook()));
    await run('chats.starred.update', { noteId: 'sn1', body: { expected_revision: 1, comment: 'hey' } });
    expect(asked()).toEqual(expected);
    expect(await cachedStarred('c1')).toEqual([after]);
  });

  it('taking a star away leaves the lorebook alone; deleting the note reads it again', async () => {
    const [first, second] = [makeStarredEntry({ id: 'sn1' }), makeStarredEntry({ id: 'sn2', position: 1 })];
    await putRecord('starred', 'c1', { notes: [first, second] });
    const { asked } = answer(jsonResponse({}), jsonResponse({}), jsonResponse(makeChatLorebook()));
    await run('chats.starred.delete', { noteId: 'sn1', body: { expected_revision: 1 } });
    expect(asked()).toEqual(['DELETE /chats/c1/starred/sn1']);
    expect(await cachedStarred('c1')).toEqual([second]);
    await run('chats.starred.delete', { noteId: 'sn2', body: { expected_revision: 1, with_entry: true } });
    expect(asked().slice(1)).toEqual(['DELETE /chats/c1/starred/sn2', 'GET /chats/c1/lorebook']);
  });

  it('starred reorder and list replace the cached starred record with the full response', async () => {
    const first = makeStarredEntry({ id: 'sn1', position: 0 });
    const second = makeStarredEntry({ id: 'sn2', position: 1 });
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

  it('reads cached notes again after their entry changed, and keeps the entry when that fails', async () => {
    const entry = makeChatLorebookEntry({ id: 'e1' });
    const changed = { ...entry, revision: 2 };
    const note = makeStarredEntry({ id: 'sn1', entry_id: 'e1' });
    const off = { ...note, enabled: false, revision: 2 };
    await putRecord('chat_lorebook', 'c1', makeChatLorebook(entry));
    await putRecord('starred', 'c1', { notes: [note] });
    const { asked } = answer(
      jsonResponse({ entry: changed, size: makeSize(1) }),
      jsonResponse({ notes: [off] }),
      jsonResponse({ entry: { ...changed, revision: 3 }, size: makeSize(1) }),
      errorResponse(500, 'internal', 'boom'),
    );
    await run('chats.lorebook.entries.update', { entryId: 'e1', body: { ...body, expected_revision: 1 } });
    expect(asked()).toEqual(['PUT /chats/c1/lorebook/entries/e1', 'GET /chats/c1/starred']);
    expect(await cachedStarred('c1')).toEqual([off]);
    await run('chats.lorebook.entries.update', { entryId: 'e1', body: { ...body, expected_revision: 2 } });
    expect((await cachedLorebook())?.entries[0]?.revision).toBe(3);
    expect(await cachedStarred('c1')).toEqual([off]);
  });
});
