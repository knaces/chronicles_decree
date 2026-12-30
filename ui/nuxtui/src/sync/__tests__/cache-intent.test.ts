import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import type { SyncStatus } from '../worker-rpc';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(async () => undefined),
}));

vi.mock('../worker-client', async () => {
  const { BOOTING_SYNC_STATUS } = await import('../worker-rpc');
  return {
    connectWorkerClient: () => ({
      rpc: mocks.rpc,
      latestStatus: BOOTING_SYNC_STATUS,
      onStatus: () => undefined,
      onChatDeleted: () => () => undefined,
      nudgeOutbox: () => undefined,
    }),
    getWorkerClient: () => ({
      rpc: mocks.rpc,
      latestStatus: BOOTING_SYNC_STATUS,
      onStatus: () => undefined,
      onChatDeleted: () => () => undefined,
      nudgeOutbox: () => undefined,
    }),
    isSharedWorkerSupported: () => true,
  };
});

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

const body = { window_id: 'window-1', visible: true, interaction: 'typing' };

beforeEach(async () => {
  await clearAllTables();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chats.cacheIntent rpc method (direct, never outbox)', () => {
  it('POSTs the strict payload to /chats/{id}/cache/intent and resolves 204', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const result = await call('chats.cacheIntent', { chatId: 'c1', body }, makeCtx());
    expect(result).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain('/chats/c1/cache/intent');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(body);
    // Ephemeral presence must never enter the outbox (no replay, no retry).
    expect(await db.outbox.count()).toBe(0);
  });

  it('sends clear payloads with interaction none', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    await call(
      'chats.cacheIntent',
      { chatId: 'c1', body: { window_id: 'window-1', visible: false, interaction: 'none' } },
      makeCtx(),
    );
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      window_id: 'window-1',
      visible: false,
      interaction: 'none',
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects invalid bodies before any request', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    await expect(
      call(
        'chats.cacheIntent',
        { chatId: 'c1', body: { window_id: 'window-1', visible: true } },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ name: 'ContractError' });
    await expect(
      call(
        'chats.cacheIntent',
        { chatId: 'c1', body: { ...body, extra: true } },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ name: 'ContractError' });
    await expect(call('chats.cacheIntent', { body }, makeCtx())).rejects.toMatchObject({
      name: 'ContractError',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.outbox.count()).toBe(0);
  });

  it('propagates transport failure to the caller (store drops it)', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('network down');
    });
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    await expect(
      call('chats.cacheIntent', { chatId: 'c1', body }, makeCtx()),
    ).rejects.toThrow('network down');
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('facade chats.cacheIntent', () => {
  it('dispatches the chats.cacheIntent RPC with chatId and body', async () => {
    const { sync } = await import('../facade');
    await sync.chats.cacheIntent('c1', body);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('chats.cacheIntent', { chatId: 'c1', body });
  });
});
