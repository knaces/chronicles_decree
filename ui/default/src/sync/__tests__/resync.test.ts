import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChatImagesResponseSchema,
  ChatRowsResponseSchema,
  ChatStateResponseSchema,
} from '../../contracts/wire.generated';
import type { ChatDoc, ImageDoc, JobDoc, LiveDoc, RowDoc } from '../db';
import { clearAllTables, db } from '../db';
import {
  clearProfileCaches,
  loadOlderImages,
  loadOlderRows,
  removeChatLocal,
  replaceChatFromSnapshot,
  resyncChat,
} from '../resync';
import {
  jsonResponse,
  makeAction,
  makeChat,
  makeChatState,
  makeImage,
  makeJob,
  makeRow,
  makeSettings,
} from './fixtures';

function rowDoc(chatId: string, overrides: Record<string, unknown> = {}): RowDoc {
  return { ...makeRow(overrides), chatId };
}

function imageDoc(chatId: string, overrides: Record<string, unknown> = {}): ImageDoc {
  const image = makeImage(overrides);
  return { ...image, chatId, anchorTurnId: image.anchor_turn_id ?? undefined };
}

function jobDoc(
  chatId: string,
  overrides: Record<string, unknown> = {},
  artifacts?: JobDoc['artifacts'],
): JobDoc {
  return {
    ...makeJob({ chat_id: chatId, ...overrides }),
    chatId,
    localUpdatedAt: 1,
    artifacts,
  };
}

function live(jobId: string, chatId: string): LiveDoc {
  return {
    jobId,
    chatId,
    operation: 'send',
    status: 'running',
    stages: [],
    artifacts: [],
    committedRowIds: [],
    committedRows: [],
    cursors: { job: 1, stages: {} },
    updatedAt: 1,
    createdAt: 1,
  };
}

function chatDoc(id: string, name: string): ChatDoc {
  return {
    ...makeChat({ id, name }),
    settings: makeSettings(),
    has_more_rows: false,
    has_more_images: false,
    synced_at: 1,
  };
}

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('replaceChatFromSnapshot', () => {
  it('replaces chat summary/settings, newest rows/images window, jobs and actions; preserves older paged history and drops stale live docs', async () => {
    await db.chats.put(chatDoc('c1', 'Old Name'));
    await db.chats.put(chatDoc('c2', 'Other Chat'));

    await db.rows.bulkPut([
      rowDoc('c1', { id: 'r1', position: 10 }),
      rowDoc('c1', { id: 'r2', position: 20, text: 'old r2' }),
      rowDoc('c1', { id: 'r_stale', position: 25 }),
      rowDoc('c2', { id: 'r9', position: 10 }),
    ]);
    await db.images.bulkPut([
      imageDoc('c1', { id: 'i1', position: 1 }),
      imageDoc('c1', { id: 'i_stale', position: 7 }),
      imageDoc('c2', { id: 'i8', position: 1 }),
    ]);

    const keepArtifacts: JobDoc['artifacts'] = [
      { kind: 'guided', row: { kind: 'universe', artifact: { keep: true } } },
    ];
    await db.jobs.bulkPut([
      jobDoc('c1', { id: 'j_active', action_id: 'a2', state: 'running' }),
      jobDoc('c1', { id: 'j_done', action_id: 'a3', state: 'done' }),
      jobDoc('c1', { id: 'j_new', action_id: 'a1', state: 'running' }, keepArtifacts),
      jobDoc('c2', { id: 'j_other_chat', action_id: 'a4', state: 'running' }),
    ]);
    await db.live.bulkPut([
      live('j_active', 'c1'),
      live('j_new', 'c1'),
      live('j_other', 'c1'),
      live('j_other_chat', 'c2'),
    ]);

    const action = makeAction({ id: 'a1', job_id: 'j_new' });
    const state = makeChatState({
      chat: makeChat({ id: 'c1', name: 'New Name', updated_at: 1_700_100_000_000, revision: 2 }),
      settings: makeSettings({ values: { connection_id: 'conn-1' }, revision: 4 }),
      rows: [
        makeRow({ id: 'r2', position: 20, text: 'new r2' }),
        makeRow({ id: 'r3', position: 30, text: 'r3' }),
      ],
      images: [makeImage({ id: 'i2', position: 5, anchor_turn_id: 'r2' })],
      actions: [action],
      jobs: [makeJob({ id: 'j_new', action_id: 'a1', state: 'running', chat_id: 'c1' })],
      has_more_rows: true,
    });

    await replaceChatFromSnapshot(state);

    const chat = await db.chats.get('c1');
    expect(chat?.name).toBe('New Name');
    expect(chat?.revision).toBe(2);
    expect(chat?.settings.values).toEqual({ connection_id: 'conn-1' });
    expect(chat?.settings.revision).toBe(4);
    expect(chat?.has_more_rows).toBe(true);
    expect(chat?.has_more_images).toBe(false);
    expect(chat?.synced_at).toBeGreaterThan(1);
    expect((await db.chats.get('c2'))?.name).toBe('Other Chat');

    const c1Rows = await db.rows.filter((r) => r.chatId === 'c1').toArray();
    // r1 is older paged history (< snapshot window) and is preserved; r_stale
    // is inside the replaced window and dropped.
    expect(c1Rows.map((r) => r.id).sort()).toEqual(['r1', 'r2', 'r3']);
    expect(c1Rows.find((r) => r.id === 'r2')?.text).toBe('new r2');
    expect(await db.rows.get(['c2', 'r9'])).toBeDefined();

    const c1Images = await db.images.filter((i) => i.chatId === 'c1').toArray();
    // i1 is older paged history (< snapshot window) and is preserved; i_stale
    // is inside the replaced window and dropped.
    expect(c1Images.map((i) => i.id).sort()).toEqual(['i1', 'i2']);
    expect(c1Images.find((i) => i.id === 'i2')?.anchorTurnId).toBe('r2');
    expect(await db.images.get(['c2', 'i8'])).toBeDefined();

    const c1Jobs = await db.jobs.where('chatId').equals('c1').toArray();
    expect(c1Jobs.map((j) => j.id).sort()).toEqual(['j_done', 'j_new']);
    expect(c1Jobs.find((j) => j.id === 'j_new')?.artifacts).toEqual(keepArtifacts);
    expect(await db.jobs.get('j_other_chat')).toBeDefined();

    expect(await db.live.get('j_active')).toBeUndefined();
    expect(await db.live.get('j_other')).toBeUndefined();
    expect(await db.live.get('j_new')).toBeDefined();
    expect(await db.live.get('j_other_chat')).toBeDefined();

    const actionsDoc = await db.records.get(['chat_actions', 'c1']);
    expect((actionsDoc?.data as unknown[]).length).toBe(1);
  });

  it('treats a complete snapshot (has_more_rows=false) as authoritative and drops older history', async () => {
    await db.rows.bulkPut([
      rowDoc('c1', { id: 'r_old', position: 5 }),
      rowDoc('c1', { id: 'r_keep', position: 20 }),
    ]);
    const state = makeChatState({
      rows: [makeRow({ id: 'r_keep', position: 20, text: 'fresh' })],
      has_more_rows: false,
    });
    await replaceChatFromSnapshot(state);
    const rows = await db.rows.filter((row) => row.chatId === 'c1').toArray();
    expect(rows.map((row) => row.id)).toEqual(['r_keep']);
  });

  it('validates the snapshot shape before any write through the generated schema', () => {
    const parsed = ChatStateResponseSchema.parse(
      makeChatState({
        rows: [makeRow()],
        images: [makeImage()],
        actions: [makeAction()],
        jobs: [makeJob()],
      }),
    );
    expect(parsed.chat.id).toBe('c1');
    expect(parsed.rows[0]?.created_at).toEqual(expect.any(Number));
    expect(parsed.settings.values).toEqual({ connection_id: 'conn-1' });
  });
});

describe('paging + resync', () => {
  it('loadOlderRows upserts older rows without deleting newer ones and updates has_more', async () => {
    await db.chats.put(chatDoc('c1', 'Chat'));
    await db.rows.bulkPut([
      rowDoc('c1', { id: 'r2', position: 20 }),
      rowDoc('c1', { id: 'r3', position: 30 }),
    ]);
    const older = makeRow({ id: 'r1', position: 10, text: 'older' });
    const response = ChatRowsResponseSchema.parse({ rows: [older], has_more: true });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);
    const result = await loadOlderRows('c1', 20, 10);
    expect(result.has_more).toBe(true);
    expect(result.rows.map((r) => r.id)).toEqual(['r1']);
    const rows = await db.rows.filter((r) => r.chatId === 'c1').toArray();
    expect(rows.map((r) => r.id).sort()).toEqual(['r1', 'r2', 'r3']);
    expect((await db.chats.get('c1'))?.has_more_rows).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/chats/c1/rows?limit=10&before_position=20');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('include');
  });

  it('loadOlderImages upserts older images and returns next_before_position', async () => {
    await db.chats.put(chatDoc('c1', 'Chat'));
    await db.images.bulkPut([imageDoc('c1', { id: 'i2', position: 20 })]);
    const older = makeImage({ id: 'i1', position: 10, anchor_turn_id: 'r1' });
    const response = ChatImagesResponseSchema.parse({
      images: [older],
      has_more: true,
      next_before_position: 10,
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);
    const result = await loadOlderImages('c1', 20, 10);
    expect(result.has_more).toBe(true);
    expect(result.next_before_position).toBe(10);
    expect(result.images.map((i) => i.id)).toEqual(['i1']);
    const images = await db.images.filter((i) => i.chatId === 'c1').toArray();
    expect(images.map((i) => i.id).sort()).toEqual(['i1', 'i2']);
    expect((await db.chats.get('c1'))?.has_more_images).toBe(true);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/chats/c1/images?limit=10&before_position=20');
  });

  it('resyncChat fetches validated ChatStateResponse and applies the replacement', async () => {
    const state = makeChatState({
      settings: makeSettings({ values: { connection_id: 'conn-1' }, revision: 2 }),
      rows: [makeRow({ id: 'r2', position: 20 })],
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(state));
    vi.stubGlobal('fetch', fetchMock);
    await db.rows.put(rowDoc('c1', { id: 'stale', position: 1 }));
    const returned = await resyncChat('c1');
    expect(returned.chat.id).toBe('c1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/chats/c1/state');
    expect(await db.rows.get(['c1', 'stale'])).toBeUndefined();
    expect((await db.chats.get('c1'))?.settings.values.connection_id).toBe('conn-1');
  });

  it('clearProfileCaches clears canonical caches but preserves outbox, drafts, and pending ui-state rows', async () => {
    await db.chats.put(chatDoc('c1', 'Chat'));
    await db.rows.put(rowDoc('c1'));
    await db.images.put(imageDoc('c1'));
    await db.records.put({ kind: 'party', id: 'c1', data: {}, updatedAt: 1 });
    await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'unsent draft', updatedAt: 1 });
    await db.outbox.add({
      messageKey: 'chat:c1:send:1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      state: 'pending',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.uiState.put({
      ui: 'default',
      namespace: 'ui.prefs',
      key: 'pending',
      scope: 'ui',
      value: true,
      revision: 0,
      schemaVersion: 1,
      updatedAt: 1,
      pending: true,
      localUpdatedAt: 1,
    });
    await db.uiState.put({
      ui: 'default',
      namespace: 'ui.prefs',
      key: 'cached',
      scope: 'ui',
      value: true,
      revision: 1,
      schemaVersion: 1,
      updatedAt: 1,
      pending: false,
      localUpdatedAt: 1,
    });

    await clearProfileCaches();

    expect(await db.chats.count()).toBe(0);
    expect(await db.rows.count()).toBe(0);
    expect(await db.images.count()).toBe(0);
    expect(await db.records.count()).toBe(0);
    const draft = await db.drafts.get('chat:c1');
    expect(draft?.text).toBe('unsent draft');
    expect(await db.outbox.count()).toBe(1);
    expect(await db.uiState.get(['default', 'ui.prefs', 'pending', 'ui'])).toBeDefined();
    expect(await db.uiState.get(['default', 'ui.prefs', 'cached', 'ui'])).toBeUndefined();
  });

  it('removeChatLocal removes chat rows/images/jobs/live/records', async () => {
    await db.chats.put(chatDoc('c1', 'Chat'));
    await db.rows.put(rowDoc('c1'));
    await db.images.put(imageDoc('c1'));
    await db.jobs.put(jobDoc('c1'));
    await db.live.put(live('j1', 'c1'));
    await db.records.put({ kind: 'party', id: 'c1', data: {}, updatedAt: 1 });
    await removeChatLocal('c1');
    expect(await db.chats.get('c1')).toBeUndefined();
    expect(await db.rows.get(['c1', 'r1'])).toBeUndefined();
    expect(await db.images.get(['c1', 'img1'])).toBeUndefined();
    expect(await db.jobs.get('j1')).toBeUndefined();
    expect(await db.live.get('j1')).toBeUndefined();
    expect(await db.records.get(['party', 'c1'])).toBeUndefined();
  });
});
