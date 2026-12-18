import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { claimOutboxRows } from '../outbox';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse, makeJob } from './fixtures';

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
};

function makeCtx(): { ctx: WorkerContext; kickDrain: ReturnType<typeof vi.fn>; attachJob: ReturnType<typeof vi.fn> } {
  const kickDrain = vi.fn();
  const attachJob = vi.fn(async () => undefined);
  const ctx: WorkerContext = {
    ready: async () => status,
    getStatus: () => status,
    refreshAuth: async () => undefined,
    kickDrain,
    openChat: async () => {
      throw new Error('openChat not stubbed');
    },
    attachJob,
  };
  return { ctx, kickDrain, attachJob };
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

  it('jobs.attach mirrors the job and attaches running jobs only', async () => {
    const { ctx, attachJob } = makeCtx();
    const call = createRpcMethods();
    const running = makeJob({ id: 'j1', action_id: 'a1', state: 'running', chat_id: 'c1' });
    const done = makeJob({ id: 'j2', action_id: 'a2', state: 'done', chat_id: 'c1' });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(running))
        .mockResolvedValueOnce(jsonResponse(done)),
    );
    const res = await call('jobs.attach', { jobId: 'j1' }, ctx);
    expect((res as { id: string }).id).toBe('j1');
    expect(attachJob).toHaveBeenCalledWith('j1', 'c1');
    const mirrored = await db.jobs.get('j1');
    expect(mirrored?.chatId).toBe('c1');
    expect(mirrored?.owner).toEqual({ kind: 'chat', id: 'c1' });

    await call('jobs.attach', { jobId: 'j2' }, ctx);
    expect(attachJob).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
