import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ChatSearchHit } from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  searchGlobal: vi.fn(),
  stepUp: vi.fn(),
  listChats: vi.fn(),
  deleteChat: vi.fn(),
  chatDeleted: null as any,
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of, Subject } = await import('rxjs');
  const chatDeleted = new Subject<string>();
  mocks.chatDeleted = chatDeleted;
  const status = {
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
    updatedAt: 1,
  };
  const mergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = mergePatch(base[key], value as Record<string, unknown>);
      } else {
        base[key] = value;
      }
    }
    return base;
  };
  return {
    BOOTING_SYNC_STATUS,
    applyMergePatch: mergePatch,
    sync: {
      isSupported: () => true,
      status$: of(status),
      chatDeleted$: chatDeleted,
      auth: { stepUp: mocks.stepUp },
      chats: {
        list: mocks.listChats,
        create: vi.fn(),
        update: vi.fn(),
        delete: mocks.deleteChat,
      },
      observeChats: () => of([]),
      observeRecords: () => of([]),
      observeUiState: () => of([]),
      observeOutbox: () => of([]),
      observeUiStateHydrated: () => of(false),
      retryFailed: vi.fn(),
      discardFailed: vi.fn(),
      readUiState: vi.fn(),
      searchGlobal: mocks.searchGlobal,
    },
  };
});

import { useChatsStore } from '../chats';
import { sync } from '@/sync';
import { useCollectionsStore } from '../collections';

function hit(chatId: string, rowId: string, text: string, turnOrdinal = 3): ChatSearchHit {
  return {
    chat_id: chatId,
    row: {
      author: 'Mara',
      created_at: 1,
      id: rowId,
      member_id: '',
      meta: {},
      origin: '',
      parent: '',
      position: 1,
      revision: 1,
      role: 'assistant',
      text,
      turn_ordinal: turnOrdinal,
      updated_at: 1,
      variant_index: 0,
      variants: [],
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.searchGlobal.mockReset();
  mocks.stepUp.mockReset();
  mocks.stepUp.mockResolvedValue({ step_up: true });
  mocks.listChats.mockReset();
  mocks.deleteChat.mockReset();
});

describe('chats store profile-wide search', () => {
  it('returns no hits for blank queries without calling the facade', async () => {
    const store = useChatsStore();
    await expect(store.searchGlobalChats('   ')).resolves.toEqual([]);
    expect(mocks.searchGlobal).not.toHaveBeenCalled();
  });

  it('delegates to the sync facade with searchQueryParams and returns hits', async () => {
    const store = useChatsStore();
    const expected = [hit('c2', 'r7', 'fog over harbor', 7)];
    mocks.searchGlobal.mockResolvedValueOnce({ hits: expected });

    await expect(store.searchGlobalChats(' Ember ', 5)).resolves.toEqual(expected);
    expect(mocks.searchGlobal).toHaveBeenCalledWith({ q: 'Ember', limit: 5 });
    expect(store.error).toBeNull();

    mocks.searchGlobal.mockResolvedValueOnce({ hits: [] });
    await expect(store.searchGlobalChats('Ember')).resolves.toEqual([]);
    expect(mocks.searchGlobal).toHaveBeenLastCalledWith({ q: 'Ember' });
  });

  it('captures facade failures as store error and returns null', async () => {
    const store = useChatsStore();
    mocks.searchGlobal.mockRejectedValueOnce({
      status: 500,
      code: 'server_error',
      message: 'boom',
    });

    await expect(store.searchGlobalChats('Ember')).resolves.toBeNull();
    expect(store.error).toMatchObject({
      status: 500,
      code: 'server_error',
      message: 'boom',
    });
  });

  it('shares one in-flight call for identical queries and clears it after settling', async () => {
    const store = useChatsStore();
    const pending = deferred<{ hits: ChatSearchHit[] }>();
    const expected = [hit('c1', 'r1', 'ember tavern', 2)];
    mocks.searchGlobal.mockImplementationOnce(() => pending.promise);

    const first = store.searchGlobalChats(' Ember ', 5);
    const second = store.searchGlobalChats('Ember', 5);
    expect(mocks.searchGlobal).toHaveBeenCalledTimes(1);
    expect(mocks.searchGlobal).toHaveBeenCalledWith({ q: 'Ember', limit: 5 });

    pending.resolve({ hits: expected });
    await expect(first).resolves.toEqual(expected);
    await expect(second).resolves.toEqual(expected);

    mocks.searchGlobal.mockResolvedValueOnce({ hits: [] });
    await expect(store.searchGlobalChats('Ember', 5)).resolves.toEqual([]);
    expect(mocks.searchGlobal).toHaveBeenCalledTimes(2);
  });

  it('keeps a superseded failure from overwriting the current error state', async () => {
    const store = useChatsStore();
    const first = deferred<{ hits: ChatSearchHit[] }>();
    const second = deferred<{ hits: ChatSearchHit[] }>();
    const expected = [hit('c2', 'r2', 'fresh', 4)];
    mocks.searchGlobal
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const older = store.searchGlobalChats('old');
    const newer = store.searchGlobalChats('new');
    expect(mocks.searchGlobal).toHaveBeenCalledTimes(2);

    second.resolve({ hits: expected });
    await expect(newer).resolves.toEqual(expected);

    first.reject({ status: 500, code: 'server_error', message: 'stale' });
    await expect(older).resolves.toBeNull();
    expect(store.error).toBeNull();
  });
});

describe('chats store delete conflict and deletion signal', () => {
  it('refreshes the list on delete conflict while keeping the conflict error for retry', async () => {
    const store = useChatsStore();
    const current = { id: 'c1', name: 'Renamed', created_at: 1, updated_at: 2, revision: 9 };
    mocks.deleteChat.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'chat revision conflict',
      current,
    });
    mocks.listChats.mockResolvedValueOnce({ chats: [current] });

    await expect(store.remove('c1', 1)).resolves.toBe(false);
    await vi.waitFor(() => expect(mocks.listChats).toHaveBeenCalledTimes(1));
    expect(mocks.deleteChat).toHaveBeenCalledWith('c1', { expected_revision: 1 });
    expect(store.error).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'chat revision conflict',
    });
    expect(store.loading).toBe(false);
  });

  it('keeps non-conflict delete errors without refreshing the list', async () => {
    const store = useChatsStore();
    mocks.deleteChat.mockRejectedValueOnce({
      status: 403,
      code: 'forbidden',
      message: 'not allowed',
    });
    await expect(store.remove('c1', 1)).resolves.toBe(false);
    await Promise.resolve();
    expect(mocks.listChats).not.toHaveBeenCalled();
    expect(store.error).toMatchObject({ status: 403, code: 'forbidden', message: 'not allowed' });
  });

  it('reloads the characters after a creation that copied some into the library', async () => {
    const collections = useCollectionsStore();
    const refresh = vi.spyOn(collections, 'refresh').mockResolvedValue(undefined);
    vi.mocked(sync.chats.create).mockResolvedValue({ id: 'c1' } as never);
    const store = useChatsStore();
    const body = { name: 'A', universe_id: 'u1', connection_id: 'k1', promptbook_refs: [], scenario: '' };
    await store.create({ ...body, universe_characters: [] } as never);
    expect(refresh).not.toHaveBeenCalled();
    await store.create({ ...body, universe_characters: ['mara'] } as never);
    expect(refresh).toHaveBeenCalledWith('characters');
  });

  it('records worker chat-deleted signals with a monotonic sequence per chat', () => {
    const store = useChatsStore();
    expect(store.lastDeletion).toBeNull();
    mocks.chatDeleted.next('c1');
    expect(store.lastDeletion).toEqual({ chatId: 'c1', seq: 1 });
    mocks.chatDeleted.next('c1');
    expect(store.lastDeletion).toEqual({ chatId: 'c1', seq: 2 });
    mocks.chatDeleted.next('c2');
    expect(store.lastDeletion).toEqual({ chatId: 'c2', seq: 3 });
  });
});
