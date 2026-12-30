import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse, makeImage } from './fixtures';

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

interface FetchCall {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(responses: Response[]): FetchCall[] {
  const calls: FetchCall[] = [];
  const queue = [...responses];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      calls.push({
        url: String(input),
        method: String(init?.method ?? 'GET'),
        body: bodyText ? (JSON.parse(bodyText) as unknown) : undefined,
      });
      const response = queue.shift();
      if (!response) throw new Error(`unexpected fetch ${String(input)}`);
      return response;
    }),
  );
  return calls;
}

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('image row rpc mirroring', () => {
  it('mirrors update/move/anchor responses into the chat image table', async () => {
    const call = createRpcMethods();
    const ctx = makeCtx();
    const updated = makeImage({ id: 'img1', revision: 2, prompt: 'new prompt' });
    const moved = makeImage({ id: 'img1', revision: 3, position: 500 });
    const anchored = makeImage({ id: 'img1', revision: 4, anchor_turn_id: 'r5' });
    const calls = stubFetch([
      jsonResponse(updated),
      jsonResponse(moved),
      jsonResponse(anchored),
    ]);

    const updateRes = await call(
      'images.update',
      {
        chatId: 'c1',
        imageId: 'img1',
        body: { expected_revision: 1, prompt: 'new prompt', negative: '', focus: '', tags: [] },
      },
      ctx,
    );
    expect(updateRes).toEqual(updated);
    expect(await db.images.get(['c1', 'img1'])).toMatchObject({
      id: 'img1',
      chatId: 'c1',
      prompt: 'new prompt',
      revision: 2,
    });

    const moveRes = await call(
      'images.move',
      {
        chatId: 'c1',
        imageId: 'img1',
        body: { expected_revision: 2, before: { kind: 'row', id: 'r1' } },
      },
      ctx,
    );
    expect(moveRes).toEqual(moved);
    expect(await db.images.get(['c1', 'img1'])).toMatchObject({
      chatId: 'c1',
      position: 500,
      revision: 3,
    });

    const anchorRes = await call(
      'images.anchor',
      {
        chatId: 'c1',
        imageId: 'img1',
        body: { expected_revision: 3, anchor_turn_id: 'r5' },
      },
      ctx,
    );
    expect(anchorRes).toEqual(anchored);
    expect(await db.images.get(['c1', 'img1'])).toMatchObject({
      chatId: 'c1',
      anchor_turn_id: 'r5',
      anchorTurnId: 'r5',
      revision: 4,
    });

    expect(calls).toEqual([
      {
        url: '/chats/c1/images/img1',
        method: 'PUT',
        body: { expected_revision: 1, prompt: 'new prompt', negative: '', focus: '', tags: [] },
      },
      {
        url: '/chats/c1/images/img1/move',
        method: 'POST',
        body: { expected_revision: 2, before: { kind: 'row', id: 'r1' } },
      },
      {
        url: '/chats/c1/images/img1/anchor',
        method: 'PUT',
        body: { expected_revision: 3, anchor_turn_id: 'r5' },
      },
    ]);
  });

  it('deletes one Dexie image row on delete and bulk-deletes returned group ids', async () => {
    const call = createRpcMethods();
    const ctx = makeCtx();
    await db.images.bulkPut([
      { ...makeImage({ id: 'img1', revision: 2 }), chatId: 'c1' },
      { ...makeImage({ id: 'img2', revision: 1, variant_of: 'img1' }), chatId: 'c1' },
      { ...makeImage({ id: 'img3', revision: 1 }), chatId: 'c1' },
      { ...makeImage({ id: 'img1' }), chatId: 'c2' },
    ]);
    const calls = stubFetch([
      jsonResponse({}),
      jsonResponse({ deleted_ids: ['img1', 'img2'] }),
    ]);

    const deleteRes = await call(
      'images.delete',
      { chatId: 'c1', imageId: 'img3', body: { expected_revision: 1 } },
      ctx,
    );
    expect(deleteRes).toEqual({});
    expect(await db.images.get(['c1', 'img3'])).toBeUndefined();
    expect(await db.images.get(['c1', 'img1'])).toBeDefined();

    const groupRes = await call(
      'images.groupDelete',
      { chatId: 'c1', imageId: 'img1', body: { expected_revision: 2 } },
      ctx,
    );
    expect(groupRes).toEqual({ deleted_ids: ['img1', 'img2'] });
    expect(await db.images.get(['c1', 'img1'])).toBeUndefined();
    expect(await db.images.get(['c1', 'img2'])).toBeUndefined();
    expect(await db.images.get(['c2', 'img1'])).toBeDefined();

    expect(calls).toEqual([
      {
        url: '/chats/c1/images/img3',
        method: 'DELETE',
        body: { expected_revision: 1 },
      },
      {
        url: '/chats/c1/images/img1/group-delete',
        method: 'POST',
        body: { expected_revision: 2 },
      },
    ]);
  });
});
