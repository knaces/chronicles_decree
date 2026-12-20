import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import { getRecordDoc } from '../records';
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
