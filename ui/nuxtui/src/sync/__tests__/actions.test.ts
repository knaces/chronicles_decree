import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, chatLastSeqKey, db, META_UI_STATE_CURSOR } from '../db';
import { claimOutboxRows } from '../outbox';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse, makeChat, makeSettings } from './fixtures';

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

function makeCtx(): {
  ctx: WorkerContext;
  kickDrain: ReturnType<typeof vi.fn>;
  attachJob: ReturnType<typeof vi.fn>;
  onChatDeleted: ReturnType<typeof vi.fn>;
  notifyChatDeleted: ReturnType<typeof vi.fn>;
  reportCleanupError: ReturnType<typeof vi.fn>;
  refreshAuth: ReturnType<typeof vi.fn>;
} {
  const kickDrain = vi.fn();
  const attachJob = vi.fn(async () => undefined);
  const onChatDeleted = vi.fn(async () => undefined);
  const notifyChatDeleted = vi.fn();
  const reportCleanupError = vi.fn(async () => undefined);
  const refreshAuth = vi.fn(async (_opts?: { forceResync?: boolean }) => undefined);
  const ctx: WorkerContext = {
    ready: async () => status,
    getStatus: () => status,
    refreshAuth,
    kickDrain,
    openChat: async () => {
      throw new Error('openChat not stubbed');
    },
    attachJob,
    onChatDeleted,
    notifyChatDeleted,
    reportCleanupError,
  };
  return { ctx, kickDrain, attachJob, onChatDeleted, notifyChatDeleted, reportCleanupError, refreshAuth };
}

beforeEach(async () => {
  await clearAllTables();
});

describe('action submission via rpc methods', () => {
  it('enqueues strict {type, payload} action intents with the Idempotency-Key and path', async () => {
    const { ctx, kickDrain } = makeCtx();
    const call = createRpcMethods();
    const result = await call(
      'action.submit',
      {
        routeId: 'chats.actions.submit',
        params: { id: 'c1' },
        envelope: { type: 'send', payload: { text: 'hi' } },
        idempotencyKey: 'chat:c1:send:1',
        group: 'chat:c1:turn',
        chatId: 'c1',
      },
      ctx,
    );
    expect(result).toMatchObject({
      messageKey: 'chat:c1:send:1',
      group: 'chat:c1:turn',
      idempotencyKey: 'chat:c1:send:1',
    });
    expect(kickDrain).toHaveBeenCalledTimes(1);
    const rows = await db.outbox.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      messageKey: 'chat:c1:send:1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/chats/c1/actions',
      actionType: 'send',
      payload: { text: 'hi' },
      chatId: 'c1',
    });
  });

  it('rejects non-object payloads and non-action routes', async () => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    await expect(
      call(
        'action.submit',
        {
          routeId: 'chats.actions.submit',
          params: { id: 'c1' },
          envelope: { type: 'send', payload: [] },
          idempotencyKey: 'k',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'params' });
    await expect(
      call(
        'action.submit',
        {
          routeId: 'bogus.actions.submit',
          params: { id: 'u1' },
          envelope: { type: 'send', payload: {} },
          idempotencyKey: 'k',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'params' });
    expect(await db.outbox.count()).toBe(0);
  });

  it('submits universe image actions on /universes/{id}/actions with the universe group', async () => {
    const { ctx, kickDrain } = makeCtx();
    const call = createRpcMethods();
    const result = await call(
      'action.submit',
      {
        routeId: 'universes.actions.submit',
        params: { id: 'u1' },
        envelope: { type: 'image.generate', payload: { prompt: 'realm art' } },
        idempotencyKey: 'universe:u1:image.generate:1',
      },
      ctx,
    );
    expect(result).toMatchObject({
      messageKey: 'universe:u1:image.generate:1',
      group: 'universe:u1:actions',
      idempotencyKey: 'universe:u1:image.generate:1',
    });
    expect(kickDrain).toHaveBeenCalledTimes(1);
    const rows = await db.outbox.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      group: 'universe:u1:actions',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/universes/u1/actions',
      actionType: 'image.generate',
      payload: { prompt: 'realm art' },
    });
  });

  it('submits cancel as an immediate separate-group action on the chat actions route', async () => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    await call(
      'action.cancel',
      { chatId: 'c1', idempotencyKey: 'chat:c1:cancel:1' },
      ctx,
    );
    const rows = await db.outbox.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      path: '/chats/c1/actions',
      group: 'chat:c1:cancel',
      actionType: 'cancel',
      payload: {},
      messageKey: 'chat:c1:cancel:1',
    });
  });

  it('Stop & Send enqueues cancel preemptively in the cancel group and send behind the turn group', async () => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    const pair = (await call(
      'action.stopAndSend',
      {
        chatId: 'c1',
        send: { type: 'send', payload: { text: 'next' } },
        sendIdempotencyKey: 'chat:c1:send:9',
        cancelIdempotencyKey: 'chat:c1:cancel:9',
        group: 'chat:c1:turn',
      },
      ctx,
    )) as {
      cancel: { outboxSeq: number; group: string };
      send: { outboxSeq: number; group: string };
    };
    expect(pair.cancel.outboxSeq).toBeLessThan(pair.send.outboxSeq);
    expect(pair.cancel.group).toBe('chat:c1:cancel');
    expect(pair.send.group).toBe('chat:c1:turn');
    const rows = await db.outbox.orderBy('seq').toArray();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.actionType).toBe('cancel');
    expect(rows[1]?.actionType).toBe('send');
    expect(rows[0]?.group).toBe('chat:c1:cancel');
    expect(rows[1]?.group).toBe('chat:c1:turn');
    expect(rows[1]?.payload).toEqual({ text: 'next' });
    expect(rows[0]?.messageKey).toBe('chat:c1:cancel:9');
    expect(rows[1]?.messageKey).toBe('chat:c1:send:9');
  });

  it('claims cancel immediately while an active turn stream holds the turn group lock', async () => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    await call(
      'action.submit',
      {
        routeId: 'chats.actions.submit',
        params: { id: 'c1' },
        envelope: { type: 'send', payload: { text: 'first' } },
        idempotencyKey: 'chat:c1:send:1',
        group: 'chat:c1:turn',
        chatId: 'c1',
      },
      ctx,
    );
    const firstClaim = await claimOutboxRows({ now: 1000 });
    expect(firstClaim).toHaveLength(1);
    expect(firstClaim[0]?.actionType).toBe('send');
    const activeTokens = new Set([firstClaim[0]?.leaseToken ?? '']);

    const pair = (await call(
      'action.stopAndSend',
      {
        chatId: 'c1',
        send: { type: 'send', payload: { text: 'second' } },
        sendIdempotencyKey: 'chat:c1:send:2',
        cancelIdempotencyKey: 'chat:c1:cancel:1',
      },
      ctx,
    )) as { cancel: { outboxSeq: number }; send: { outboxSeq: number } };

    const whileActive = await claimOutboxRows({ now: 1001, activeTokens });
    expect(whileActive.map((row) => row.actionType)).toEqual(['cancel']);
    expect(whileActive[0]?.group).toBe('chat:c1:cancel');
    const stillPendingSend = await db.outbox.get(pair.send.outboxSeq ?? 0);
    expect(stillPendingSend?.state).toBe('pending');

    await db.outbox.update(firstClaim[0]?.seq ?? 0, {
      state: 'done',
      leaseToken: undefined,
    });
    const afterTurn = await claimOutboxRows({ now: 1002 });
    expect(afterTurn.map((row) => row.actionType)).toEqual(['send']);
    expect(afterTurn[0]?.group).toBe('chat:c1:turn');
  });

  it.each([
    ['characters.actions.submit', 'character:e1'],
    ['universes.actions.submit', 'universe:e1'],
  ])('claims the cancel of a running %s image at once', async (routeId, owner) => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    const submit = (type: string) =>
      call(
        'action.submit',
        { routeId, params: { id: 'e1' }, envelope: { type, payload: {} }, idempotencyKey: type },
        ctx,
      );
    await submit('image.generate');
    const [running] = await claimOutboxRows({ now: 1000 });
    expect(running?.group).toBe(`${owner}:actions`);
    await submit('cancel');
    const claimed = await claimOutboxRows({
      now: 1001,
      activeTokens: new Set([running?.leaseToken ?? '']),
    });
    expect(claimed.map((row) => [row.actionType, row.group])).toEqual([
      ['cancel', `${owner}:cancel`],
    ]);
  });

  it('guided.card submits a guided owner action', async () => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    await call(
      'guided.card',
      {
        body: { kind: 'universe', brief: 'a city' },
        idempotencyKey: 'guided:card:1',
      },
      ctx,
    );
    const rows = await db.outbox.toArray();
    expect(rows[0]).toMatchObject({
      path: '/guided/actions',
      group: 'guided:actions',
      actionType: 'card',
      payload: { kind: 'universe', brief: 'a city' },
    });
  });

});

describe('rpc method routing', () => {
  it('routes chats.search to GET /chats/{id}/search with the query parameters', async () => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ hits: [] }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await call(
        'chats.search',
        { chatId: 'c1', query: { q: 'ember', limit: 5 } },
        ctx,
      );
      expect(res).toEqual({ hits: [] });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/chats/c1/search?q=ember&limit=5');
      expect(init.method).toBe('GET');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects unknown RPC methods, including the retired chat.search label', async () => {
    const { ctx } = makeCtx();
    const call = createRpcMethods();
    await expect(call('chats.nonexistent', {}, ctx)).rejects.toMatchObject({
      name: 'ContractError',
      kind: 'route',
      message: 'Unknown RPC method "chats.nonexistent"',
    });
    await expect(call('chat.search', { chatId: 'c1' }, ctx)).rejects.toMatchObject({
      name: 'ContractError',
      kind: 'route',
      message: 'Unknown RPC method "chat.search"',
    });
  });

  it('chats.delete stops chat worker tasks before clearing local chat rows and returns the server result', async () => {
    const { ctx, onChatDeleted, notifyChatDeleted, reportCleanupError } = makeCtx();
    const call = createRpcMethods();
    const observed: boolean[] = [];
    onChatDeleted.mockImplementation(async (chatId: unknown) => {
      expect(chatId).toBe('c1');
      observed.push(
        (await db.chats.get('c1')) !== undefined,
        (await db.meta.get(chatLastSeqKey('c1'))) !== undefined,
      );
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await db.chats.put({
        ...makeChat({ id: 'c1' }),
        settings: makeSettings(),
        has_more_rows: false,
        has_more_images: false,
        synced_at: 1,
      });
      await db.meta.put({ key: chatLastSeqKey('c1'), value: 4, updatedAt: 1 });
      await db.uiState.put({
        ui: 'nuxtui',
        namespace: 'ui.surfaces',
        key: 'panel',
        scope: 'chat:c1',
        value: {},
        revision: 1,
        schemaVersion: 1,
        updatedAt: 1,
        pending: true,
        localUpdatedAt: 1,
      });
      await db.outbox.add({
        messageKey: 'chat:c1:send:1',
        group: 'chat:c1:turn',
        intentKind: 'action-stream',
        method: 'POST',
        path: '/chats/c1/actions',
        actionType: 'send',
        payload: {},
        chatId: 'c1',
        state: 'pending',
        attempts: 0,
        createdAt: 1,
        updatedAt: 1,
      });

      const res = await call(
        'chats.delete',
        { id: 'c1', body: { expected_revision: 1 } },
        ctx,
      );
      expect(res).toEqual({});
      expect(observed).toEqual([true, true]);
      expect(onChatDeleted).toHaveBeenCalledWith('c1');
      expect(notifyChatDeleted).toHaveBeenCalledWith('c1');
      expect(reportCleanupError).not.toHaveBeenCalled();
      expect(await db.chats.get('c1')).toBeUndefined();
      expect(await db.meta.get(chatLastSeqKey('c1'))).toBeUndefined();
      expect(
        await db.uiState.get(['nuxtui', 'ui.surfaces', 'panel', 'chat:c1']),
      ).toBeUndefined();
      expect(await db.outbox.count()).toBe(0);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/chats/c1');
      expect(init.method).toBe('DELETE');
      expect(JSON.parse(String(init.body))).toEqual({ expected_revision: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('chats.delete skips worker stop and local cleanup when the server rejects deletion', async () => {
    const { ctx, onChatDeleted, notifyChatDeleted, reportCleanupError } = makeCtx();
    const call = createRpcMethods();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'conflict', code: 'conflict' }, 409)),
    );
    try {
      await db.meta.put({ key: chatLastSeqKey('c1'), value: 4, updatedAt: 1 });
      await expect(
        call('chats.delete', { id: 'c1', body: { expected_revision: 1 } }, ctx),
      ).rejects.toMatchObject({ name: 'ApiError', status: 409 });
      expect(onChatDeleted).not.toHaveBeenCalled();
      expect(notifyChatDeleted).not.toHaveBeenCalled();
      expect(reportCleanupError).not.toHaveBeenCalled();
      expect(await db.meta.get(chatLastSeqKey('c1'))).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('chats.delete treats a 404 as success and still runs idempotent local cleanup', async () => {
    const { ctx, onChatDeleted, notifyChatDeleted, reportCleanupError } = makeCtx();
    const call = createRpcMethods();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'not found', code: 'not_found' }, 404)),
    );
    try {
      await db.chats.put({
        ...makeChat({ id: 'c1' }),
        settings: makeSettings(),
        has_more_rows: false,
        has_more_images: false,
        synced_at: 1,
      });
      await db.meta.put({ key: chatLastSeqKey('c1'), value: 4, updatedAt: 1 });
      const res = await call('chats.delete', { id: 'c1', body: { expected_revision: 1 } }, ctx);
      expect(res).toEqual({});
      expect(onChatDeleted).toHaveBeenCalledWith('c1');
      expect(notifyChatDeleted).toHaveBeenCalledWith('c1');
      expect(reportCleanupError).not.toHaveBeenCalled();
      expect(await db.chats.get('c1')).toBeUndefined();
      expect(await db.meta.get(chatLastSeqKey('c1'))).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('chats.delete completes remaining cleanup and never rejects when worker stop throws after server success', async () => {
    const { ctx, onChatDeleted, notifyChatDeleted, reportCleanupError } = makeCtx();
    const call = createRpcMethods();
    const stopFailure = new Error('stream stop failed');
    onChatDeleted.mockRejectedValueOnce(stopFailure);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({})));
    try {
      await db.chats.put({
        ...makeChat({ id: 'c1' }),
        settings: makeSettings(),
        has_more_rows: false,
        has_more_images: false,
        synced_at: 1,
      });
      await db.meta.put({ key: chatLastSeqKey('c1'), value: 4, updatedAt: 1 });
      const res = await call('chats.delete', { id: 'c1', body: { expected_revision: 1 } }, ctx);
      expect(res).toEqual({});
      expect(onChatDeleted).toHaveBeenCalledWith('c1');
      // Remaining cleanup still ran even though worker stop threw.
      expect(await db.chats.get('c1')).toBeUndefined();
      expect(await db.meta.get(chatLastSeqKey('c1'))).toBeUndefined();
      expect(reportCleanupError).toHaveBeenCalledWith(stopFailure);
      expect(notifyChatDeleted).toHaveBeenCalledWith('c1');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('chats.delete adopts the server conflict current chat before rejecting a stale revision', async () => {
    const { ctx, onChatDeleted, notifyChatDeleted } = makeCtx();
    const call = createRpcMethods();
    const current = makeChat({ id: 'c1', name: 'Renamed', revision: 7 });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        jsonResponse({ error: 'chat revision conflict', code: 'conflict', current }, 409),
      ),
    );
    try {
      await db.chats.put({
        ...makeChat({ id: 'c1', name: 'Old', revision: 1 }),
        settings: makeSettings({ values: { connection_id: 'keep-me' }, revision: 3 }),
        has_more_rows: false,
        has_more_images: false,
        synced_at: 1,
      });
      await expect(
        call('chats.delete', { id: 'c1', body: { expected_revision: 1 } }, ctx),
      ).rejects.toMatchObject({ name: 'ApiError', status: 409, code: 'conflict' });
      const updated = await db.chats.get('c1');
      expect(updated).toMatchObject({ name: 'Renamed', revision: 7 });
      expect(updated?.settings.values).toEqual({ connection_id: 'keep-me' });
      expect(onChatDeleted).not.toHaveBeenCalled();
      expect(notifyChatDeleted).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('chats.delete does not treat a live-action 409 without current as a chat conflict update', async () => {
    const { ctx, onChatDeleted } = makeCtx();
    const call = createRpcMethods();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        jsonResponse(
          {
            error: 'chat has a live action "a1" (job "j1")',
            code: 'conflict',
            action_id: 'a1',
            job_id: 'j1',
          },
          409,
        ),
      ),
    );
    try {
      await db.chats.put({
        ...makeChat({ id: 'c1', name: 'Still Here', revision: 1 }),
        settings: makeSettings(),
        has_more_rows: false,
        has_more_images: false,
        synced_at: 1,
      });
      await expect(
        call('chats.delete', { id: 'c1', body: { expected_revision: 1 } }, ctx),
      ).rejects.toMatchObject({
        name: 'ApiError',
        status: 409,
        message: 'chat has a live action "a1" (job "j1")',
      });
      expect((await db.chats.get('c1'))?.name).toBe('Still Here');
      expect(onChatDeleted).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('rpc auth mutations await the post-mutation auth refresh', () => {
  const account = {
    id: 'acc:2',
    username: 'bob',
    is_admin: false,
    active: true,
    has_password: false,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };

  const session = {
    bound_ip_prefix: '',
    bound_user_agent_hash: '',
    created_at: 1,
    current: true,
    device_id: 'd1',
    expires_at: 2,
    generation: 1,
    grace_until: 0,
    id: 's1',
    issued_at: 1,
    revision: 1,
    revoked_at: 2,
    signing_key_id: 'k1',
    step_up_at: 0,
    updated_at: 2,
  };

  function gatedRefresh(
    refreshAuth: ReturnType<typeof vi.fn>,
    observe?: (opts: { forceResync?: boolean } | undefined) => Promise<void> | void,
  ): { release: () => void } {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    refreshAuth.mockImplementationOnce(async (opts?: { forceResync?: boolean }) => {
      if (observe) await observe(opts);
      await gate;
    });
    return { release };
  }

  it('auth.status returns the authStatus observed only after the awaited refresh resolves', async () => {
    const { ctx, refreshAuth } = makeCtx();
    const call = createRpcMethods();
    const authStatus = {
      mode: 'multi',
      has_accounts: true,
      user_count: 2,
      login_required: true,
      auto_login: false,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
      account,
    };
    let current: SyncStatus = { ...status, authStatus: null };
    ctx.getStatus = () => current;
    const { release } = gatedRefresh(refreshAuth, () => {
      current = { ...current, authStatus };
    });
    let settled = false;
    const pending = call('auth.status', {}, ctx).then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(refreshAuth).toHaveBeenCalledTimes(1));
    expect(settled).toBe(false);
    release();
    await expect(pending).resolves.toEqual(authStatus);
  });

  it('auth.stepUp awaits refreshAuth only on verified step-up and propagates refresh failures', async () => {
    const { ctx, refreshAuth } = makeCtx();
    const call = createRpcMethods();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({ step_up: true })));
    try {
      const { release } = gatedRefresh(refreshAuth);
      let settled = false;
      const pending = call('auth.stepUp', { body: { password: '' } }, ctx).then((result) => {
        settled = true;
        return result;
      });
      await vi.waitFor(() => expect(refreshAuth).toHaveBeenCalledTimes(1));
      expect(settled).toBe(false);
      release();
      await expect(pending).resolves.toEqual({ step_up: true });

      refreshAuth.mockRejectedValueOnce(new Error('refresh failed'));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({ step_up: true })));
      await expect(call('auth.stepUp', { body: { password: '' } }, ctx)).rejects.toThrow(
        'refresh failed',
      );

      refreshAuth.mockClear();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({ step_up: false })));
      await expect(call('auth.stepUp', { body: { password: '' } }, ctx)).resolves.toEqual({
        step_up: false,
      });
      expect(refreshAuth).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('account.sessions.revoke awaits refreshAuth only when the current session was revoked', async () => {
    const { ctx, refreshAuth } = makeCtx();
    const call = createRpcMethods();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({ revoked: session })));
    try {
      const { release } = gatedRefresh(refreshAuth);
      let settled = false;
      const pending = call('account.sessions.revoke', { id: 's1', body: {} }, ctx).then(
        (result) => {
          settled = true;
          return result;
        },
      );
      await vi.waitFor(() => expect(refreshAuth).toHaveBeenCalledTimes(1));
      expect(settled).toBe(false);
      release();
      await expect(pending).resolves.toMatchObject({ revoked: { id: 's1' } });

      refreshAuth.mockClear();
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValueOnce(
          jsonResponse({ revoked: { ...session, id: 's2', current: false } }),
        ),
      );
      await call('account.sessions.revoke', { id: 's2', body: {} }, ctx);
      expect(refreshAuth).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('auth.logout posts logout, wipes the local mirror, and awaits refreshAuth', async () => {
    const { ctx, refreshAuth } = makeCtx();
    const call = createRpcMethods();
    await db.chats.put({
      ...makeChat({ id: 'c1' }),
      settings: makeSettings(),
      has_more_rows: false,
      has_more_images: false,
      synced_at: 1,
    });
    await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'draft', updatedAt: 1 });
    await db.outbox.add({
      messageKey: 'chat:c1:send:1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      state: 'pending',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({})));
    try {
      await expect(call('auth.logout', {}, ctx)).resolves.toEqual({});
      expect(refreshAuth).toHaveBeenCalledWith();
      expect(await db.chats.count()).toBe(0);
      expect(await db.drafts.count()).toBe(0);
      expect(await db.outbox.count()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('profile.reset wipes the local mirror before requesting an awaited forceResync refresh', async () => {
    const { ctx, refreshAuth } = makeCtx();
    const call = createRpcMethods();
    await db.chats.put({
      ...makeChat({ id: 'c1' }),
      settings: makeSettings(),
      has_more_rows: false,
      has_more_images: false,
      synced_at: 1,
    });
    await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'draft', updatedAt: 1 });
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
    });
    await db.meta.bulkPut([
      { key: META_UI_STATE_CURSOR, value: 7, updatedAt: 1 },
      { key: chatLastSeqKey('c1'), value: 3, updatedAt: 1 },
    ]);
    let observedBeforeGate: [number, boolean, boolean, boolean] | null = null;
    const { release } = gatedRefresh(refreshAuth, async (opts) => {
      observedBeforeGate = [
        await db.chats.count(),
        (await db.meta.get(META_UI_STATE_CURSOR)) === undefined,
        (await db.drafts.count()) + (await db.outbox.count()) + (await db.uiState.count()) === 0,
        opts?.forceResync === true,
      ];
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        jsonResponse({ catalog_hash: 'hash', revision: 1, values: {} }),
      ),
    );
    try {
      let settled = false;
      const pending = call(
        'profile.reset',
        { body: { keep_connections: false, keep_secrets: false } },
        ctx,
      ).then((result) => {
        settled = true;
        return result;
      });
      await vi.waitFor(() => expect(refreshAuth).toHaveBeenCalledTimes(1));
      expect(refreshAuth).toHaveBeenCalledWith({ forceResync: true });
      expect(observedBeforeGate).toEqual([0, true, true, true]);
      expect(settled).toBe(false);
      release();
      await expect(pending).resolves.toMatchObject({ catalog_hash: 'hash', revision: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('admin accounts mutations await refreshAuth and propagate its failure', async () => {
    const { ctx, refreshAuth } = makeCtx();
    const call = createRpcMethods();
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({ account })));
      await call('admin.accounts.create', { body: { username: 'bob', is_admin: false } }, ctx);
      expect(refreshAuth).toHaveBeenCalledTimes(1);

      refreshAuth.mockClear();
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValueOnce(jsonResponse({ account })),
      );
      await call(
        'admin.accounts.update',
        { id: 'acc:2', body: { expected_revision: 1, active: false } },
        ctx,
      );
      expect(refreshAuth).toHaveBeenCalledTimes(1);

      refreshAuth.mockClear();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({})));
      await call('admin.accounts.delete', { id: 'acc:2', body: { expected_revision: 1 } }, ctx);
      expect(refreshAuth).toHaveBeenCalledTimes(1);

      refreshAuth.mockClear();
      const { release } = gatedRefresh(refreshAuth);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({ account })));
      let settled = false;
      const pending = call(
        'admin.accounts.update',
        { id: 'acc:2', body: { expected_revision: 1, active: false } },
        ctx,
      ).then((result) => {
        settled = true;
        return result;
      });
      await vi.waitFor(() => expect(refreshAuth).toHaveBeenCalledTimes(1));
      expect(settled).toBe(false);
      release();
      await expect(pending).resolves.toMatchObject({ id: 'acc:2' });

      refreshAuth.mockRejectedValueOnce(new Error('refresh failed'));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({ account })));
      await expect(
        call(
          'admin.accounts.update',
          { id: 'acc:2', body: { expected_revision: 1, active: false } },
          ctx,
        ),
      ).rejects.toThrow('refresh failed');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
