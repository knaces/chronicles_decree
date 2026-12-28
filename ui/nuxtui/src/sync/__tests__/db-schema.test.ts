import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DB_NAME,
  META_ACCOUNT,
  META_AUTH_STATUS,
  META_CAPABILITIES,
  META_SYNC_STATUS,
  META_UI_STATE_CURSOR,
  META_UI_STATE_HYDRATED,
  chatLastSeqKey,
  clearAllTables,
  db,
  jobChatKey,
  jobCursorKey,
  mirrorTables,
} from '../db';
import { makeChat, makeImage, makeJob, makeRow, makeSettings } from './fixtures';

const EXPECTED_PRIMARY: Record<string, string> = {
  meta: 'key',
  chats: 'id',
  rows: '[chatId+id]',
  images: '[chatId+id]',
  jobs: 'id',
  live: 'jobId',
  drafts: 'key',
  documentRuns: 'key',
  uiState: '[ui+namespace+key+scope]',
  outbox: '++seq',
  records: '[kind+id]',
  extensions: '[chatId+extUid+namespace+entry]',
};

const EXPECTED_INDEXES: Record<string, string[]> = {
  rows: ['[chatId+position]'],
  images: ['[chatId+position]', '[chatId+anchorTurnId]'],
  jobs: ['chatId', 'state'],
  outbox: ['&messageKey', '[state+seq]', '[group+state]'],
  records: ['kind'],
};

function expectCurrentSchema(): void {
  expect(db.tables.map((table) => table.name).sort()).toEqual(Object.keys(EXPECTED_PRIMARY).sort());
  for (const table of db.tables) {
    expect(table.schema.primKey.src).toBe(EXPECTED_PRIMARY[table.name]);
    expect(table.schema.indexes.map((index) => index.src).sort()).toEqual(
      [...(EXPECTED_INDEXES[table.name] ?? [])].sort(),
    );
  }
}

async function deleteMirrorDb(): Promise<void> {
  if (db.isOpen()) db.close();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function deleteNamedDb(name: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

function uiStateRow(key: string, pending = true) {
  return {
    ui: 'nuxtui',
    namespace: 'ui.prefs',
    key,
    scope: 'ui',
    value: true,
    revision: 0,
    schemaVersion: 1,
    updatedAt: 1,
    pending,
    localUpdatedAt: 1,
  };
}

function outboxRow() {
  return {
    messageKey: 'chat:c1:send:1',
    group: 'chat:c1:turn',
    intentKind: 'action-stream' as const,
    state: 'pending' as const,
    attempts: 0,
    createdAt: 1,
    updatedAt: 1,
  };
}

async function seedMirror(): Promise<void> {
  await db.chats.put({
    ...makeChat({ id: 'c1', name: 'Old Chat' }),
    settings: makeSettings(),
    has_more_rows: false,
    has_more_images: false,
    synced_at: 1,
  });
  await db.rows.put({ ...makeRow({ id: 'r1', position: 10 }), chatId: 'c1' });
  await db.images.put({ ...makeImage({ id: 'img1', position: 5 }), chatId: 'c1' });
  await db.jobs.put({ ...makeJob({ id: 'j1', chat_id: 'c1' }), chatId: 'c1', localUpdatedAt: 1 });
  await db.live.put({
    jobId: 'j1',
    chatId: 'c1',
    operation: 'send',
    status: 'running',
    stages: [],
    artifacts: [],
    committedRowIds: [],
    committedRows: [],
    cursors: { job: 1, stages: {} },
    updatedAt: 1,
    createdAt: 1,
  });
  await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'old draft', updatedAt: 1 });
  await db.uiState.put(uiStateRow('pending', true));
  await db.outbox.add(outboxRow());
  await db.records.put({ kind: 'party', id: 'c1', data: {}, updatedAt: 1 });
  await db.extensions.put({
    chatId: 'c1',
    extUid: 'ext',
    namespace: 'ns',
    entry: 'e',
    value: { n: 1 },
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    storedAt: 1,
  });
  await db.meta.bulkPut([
    { key: META_CAPABILITIES, value: { api_version: '1', build_version: 'old', features: {} }, updatedAt: 1 },
    { key: META_AUTH_STATUS, value: { authenticated: true }, updatedAt: 1 },
    { key: META_ACCOUNT, value: { id: 'acc:1' }, updatedAt: 1 },
    { key: META_SYNC_STATUS, value: { state: 'authenticated', updatedAt: 1 }, updatedAt: 1 },
    { key: META_UI_STATE_CURSOR, value: 9, updatedAt: 1 },
    { key: META_UI_STATE_HYDRATED, value: 9, updatedAt: 1 },
    { key: jobCursorKey('j1'), value: 4, updatedAt: 1 },
    { key: jobChatKey('j1'), value: 'c1', updatedAt: 1 },
    { key: chatLastSeqKey('c1'), value: 12, updatedAt: 1 },
  ]);
}

const PROFILE_TABLES = [
  'chats',
  'rows',
  'images',
  'jobs',
  'live',
  'drafts',
  'documentRuns',
  'uiState',
  'outbox',
  'records',
  'extensions',
] as const;

async function profileCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const name of PROFILE_TABLES) counts[name] = await db.table(name).count();
  return counts;
}

beforeEach(async () => {
  await deleteMirrorDb();
});

afterEach(() => {
  if (db.isOpen()) db.close();
});

describe('local mirror schema', () => {
  it('keeps the one database across reopening', async () => {
    expect(DB_NAME).toBe('nuxtui-ui-v3');
    await db.open();
    await seedMirror();
    const before = await profileCounts();
    db.close();
    await db.open();
    expectCurrentSchema();
    expect(await profileCounts()).toEqual(before);
  });

  it('drops the chat lorebooks of older builds and keeps unsent changes of their entries', async () => {
    const old = new Dexie(DB_NAME);
    old.version(4).stores(
      Object.fromEntries(
        Object.entries(EXPECTED_PRIMARY).map(([name, key]) => [name, [key, ...(EXPECTED_INDEXES[name] ?? [])].join(', ')]),
      ),
    );
    await old.open();
    await old.table('records').bulkPut([
      { kind: 'chat_lorebook', id: 'c1:b1', data: {}, updatedAt: 1 },
      { kind: 'chat_lorebook_entry', id: 'c1:b1:e1', data: {}, updatedAt: 1 },
      { kind: 'starred', id: 'c1', data: {}, updatedAt: 1 },
    ]);
    for (const actionType of ['chats.lorebooks.entries.update', 'chats.lorebooks.update', 'chats.starred.write']) {
      await old.table('outbox').add({ ...outboxRow(), messageKey: actionType, intentKind: 'request', actionType });
    }
    old.close();

    await db.open();
    expectCurrentSchema();
    expect((await db.records.toArray()).map((row) => row.kind)).toEqual(['starred']);
    expect((await db.outbox.toArray()).map((row) => row.actionType)).toEqual([
      'chats.lorebook.entries.update',
      'chats.starred.write',
    ]);
  });

  it('keeps mirrorTables and clearAllTables aligned with every Dexie table', async () => {
    await db.open();
    expect(mirrorTables().map((table) => table.name).sort()).toEqual(
      db.tables.map((table) => table.name).sort(),
    );
    await seedMirror();
    await clearAllTables();
    expect(await db.meta.count()).toBe(0);
    expect(Object.values(await profileCounts()).every((count) => count === 0)).toBe(true);
  });
});
