import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import { chatBookKey, getRecordDoc, putRecord } from '../records';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse } from './fixtures';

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

function makeEntry(id: string, position: number, revision = 2) {
  return {
    id,
    book_id: 'b1',
    key: id,
    position,
    spec: { enabled: true, description: `entry ${id}` },
    revision,
    created_at: 1,
    updated_at: 2,
  };
}

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('library lorebook entry reorder rpc', () => {
  it('posts the permutation with book revision CAS and mirrors returned entries', async () => {
    const reordered = [makeEntry('e2', 0), makeEntry('e1', 1)];
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ entries: reordered }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const result = await call(
      'library.lorebooks.entries.reorder',
      { bookId: 'b1', body: { entry_ids: ['e2', 'e1'], expected_revision: 3 } },
      makeCtx(),
    );
    expect(result).toEqual({ items: reordered });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/lorebooks/b1/entries/reorder');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      entry_ids: ['e2', 'e1'],
      expected_revision: 3,
    });
    expect((await getRecordDoc('lorebook_entry', 'e1'))?.data).toEqual(reordered[1]);
    expect((await getRecordDoc('lorebook_entry', 'e2'))?.data).toEqual(reordered[0]);
  });
});

describe('lorebook size after an entry save', () => {
  const size = (entries: number) => ({
    entries,
    tokens: entries * 10,
    always_entries: 0,
    always_tokens: 0,
    ignore_budget_entries: 0,
    ignore_budget_tokens: 0,
  });

  it.each([
    { kind: 'lorebook' as const, prefix: 'library.lorebooks', params: { bookId: 'b1' }, record: 'b1' },
    {
      kind: 'chat_lorebook' as const,
      prefix: 'chats.lorebooks',
      params: { chatId: 'c1', bookId: 'b1' },
      record: chatBookKey('c1', 'b1'),
    },
  ])('$prefix: the stored book takes the size each answer brings', async ({ kind, prefix, params, record }) => {
    await putRecord(kind, record, { id: 'b1', name: 'Harbor', size: size(1) });
    const entry = makeEntry('e2', 1);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ entry, size: size(2) }))
      .mockResolvedValueOnce(jsonResponse({ entry, size: size(3) }))
      .mockResolvedValueOnce(jsonResponse({ size: size(0) }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const stored = async () => (await getRecordDoc(kind, record))?.data;
    const body = { key: 'e2', position: 1, spec: { description: 'entry e2' } };

    await call(`${prefix}.entries.create`, { ...params, body }, makeCtx());
    expect(await stored()).toEqual({ id: 'b1', name: 'Harbor', size: size(2) });
    await call(
      `${prefix}.entries.update`,
      { ...params, entryId: 'e2', body: { ...body, expected_revision: 2 } },
      makeCtx(),
    );
    expect(await stored()).toMatchObject({ size: size(3) });
    await call(
      `${prefix}.entries.delete`,
      { ...params, entryId: 'e2', body: { expected_revision: 2 } },
      makeCtx(),
    );
    expect(await stored()).toMatchObject({ size: size(0) });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
