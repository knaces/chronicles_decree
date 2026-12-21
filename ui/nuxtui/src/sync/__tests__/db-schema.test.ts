import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DB_NAME,
  META_ACCOUNT,
  META_AUTH_STATUS,
  META_CAPABILITIES,
  META_SCHEMA_VERSION,
  META_SYNC_STATUS,
  META_UI_STATE_CURSOR,
  META_UI_STATE_HYDRATED,
  chatLastSeqKey,
  clearAllTables,
  db,
  ensureLocalSchema,
  jobChatKey,
  jobCursorKey,
  mirrorTables,
} from '../db';
import { SYNC_SCHEMA_VERSION } from '../worker-rpc';
import { makeChat, makeImage, makeJob, makeRow, makeSettings } from './fixtures';

const EXPECTED_PRIMARY: Record<string, string> = {
  meta: 'key',
  chats: 'id',
  rows: '[chatId+id]',
  images: '[chatId+id]',
  jobs: 'id',
  live: 'jobId',
  drafts: 'key',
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

describe('local mirror schema versioning', () => {
  it('versions the DB name by schema and opens the current DB even while old-named connections stay open', async () => {
    expect(DB_NAME).toBe(`nuxtui-ui-v${SYNC_SCHEMA_VERSION}`);
    expect(DB_NAME).not.toBe('nuxtui-ui');
    const previousName = `nuxtui-ui-v${SYNC_SCHEMA_VERSION - 1}`;
    const legacy = new Dexie('nuxtui-ui');
    legacy.version(1).stores({ meta: 'key', chats: 'id', rows: '[chatId+id]' });
    await legacy.open();
    await legacy.table('meta').put({ key: META_CAPABILITIES, value: { api_version: '0' }, updatedAt: 1 });
    await legacy.table('chats').put({ id: 'c-legacy', name: 'Legacy' });
    const older = new Dexie(previousName);
    older.version(1).stores({ meta: 'key', chats: 'id' });
    await older.open();
    await older.table('meta').put({
      key: META_SCHEMA_VERSION,
      value: SYNC_SCHEMA_VERSION - 1,
      updatedAt: 1,
    });
    try {
      // Old-schema connections/workers cannot block the current schema's open.
      await expect(db.open()).resolves.toBeDefined();
      await ensureLocalSchema();

      expectCurrentSchema();
      expect(await profileCounts()).toEqual({
        chats: 0,
        rows: 0,
        images: 0,
        jobs: 0,
        live: 0,
        drafts: 0,
        uiState: 0,
        outbox: 0,
        records: 0,
        extensions: 0,
      });
      expect((await db.meta.get(META_SCHEMA_VERSION))?.value).toBe(SYNC_SCHEMA_VERSION);
      // Abandoned old-named mirrors stay untouched (no migration/cleanup).
      expect(await legacy.table('chats').get('c-legacy')).toMatchObject({ name: 'Legacy' });
      expect(await older.table('meta').get(META_SCHEMA_VERSION)).toMatchObject({
        value: SYNC_SCHEMA_VERSION - 1,
      });
    } finally {
      legacy.close();
      older.close();
      await deleteNamedDb('nuxtui-ui');
      await deleteNamedDb(previousName);
    }
  });

  it('wipes an absent marker on a populated current DB, preserving only capabilities and writing the marker', async () => {
    await db.open();
    await seedMirror();

    await ensureLocalSchema();

    expectCurrentSchema();
    expect(await profileCounts()).toEqual({
      chats: 0,
      rows: 0,
      images: 0,
      jobs: 0,
      live: 0,
      drafts: 0,
      uiState: 0,
      outbox: 0,
      records: 0,
      extensions: 0,
    });
    expect((await db.meta.get(META_SCHEMA_VERSION))?.value).toBe(SYNC_SCHEMA_VERSION);
    expect((await db.meta.get(META_CAPABILITIES))?.value).toMatchObject({ api_version: '1' });
    for (const key of [
      META_AUTH_STATUS,
      META_ACCOUNT,
      META_SYNC_STATUS,
      META_UI_STATE_CURSOR,
      META_UI_STATE_HYDRATED,
      jobCursorKey('j1'),
      jobChatKey('j1'),
      chatLastSeqKey('c1'),
    ]) {
      expect(await db.meta.get(key)).toBeUndefined();
    }
  });

  it('wipes a mismatched schema marker on a current DB and recreates the marker without migration', async () => {
    await db.open();
    await seedMirror();
    await db.meta.put({
      key: META_SCHEMA_VERSION,
      value: SYNC_SCHEMA_VERSION - 1,
      updatedAt: 1,
    });

    await ensureLocalSchema();

    expectCurrentSchema();
    expect(await db.drafts.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.uiState.count()).toBe(0);
    expect(await db.records.count()).toBe(0);
    expect(await db.meta.count()).toBe(2);
    expect((await db.meta.get(META_SCHEMA_VERSION))?.value).toBe(SYNC_SCHEMA_VERSION);
    expect((await db.meta.get(META_CAPABILITIES))?.value).toMatchObject({ api_version: '1' });
  });

  it('preserves the local mirror across close/reopen when the schema marker matches (normal reload)', async () => {
    await db.open();
    await ensureLocalSchema();
    await seedMirror();
    await db.meta.put({ key: META_SCHEMA_VERSION, value: SYNC_SCHEMA_VERSION, updatedAt: 1 });
    db.close();

    await db.open();
    await ensureLocalSchema();

    expectCurrentSchema();
    expect((await db.drafts.get('chat:c1'))?.text).toBe('old draft');
    expect(await db.outbox.count()).toBe(1);
    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'pending', 'ui'])).toBeDefined();
    expect(await db.records.get(['party', 'c1'])).toBeDefined();
    expect((await db.meta.get(META_SCHEMA_VERSION))?.value).toBe(SYNC_SCHEMA_VERSION);
    expect(await db.meta.get(META_UI_STATE_CURSOR)).toBeDefined();
  });

  it('keeps mirrorTables and clearAllTables aligned with every Dexie table', async () => {
    await db.open();
    await ensureLocalSchema();
    expect(mirrorTables().map((table) => table.name).sort()).toEqual(
      db.tables.map((table) => table.name).sort(),
    );
    await seedMirror();
    await clearAllTables();
    expect(await db.meta.count()).toBe(0);
    expect(Object.values(await profileCounts()).every((count) => count === 0)).toBe(true);
  });
});
