import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChatImagesResponseSchema,
  ChatRowsResponseSchema,
  ChatStateResponseSchema,
} from '../../contracts/wire.generated';
import type { ChatDoc, ImageDoc, JobDoc, LiveDoc, RowDoc, UiStateDoc } from '../db';
import {
  META_ACCOUNT,
  META_AUTH_STATUS,
  META_CAPABILITIES,
  META_LAST_VIEWED,
  META_SYNC_STATUS,
  META_UI_STATE_CURSOR,
  META_UI_STATE_HYDRATED,
  META_WORKER_HEARTBEAT,
  chatLastSeqKey,
  clearAllTables,
  db,
  jobChatKey,
  jobCursorKey,
} from '../db';
import {
  applyChatList,
  loadOlderImages,
  loadOlderRows,
  removeChatLocal,
  replaceChatFromSnapshot,
  resyncChat,
  resetLocalMirror,
  upsertChatInfo,
} from '../resync';
import {
  uiStateDeleteMessageKey,
  uiStateGroup,
  uiStateMessageKey,
  uiStateRowDeletePath,
  uiStateRowPath,
} from '../ui-state';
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
  it('marks a chat as read only once its contents were, not from its list entry', async () => {
    const chat = makeChat({ id: 'c1' });
    await applyChatList([chat]);
    await upsertChatInfo(chat);
    expect((await db.chats.get('c1'))?.synced_at).toBe(0);
    await replaceChatFromSnapshot(makeChatState({ chat }));
    const read = (await db.chats.get('c1'))?.synced_at;
    expect(read).toBeGreaterThan(0);
    await applyChatList([chat]);
    expect((await db.chats.get('c1'))?.synced_at).toBe(read);
  });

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
      imageDoc('c1', { id: 'i2', position: 5 }),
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
      has_more_images: true,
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
    expect(chat?.has_more_images).toBe(true);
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

  it('resetLocalMirror clears every profile table and profile meta key while preserving runtime meta and auth status', async () => {
    await db.chats.put(chatDoc('c1', 'Chat'));
    await db.rows.put(rowDoc('c1'));
    await db.images.put(imageDoc('c1'));
    await db.jobs.put(jobDoc('c1'));
    await db.live.put(live('j1', 'c1'));
    await db.records.put({ kind: 'party', id: 'c1', data: {}, updatedAt: 1 });
    await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'unsent draft', updatedAt: 1 });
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
    await db.outbox.add({
      messageKey: 'chat:c1:send:1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      state: 'pending',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.uiState.bulkPut([
      {
        ui: 'nuxtui',
        namespace: 'ui.prefs',
        key: 'pending',
        scope: 'ui',
        value: true,
        revision: 0,
        schemaVersion: 1,
        updatedAt: 1,
        pending: true,
        localUpdatedAt: 1,
      },
      {
        ui: 'nuxtui',
        namespace: 'ui.prefs',
        key: 'cached',
        scope: 'ui',
        value: true,
        revision: 1,
        schemaVersion: 1,
        updatedAt: 1,
        pending: false,
        localUpdatedAt: 1,
      },
    ]);
    const authStatus = { authenticated: true, account: { id: 'acc:1' } };
    const syncStatus = { state: 'authenticated', updatedAt: 5 };
    const heartbeat = {
      instanceId: 'worker-1',
      lastActiveAt: 5,
    };
    await db.meta.bulkPut([
      { key: META_CAPABILITIES, value: { api_version: '1' }, updatedAt: 1 },
      { key: META_LAST_VIEWED, value: 6, updatedAt: 1 },
      { key: META_AUTH_STATUS, value: authStatus, updatedAt: 1 },
      { key: META_ACCOUNT, value: { id: 'acc:1' }, updatedAt: 1 },
      { key: META_SYNC_STATUS, value: syncStatus, updatedAt: 1 },
      { key: META_WORKER_HEARTBEAT, value: heartbeat, updatedAt: 1 },
      { key: META_UI_STATE_CURSOR, value: 7, updatedAt: 1 },
      { key: META_UI_STATE_HYDRATED, value: 9, updatedAt: 1 },
      { key: jobCursorKey('j1'), value: 3, updatedAt: 1 },
      { key: jobChatKey('j1'), value: 'c1', updatedAt: 1 },
      { key: chatLastSeqKey('c1'), value: 11, updatedAt: 1 },
      { key: 'profile:scratch', value: 'x', updatedAt: 1 },
    ]);

    await resetLocalMirror();

    expect(await db.chats.count()).toBe(0);
    expect(await db.rows.count()).toBe(0);
    expect(await db.images.count()).toBe(0);
    expect(await db.jobs.count()).toBe(0);
    expect(await db.live.count()).toBe(0);
    expect(await db.records.count()).toBe(0);
    expect(await db.drafts.count()).toBe(0);
    expect(await db.extensions.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.uiState.count()).toBe(0);

    expect((await db.meta.get(META_CAPABILITIES))?.value).toEqual({ api_version: '1' });
    expect((await db.meta.get(META_LAST_VIEWED))?.value).toBe(6);
    expect((await db.meta.get(META_AUTH_STATUS))?.value).toEqual(authStatus);
    expect((await db.meta.get(META_ACCOUNT))?.value).toEqual({ id: 'acc:1' });
    expect((await db.meta.get(META_SYNC_STATUS))?.value).toEqual(syncStatus);
    expect((await db.meta.get(META_WORKER_HEARTBEAT))?.value).toEqual(heartbeat);
    for (const key of [
      META_UI_STATE_CURSOR,
      META_UI_STATE_HYDRATED,
      jobCursorKey('j1'),
      jobChatKey('j1'),
      chatLastSeqKey('c1'),
      'profile:scratch',
    ]) {
      expect(await db.meta.get(key)).toBeUndefined();
    }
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

  it('removeChatLocal clears chat meta/live/uiState/outbox while preserving other chats and the ui scope', async () => {
    const uiRow = (
      namespace: string,
      key: string,
      scope: string,
      pending = false,
    ): UiStateDoc => ({
      ui: 'nuxtui',
      namespace,
      key,
      scope,
      value: { open: true },
      revision: 1,
      schemaVersion: 1,
      updatedAt: 1,
      pending,
      localUpdatedAt: 1,
    });
    await db.chats.bulkPut([chatDoc('c1', 'Chat 1'), chatDoc('c2', 'Chat 2')]);
    await db.rows.bulkPut([rowDoc('c1'), rowDoc('c2')]);
    await db.images.bulkPut([imageDoc('c1'), imageDoc('c2')]);
    await db.jobs.bulkPut([
      jobDoc('c1', { id: 'j1', chat_id: 'c1' }),
      jobDoc('c2', { id: 'j2', chat_id: 'c2' }),
    ]);
    await db.live.bulkPut([live('j1', 'c1'), live('j_live_only', 'c1'), live('j2', 'c2')]);
    await db.meta.bulkPut([
      { key: chatLastSeqKey('c1'), value: 12, updatedAt: 1 },
      { key: jobCursorKey('j1'), value: 12, updatedAt: 1 },
      { key: jobChatKey('j1'), value: 'c1', updatedAt: 1 },
      { key: jobCursorKey('j_live_only'), value: 4, updatedAt: 1 },
      { key: jobChatKey('j_live_only'), value: 'c1', updatedAt: 1 },
      { key: chatLastSeqKey('c2'), value: 7, updatedAt: 1 },
      { key: jobCursorKey('j2'), value: 7, updatedAt: 1 },
      { key: jobChatKey('j2'), value: 'c2', updatedAt: 1 },
      { key: 'uiState:cursor', value: 3, updatedAt: 1 },
    ]);
    await db.uiState.bulkPut([
      uiRow('ui.surfaces', 'panel', 'chat:c1', true),
      uiRow('ui.layout', 'panels', 'chat:c1'),
      uiRow('ui.surfaces', 'panel', 'chat:c2'),
      uiRow('ui.prefs', 'theme', 'ui'),
      uiRow('ui.surfaces', 'panel', 'chat:c10'),
    ]);

    const outboxRow = (overrides: Record<string, unknown>) => ({
      messageKey: 'k',
      group: 'g',
      intentKind: 'request' as const,
      state: 'pending' as const,
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    });
    const panelAddress = (scope: string) => ({
      namespace: 'ui.surfaces',
      key: 'panel',
      scope,
    });
    await db.outbox.bulkAdd([
      outboxRow({
        messageKey: 'chat:c1:send:1',
        group: 'chat:c1:turn',
        intentKind: 'action-stream',
        method: 'POST',
        path: '/chats/c1/actions',
        actionType: 'send',
        payload: {},
        chatId: 'c1',
      }),
      outboxRow({
        messageKey: 'chat:c1:meta:1',
        group: 'chat:c1:meta',
        method: 'PATCH',
        path: '/chats/c1/settings',
      }),
      outboxRow({
        messageKey: 'custom:c1:1',
        group: 'custom',
        path: '/chats/c1/settings',
        chatId: 'c1',
      }),
      outboxRow({
        messageKey: uiStateMessageKey(panelAddress('chat:c1')),
        group: uiStateGroup('ui.surfaces'),
        intentKind: 'uistate-put',
        method: 'PUT',
        path: uiStateRowPath(panelAddress('chat:c1')),
        body: { value: { open: true }, revision: 0, schema_version: 1 },
      }),
      outboxRow({
        messageKey: uiStateDeleteMessageKey(panelAddress('chat:c1')),
        group: uiStateGroup('ui.surfaces'),
        method: 'DELETE',
        path: uiStateRowDeletePath(panelAddress('chat:c1')),
      }),
      outboxRow({
        messageKey: 'chat:c10:send:1',
        group: 'chat:c10:turn',
        intentKind: 'action-stream',
        method: 'POST',
        path: '/chats/c10/actions',
        actionType: 'send',
        payload: {},
        chatId: 'c10',
      }),
      outboxRow({
        messageKey: 'chat:c2:send:1',
        group: 'chat:c2:turn',
        intentKind: 'action-stream',
        method: 'POST',
        path: '/chats/c2/actions',
        actionType: 'send',
        payload: {},
        chatId: 'c2',
      }),
      outboxRow({
        messageKey: 'chat:c2:meta:1',
        group: 'chat:c2:meta',
        path: '/chats/c2/settings',
      }),
      outboxRow({
        messageKey: uiStateMessageKey(panelAddress('chat:c2')),
        group: uiStateGroup('ui.surfaces'),
        intentKind: 'uistate-patch',
        method: 'PUT',
        path: uiStateRowPath(panelAddress('chat:c2')),
        body: { patch: {}, revision: 1, schema_version: 1 },
      }),
      outboxRow({
        messageKey: uiStateMessageKey(panelAddress('ui')),
        group: uiStateGroup('ui.surfaces'),
        intentKind: 'uistate-patch',
        method: 'PUT',
        path: uiStateRowPath(panelAddress('ui')),
        body: { patch: {}, revision: 1, schema_version: 1 },
      }),
      outboxRow({
        messageKey: 'guided:card:1',
        group: 'guided:actions',
        intentKind: 'action-stream',
        method: 'POST',
        path: '/guided/actions',
        actionType: 'card',
        payload: {},
      }),
    ]);

    await removeChatLocal('c1');
    await removeChatLocal('c1');

    expect(await db.chats.get('c1')).toBeUndefined();
    expect(await db.chats.get('c2')).toBeDefined();
    expect(await db.rows.get(['c1', 'r1'])).toBeUndefined();
    expect(await db.rows.get(['c2', 'r1'])).toBeDefined();
    expect(await db.images.get(['c1', 'img1'])).toBeUndefined();
    expect(await db.images.get(['c2', 'img1'])).toBeDefined();
    expect(await db.jobs.get('j1')).toBeUndefined();
    expect(await db.jobs.get('j2')).toBeDefined();
    expect(await db.live.get('j1')).toBeUndefined();
    expect(await db.live.get('j_live_only')).toBeUndefined();
    expect(await db.live.get('j2')).toBeDefined();

    expect(await db.meta.get(chatLastSeqKey('c1'))).toBeUndefined();
    expect(await db.meta.get(jobCursorKey('j1'))).toBeUndefined();
    expect(await db.meta.get(jobChatKey('j1'))).toBeUndefined();
    expect(await db.meta.get(jobCursorKey('j_live_only'))).toBeUndefined();
    expect(await db.meta.get(jobChatKey('j_live_only'))).toBeUndefined();
    expect(await db.meta.get(chatLastSeqKey('c2'))).toBeDefined();
    expect(await db.meta.get(jobCursorKey('j2'))).toBeDefined();
    expect(await db.meta.get(jobChatKey('j2'))).toBeDefined();
    expect(await db.meta.get('uiState:cursor')).toBeDefined();

    expect(await db.uiState.get(['nuxtui', 'ui.surfaces', 'panel', 'chat:c1'])).toBeUndefined();
    expect(await db.uiState.get(['nuxtui', 'ui.layout', 'panels', 'chat:c1'])).toBeUndefined();
    expect(await db.uiState.get(['nuxtui', 'ui.surfaces', 'panel', 'chat:c2'])).toBeDefined();
    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui'])).toBeDefined();
    expect(await db.uiState.get(['nuxtui', 'ui.surfaces', 'panel', 'chat:c10'])).toBeDefined();

    const remainingOutbox = (await db.outbox.toArray()).map((row) => row.messageKey).sort();
    expect(remainingOutbox).toEqual([
      'chat:c10:send:1',
      'chat:c2:meta:1',
      'chat:c2:send:1',
      'guided:card:1',
      uiStateMessageKey(panelAddress('chat:c2')),
      uiStateMessageKey(panelAddress('ui')),
    ]);
  });
});
