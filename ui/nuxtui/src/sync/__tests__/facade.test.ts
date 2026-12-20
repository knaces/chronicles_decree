import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { clearAllTables, db, setMeta } from '../db';
import { enqueueIntent } from '../outbox';
import { sync } from '../facade';
import { connectWorkerClient } from '../worker-client';
import type { ChatDoc, RowDoc, ImageDoc } from '../db';
import {
  jsonResponse,
  makeChat,
  makeImage,
  makeRow,
  makeSettings,
  makeUiStateRow,
} from './fixtures';

function chat(id: string, updatedAt: number): ChatDoc {
  return {
    ...makeChat({ id, name: `Chat ${id}`, updated_at: updatedAt }),
    settings: makeSettings(),
    has_more_rows: false,
    has_more_images: false,
    synced_at: 1,
  };
}

function row(chatId: string, id: string, position: number): RowDoc {
  return { ...makeRow({ id, position, text: `t-${id}` }), chatId };
}

function image(chatId: string, id: string, position: number): ImageDoc {
  const img = makeImage({ id, position });
  return { ...img, chatId };
}

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('facade observables over liveQuery', () => {
  it('observes rows and images per chat sorted by position without leaking other chats', async () => {
    await db.rows.bulkPut([
      row('c1', 'r3', 30),
      row('c1', 'r1', 10),
      row('c1', 'r2', 20),
      row('c2', 'x1', 5),
    ]);
    await db.images.bulkPut([image('c1', 'i2', 20), image('c1', 'i1', 10), image('c2', 'x', 1)]);
    const rows = await firstValueFrom(sync.observeChatRows('c1'));
    expect(rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    const images = await firstValueFrom(sync.observeChatImages('c1'));
    expect(images.map((i) => i.id)).toEqual(['i1', 'i2']);
  });

  it('observes chats, outbox, ui state, records, extensions and meta', async () => {
    await db.chats.bulkPut([chat('c1', 1_700_000_000_000), chat('c2', 1_700_000_100_000)]);
    const chats = await firstValueFrom(sync.observeChats());
    expect(chats.map((c) => c.id)).toEqual(['c2', 'c1']);

    await db.outbox.bulkPut([
      { seq: 1, messageKey: 'a', group: 'g1', intentKind: 'request', state: 'pending', attempts: 0, createdAt: 1, updatedAt: 1 },
      { seq: 2, messageKey: 'b', group: 'g2', intentKind: 'request', state: 'pending', attempts: 0, createdAt: 2, updatedAt: 2 },
      { seq: 3, messageKey: 'c', group: 'g1', intentKind: 'request', state: 'pending', attempts: 0, createdAt: 3, updatedAt: 3 },
    ]);
    const outbox = await firstValueFrom(sync.observeOutbox());
    expect(outbox.map((r) => r.messageKey)).toEqual(['a', 'b', 'c']);

    await db.uiState.put({
      ui: 'nuxtui',
      namespace: 'ui.prefs',
      key: 'theme',
      scope: 'ui',
      value: { mode: 'dark' },
      revision: 2,
      schemaVersion: 1,
      updatedAt: 1_700_000_000_000,
      pending: false,
      localUpdatedAt: 1,
    });
    const rowDoc = await firstValueFrom(sync.observeUiStateRow('ui.prefs', 'theme'));
    expect(rowDoc?.value).toEqual({ mode: 'dark' });
    const allState = await firstValueFrom(sync.observeUiState('ui.prefs'));
    expect(allState).toHaveLength(1);

    await db.records.put({ kind: 'universe', id: 'u1', data: { id: 'u1', name: 'U' }, updatedAt: 1 });
    const records = await firstValueFrom(sync.observeRecords('universe'));
    expect(records.map((r) => r.id)).toEqual(['u1']);
    const one = await firstValueFrom(sync.observeRecord('universe', 'u1'));
    expect((one?.data as { name: string }).name).toBe('U');

    await db.extensions.put({
      chatId: 'c1',
      extUid: 'ext',
      namespace: 'ns',
      entry: 'e',
      value: 1,
      revision: 1,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      storedAt: 1,
    });
    const extensions = await firstValueFrom(sync.observeExtensions('c1'));
    expect(extensions).toHaveLength(1);

    await setMeta('probe', { n: 1 });
    const meta = await firstValueFrom(sync.observeMeta<{ n: number }>('probe'));
    expect(meta).toEqual({ n: 1 });
  });

  it('exposes retryFailed/discardFailed to unblock paused outbox groups', async () => {
    const row = await enqueueIntent({
      messageKey: 'chat:c1:send:1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/chats/c1/actions',
      actionType: 'send',
      payload: { text: 'hello' },
      chatId: 'c1',
    });
    await db.outbox.update(row.seq ?? 0, {
      state: 'failed',
      error: { name: 'ApiError', code: 'validation', message: 'bad', status: 400, retryable: false, network: false },
    });
    expect(await sync.retryFailed(row.seq ?? 0)).toBe(true);
    expect((await db.outbox.get(row.seq ?? 0))?.state).toBe('pending');

    await db.outbox.update(row.seq ?? 0, { state: 'failed' });
    expect(await sync.discardFailed(row.seq ?? 0)).toBe(true);
    expect(await db.outbox.get(row.seq ?? 0)).toBeUndefined();
  });

  it('retryFailed refreshes ui-state rows before requeue and surfaces fetch failure', async () => {
    await db.uiState.put({
      ui: 'nuxtui',
      namespace: 'ui.prefs',
      key: 'theme',
      scope: 'ui',
      value: { mode: 'dark' },
      revision: 3,
      schemaVersion: 1,
      updatedAt: 1_700_000_000_000,
      pending: false,
      localUpdatedAt: 1,
    });
    const row = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { mode: 'dark' }, revision: 3, schema_version: 1 },
    });
    await db.outbox.update(row.seq ?? 0, {
      state: 'failed',
      attempts: 2,
      conflictAttempts: 3,
      error: {
        name: 'ApiError',
        status: 403,
        code: 'step_up_required',
        message: 'verify',
        retryable: false,
        network: false,
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(makeUiStateRow({ value: { mode: 'light' }, revision: 6 })));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sync.retryFailed(row.seq ?? 0)).toBe(true);
    const fresh = await db.outbox.get(row.seq ?? 0);
    expect(fresh).toMatchObject({
      state: 'pending',
      attempts: 0,
      conflictAttempts: 0,
      body: { patch: { mode: 'dark' }, revision: 6, schema_version: 1 },
    });
    const mirror = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(mirror).toMatchObject({ value: { mode: 'dark' }, revision: 6, pending: true });

    await db.outbox.update(row.seq ?? 0, { state: 'failed', conflictAttempts: 3 });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')));
    await expect(sync.retryFailed(row.seq ?? 0)).rejects.toThrow();
    const kept = await db.outbox.get(row.seq ?? 0);
    expect(kept?.state).toBe('failed');
    expect(kept?.conflictAttempts).toBe(3);
  });

  it('stores drafts locally per chat and observes them', async () => {
    expect(await sync.getDraft('c1')).toBe('');
    await sync.setDraft('c1', 'hello');
    await sync.setDraft('c2', 'other');
    expect(await sync.getDraft('c1')).toBe('hello');
    const draft = await firstValueFrom(sync.observeDraft('c1'));
    expect(draft?.text).toBe('hello');
    await sync.clearDraft('c1');
    expect(await sync.getDraft('c1')).toBe('');
    expect(await sync.getDraft('c2')).toBe('other');
  });
});

describe('facade entity media byte URL', () => {
  it('exposes assetBytesUrl on sync.media for both entity kinds', () => {
    expect(sync.media.assetBytesUrl('characters', 'ch1', 'a1')).toBe(
      '/characters/ch1/media/a1/bytes',
    );
    expect(sync.media.assetBytesUrl('universes', 'u1', 'a1')).toBe(
      '/universes/u1/media/a1/bytes',
    );
  });
});

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  posted: unknown[] = [];
  start(): void {}
  close(): void {}
  postMessage(message: unknown): void {
    this.posted.push(structuredClone(message));
  }
}

class FakeSharedWorker {
  static instances: FakeSharedWorker[] = [];
  port = new FakePort();
  onerror: ((event: ErrorEvent) => void) | null = null;
  constructor(
    public url: URL,
    public options: WorkerOptions,
  ) {
    FakeSharedWorker.instances.push(this);
  }
}

describe('facade RPC dispatch', () => {
  it('dispatches sync.chats.search to the worker as chats.search with chatId and query', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = connectWorkerClient();
    try {
      const promise = sync.chats.search('c1', { q: 'ember', limit: 5 });
      const port = FakeSharedWorker.instances[0]?.port;
      expect(port).toBeDefined();
      const posted = port?.posted[0] as {
        kind: string;
        id: string;
        method: string;
        params: Record<string, unknown>;
      };
      expect(posted.kind).toBe('rpc');
      expect(posted.method).toBe('chats.search');
      expect(posted.params).toEqual({ chatId: 'c1', query: { q: 'ember', limit: 5 } });

      port?.onmessage?.({
        data: { kind: 'rpc-result', id: posted.id, ok: true, data: { hits: [] } },
      } as MessageEvent);
      await expect(promise).resolves.toEqual({ hits: [] });
    } finally {
      client.disconnect();
      vi.unstubAllGlobals();
      FakeSharedWorker.instances = [];
    }
  });

  it('exposes chat-deleted worker pushes through the sync facade observable', async () => {
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    const client = connectWorkerClient();
    const deleted: string[] = [];
    const subscription = sync.chatDeleted$.subscribe((chatId) => deleted.push(chatId));
    try {
      const port = FakeSharedWorker.instances[0]?.port;
      expect(port).toBeDefined();
      port?.onmessage?.({
        data: { kind: 'chat-deleted', chatId: 'c-del' },
      } as MessageEvent);
      expect(deleted).toEqual(['c-del']);
    } finally {
      subscription.unsubscribe();
      client.disconnect();
      vi.unstubAllGlobals();
      FakeSharedWorker.instances = [];
    }
  });
});
