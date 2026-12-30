import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_UI_STATE_CONFLICT_RETRIES,
  canClaim,
  claimOutboxRows,
  discardFailed,
  drainOutbox,
  enqueueIntent,
  enqueueStopIntent,
  markSendWritten,
  nextRetryDelay,
  retryFailed,
  withdrawQueueWithin,
} from '../outbox';
import type {
  ConflictResolution,
  DrainResult,
  OutboxExecutionContext,
  OutboxExecutor,
  OutboxLeaseLostEvent,
  OutboxRow,
} from '../outbox';
import { db, clearAllTables } from '../db';
import { ApiError } from '../transport';

beforeEach(async () => {
  await clearAllTables();
});

function successExecutor(
  handler?: (row: OutboxRow, ctx: OutboxExecutionContext) => Promise<{ result?: unknown }>,
  options: { now?: () => number; rng?: () => number } = {},
): OutboxExecutor {
  return {
    now: options.now,
    rng: options.rng,
    execute: handler ?? (async () => ({ result: { ok: true } })),
  };
}

describe('withdrawQueueWithin', () => {
  it.each<[string, Partial<OutboxRow>, string, string]>([
    ['fills an empty draft', {}, '', 'hello'],
    ['keeps a draft that still holds the message', {}, 'hello', 'hello'],
    ['keeps text typed after it', {}, 'hello\nmore', 'hello\nmore'],
    ['keeps both texts, also when one begins like the other', {}, 'hellos', 'hellos\n\nhello'],
    ['takes one that was on its way', { state: 'inflight', jobId: 'j1' }, '', 'hello'],
    ['takes one the server refused', { state: 'failed' }, '', 'hello'],
    ['skips one that was delivered', { state: 'done' }, 'typed', 'typed'],
    ['takes one whose job was refused', { state: 'failed', jobId: 'j1' }, '', 'hello'],
    ['skips one whose reply failed', { state: 'failed', jobId: 'j1', written: true }, 'typed', 'typed'],
  ])('%s', async (_, row, draft, expected) => {
    if (draft) await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: draft, updatedAt: 1 });
    await db.outbox.add({
      messageKey: 's1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      actionType: 'send',
      chatId: 'c1',
      payload: { text: 'hello' },
      state: 'pending',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
      ...row,
    });
    await db.transaction('rw', db.outbox, db.drafts, withdrawQueueWithin);
    expect((await db.drafts.get('chat:c1'))?.text).toBe(expected);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('accepted send and the saved draft', () => {
  const job = async (ctx: OutboxExecutionContext) => {
    await ctx.setJobId('j1');
    await markSendWritten('j1');
    return { result: { kind: 'done' } };
  };
  const refused = async () => {
    throw new ApiError({ status: 400, code: 'bad', message: 'no', retryable: false, network: false });
  };
  it.each<[string, (ctx: OutboxExecutionContext) => Promise<{ result?: unknown }>, string, string | undefined]>([
    ['removes the sent text', job, 'hello', undefined],
    ['keeps it when only a job is known', async (ctx) => {
      await ctx.setJobId('j1');
      return { result: { kind: 'error' } };
    }, 'hello', 'hello'],
    ['keeps text typed after it', job, 'hello\nmore', 'more'],
    ['keeps an appended letter', job, 'hellos', 's'],
    ['keeps punctuation', job, 'hello!', '!'],
    ['keeps unspaced text', job, 'hello世界', '世界'],
    ['keeps a refused message', refused, 'hello', 'hello'],
    ['keeps a message stopped before it was written', async () => ({ result: { kind: 'cancelled' } }), 'hello', 'hello'],
  ])('%s', async (_, execute, draft, expected) => {
    await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: draft, updatedAt: 1 });
    await enqueueIntent({
      messageKey: 's1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      actionType: 'send',
      chatId: 'c1',
      payload: { text: 'hello' },
      fromDraft: true,
    });
    await drainOutbox(successExecutor((_row, ctx) => execute(ctx)));
    expect((await db.drafts.get('chat:c1'))?.text).toBe(expected);
  });

  it('leaves a draft alone that a pressed choice did not come from', async () => {
    await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'hello there', updatedAt: 1 });
    await enqueueIntent({
      messageKey: 's1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      actionType: 'send',
      chatId: 'c1',
      payload: { text: 'hello' },
    });
    await drainOutbox(successExecutor((_row, ctx) => job(ctx)));
    expect((await db.drafts.get('chat:c1'))?.text).toBe('hello there');
  });

  it('leaves the same text alone when it is typed again during the reply', async () => {
    await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'hello', updatedAt: 1 });
    await enqueueIntent({
      messageKey: 's1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      actionType: 'send',
      chatId: 'c1',
      payload: { text: 'hello' },
      fromDraft: true,
    });
    await drainOutbox(
      successExecutor(async (_row, ctx) => {
        await ctx.setJobId('j1');
        await markSendWritten('j1');
        expect(await db.drafts.get('chat:c1')).toBeUndefined();
        await db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'hello', updatedAt: 2 });
        await markSendWritten('j1');
        return { result: { kind: 'done' } };
      }),
    );
    // A failed check above would only fail the row.
    expect((await db.outbox.toArray())[0]?.state).toBe('done');
    expect((await db.drafts.get('chat:c1'))?.text).toBe('hello');
  });
});

describe('nextRetryDelay / canClaim', () => {
  it('applies exponential backoff with jitter bounds and a cap', () => {
    expect(nextRetryDelay(1, () => 1)).toBe(500);
    expect(nextRetryDelay(1, () => 0)).toBe(250);
    expect(nextRetryDelay(2, () => 1)).toBe(1000);
    expect(nextRetryDelay(3, () => 0.5)).toBe(1500);
    expect(nextRetryDelay(20, () => 1)).toBe(30_000);
  });

  it('claims ready pending rows and inflight rows only once stale/inactive', () => {
    const base: OutboxRow = {
      messageKey: 'k',
      group: 'g',
      intentKind: 'request',
      state: 'pending',
      attempts: 0,
      createdAt: 0,
      updatedAt: 0,
    };
    expect(canClaim(base, 100)).toBe(true);
    expect(canClaim({ ...base, retryAt: 200 }, 100)).toBe(false);
    expect(canClaim({ ...base, retryAt: 100 }, 100)).toBe(true);
    const inflight: OutboxRow = {
      ...base,
      state: 'inflight',
      leaseToken: 't',
      leaseAt: 1000,
      updatedAt: 1000,
    };
    expect(canClaim(inflight, 1500, { leaseTtlMs: 1000 })).toBe(false);
    expect(canClaim(inflight, 2000, { leaseTtlMs: 1000 })).toBe(true);
    expect(canClaim(inflight, 5000, { leaseTtlMs: 1000, activeTokens: new Set(['t']) })).toBe(false);
  });
});

describe('enqueue dedupe + claims', () => {
  it('re-enqueue with the same messageKey updates the pending row instead of duplicating', async () => {
    const first = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1 }, revision: 0, schema_version: 1 },
    });
    const second = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1, b: 2 }, revision: 0, schema_version: 1 },
    });
    expect(second.seq).toBe(first.seq);
    expect(second.bodyVersion).toBe((first.bodyVersion ?? 1) + 1);
    const rows = await db.outbox.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.body).toEqual({ patch: { a: 1, b: 2 }, revision: 0, schema_version: 1 });
  });

  it('claims one inflight row per group in seq order; other groups run independently', async () => {
    const a1 = await enqueueIntent({ messageKey: 'a1', group: 'A', intentKind: 'request' });
    const a2 = await enqueueIntent({ messageKey: 'a2', group: 'A', intentKind: 'request' });
    const b1 = await enqueueIntent({ messageKey: 'b1', group: 'B', intentKind: 'request' });
    expect(a1.seq).toBeLessThan(a2.seq ?? 0);

    const now = 1000;
    const claimed1 = await claimOutboxRows({ now, leaseTtlMs: 10_000 });
    expect(claimed1.map((r) => r.messageKey).sort()).toEqual(['a1', 'b1']);

    const active = new Set(claimed1.map((r) => r.leaseToken ?? ''));
    const claimed2 = await claimOutboxRows({ now: now + 10, leaseTtlMs: 10_000, activeTokens: active });
    expect(claimed2).toHaveLength(0);

    // Finish a1; next claim must take a2 (same group) but still not b1.
    await db.outbox.update(a1.seq ?? 0, { state: 'done', leaseToken: undefined });
    const claimed3 = await claimOutboxRows({
      now: now + 20,
      leaseTtlMs: 10_000,
      activeTokens: new Set([claimed1.find((r) => r.messageKey === 'b1')?.leaseToken ?? '']),
    });
    expect(claimed3.map((r) => r.messageKey)).toEqual(['a2']);
    expect(a2.seq).toBeGreaterThan(a1.seq ?? 0);
    expect(b1.seq).toBeGreaterThan(0);
  });

  it('reclaims stale inflight rows from a dead worker', async () => {
    const row = await enqueueIntent({ messageKey: 'stale', group: 'A', intentKind: 'request' });
    await db.outbox.update(row.seq ?? 0, {
      state: 'inflight',
      leaseToken: 'old',
      leaseAt: 1000,
      updatedAt: 1000,
    });
    const claimed = await claimOutboxRows({ now: 2000, leaseTtlMs: 500 });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.messageKey).toBe('stale');
    expect(claimed[0]?.leaseToken).not.toBe('old');
  });
});

describe('drainOutbox state machine', () => {
  it('executes ready rows in order within each group and stores results', async () => {
    const order: string[] = [];
    await enqueueIntent({ messageKey: 'a1', group: 'A', intentKind: 'request' });
    await enqueueIntent({ messageKey: 'a2', group: 'A', intentKind: 'request' });
    await enqueueIntent({ messageKey: 'b1', group: 'B', intentKind: 'request' });
    const result = await drainOutbox(
      successExecutor(async (row) => {
        order.push(row.messageKey);
        return { result: { echo: row.messageKey } };
      }),
    );
    expect(result.done).toBe(3);
    expect(order.indexOf('a1')).toBeLessThan(order.indexOf('a2'));
    expect(order).toContain('b1');
    const rows = await db.outbox.orderBy('seq').toArray();
    expect(rows.every((r) => r.state === 'done')).toBe(true);
    expect(rows.find((r) => r.messageKey === 'a2')?.result).toEqual({ echo: 'a2' });
  });

  it('retries a send the server already failed under a new key', async () => {
    await enqueueIntent({ messageKey: 's1', group: 'A', intentKind: 'action-stream', actionType: 'send' });
    await drainOutbox(
      successExecutor(async (_row, ctx) => {
        await ctx.setJobId('j1');
        await ctx.setLastEventId(1);
        throw new ApiError({ status: 0, code: 'upstream', message: 'no such model', retryable: false });
      }),
    );
    const row = (await db.outbox.toArray())[0];
    expect(row).toMatchObject({ messageKey: 's1', state: 'failed' });
    expect(await retryFailed(row?.seq ?? 0)).toBe(true);
    const retried = await db.outbox.get(row?.seq ?? 0);
    expect(retried?.state).toBe('pending');
    expect(retried?.messageKey).not.toBe('s1');
    expect(retried?.lastEventId).toBeUndefined();
    expect(retried?.jobId).toBeUndefined();
  });

  it('marks permanent 4xx failures failed and pauses the group until retryFailed/discardFailed', async () => {
    await enqueueIntent({ messageKey: 'a1', group: 'A', intentKind: 'request' });
    await enqueueIntent({ messageKey: 'a2', group: 'A', intentKind: 'request' });
    let fail = true;
    const executor = successExecutor(async (row) => {
      if (row.messageKey === 'a1') {
        throw new ApiError({ status: 400, code: 'validation', message: 'bad' });
      }
      return { result: { ok: true } };
    });
    const first = await drainOutbox(executor);
    expect(first.failed).toBe(1);
    let rows = await db.outbox.orderBy('seq').toArray();
    const a1 = rows.find((r) => r.messageKey === 'a1');
    const a2 = rows.find((r) => r.messageKey === 'a2');
    expect(a1?.state).toBe('failed');
    expect(a1?.error?.code).toBe('validation');
    expect(a2?.state).toBe('pending');

    // Group paused: nothing claimed while a1 is failed.
    const paused = await drainOutbox(executor);
    expect(paused.claimed).toBe(0);

    expect(await retryFailed(a1?.seq ?? 0)).toBe(true);
    fail = false;
    void fail;
    const second = await drainOutbox(
      successExecutor(async () => ({ result: { ok: true } })),
    );
    expect(second.done).toBe(2);
    rows = await db.outbox.orderBy('seq').toArray();
    expect(rows.every((r) => r.state === 'done')).toBe(true);

    // discardFailed removes only failed rows.
    await enqueueIntent({ messageKey: 'bad', group: 'B', intentKind: 'request' });
    await drainOutbox(
      successExecutor(async () => {
        throw new ApiError({ status: 404, code: 'not_found', message: 'gone' });
      }),
    );
    const bad = await db.outbox.where('messageKey').equals('bad').first();
    expect(bad?.state).toBe('failed');
    expect(await discardFailed(bad?.seq ?? 0)).toBe(true);
    expect(await db.outbox.where('messageKey').equals('bad').first()).toBeUndefined();
  });

  it('pauses dispatch while unauthenticated and requeues 401 without failing or consuming attempts', async () => {
    await enqueueIntent({ messageKey: 'a1', group: 'A', intentKind: 'request' });
    await enqueueIntent({ messageKey: 'b1', group: 'B', intentKind: 'request' });
    const executor = successExecutor(
      async () => {
        throw new ApiError({ status: 401, code: 'unauthorized', message: 'expired' });
      },
      { now: () => 5000, rng: () => 1 },
    );
    const result = await drainOutbox(executor);
    expect(result.failed).toBe(0);
    expect(result.done).toBe(0);
    expect(result.requeued).toBe(2);
    const rows = await db.outbox.orderBy('seq').toArray();
    for (const row of rows) {
      expect(row.state).toBe('pending');
      expect(row.attempts).toBe(0);
      expect(row.error?.code).toBe('unauthorized');
      expect(row.retryAt).toBe(5500);
    }

    let calls = 0;
    const pausedExecutor = successExecutor(async () => {
      calls++;
      return { result: { ok: true } };
    });
    pausedExecutor.isPaused = () => true;
    await enqueueIntent({ messageKey: 'c1', group: 'C', intentKind: 'request' });
    const paused = await drainOutbox(pausedExecutor);
    expect(paused.claimed).toBe(0);
    expect(calls).toBe(0);
  });

  it('retries retryable errors with exponential backoff and pauses the group until retryAt', async () => {
    let now = 10_000;
    let attempts = 0;
    await enqueueIntent({ messageKey: 'a1', group: 'A', intentKind: 'request' });
    await enqueueIntent({ messageKey: 'a2', group: 'A', intentKind: 'request' });
    const executor = successExecutor(
      async (row) => {
        if (row.messageKey === 'a1' && attempts === 0) {
          attempts++;
          throw new ApiError({ status: 503, code: 'internal', message: 'down' });
        }
        return { result: { ok: row.messageKey } };
      },
      { now: () => now, rng: () => 1 },
    );
    const first = await drainOutbox(executor);
    expect(first.retried).toBe(1);
    let a1 = await db.outbox.where('messageKey').equals('a1').first();
    expect(a1?.state).toBe('pending');
    expect(a1?.attempts).toBe(1);
    expect(a1?.retryAt).toBe(now + 500);
    const a2 = await db.outbox.where('messageKey').equals('a2').first();
    expect(a2?.state).toBe('pending');

    // Before retryAt: group paused, nothing claimed.
    now += 100;
    expect((await drainOutbox(executor)).claimed).toBe(0);

    // At retryAt: a1 retried and then a2 drains.
    now += 500;
    const second = await drainOutbox(executor);
    expect(second.done).toBe(2);
    a1 = await db.outbox.where('messageKey').equals('a1').first();
    expect(a1?.state).toBe('done');
  });

  it('returns streaming action rows to pending with jobId preserved on transport loss', async () => {
    await enqueueIntent({
      messageKey: 'chat:c1:send:x',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/chats/c1/actions',
      actionType: 'send',
      payload: { text: 'hi' },
      chatId: 'c1',
    });
    let calls = 0;
    let now = 5000;
    const executor = successExecutor(
      async (row, ctx) => {
        calls++;
        if (calls === 1) {
          await ctx.setJobId('job-1');
          throw new ApiError({
            status: 0,
            code: 'network',
            message: 'stream lost',
            retryable: true,
            network: true,
          });
        }
        expect(row.jobId).toBe('job-1');
        return { result: { jobId: 'job-1', kind: 'done' } };
      },
      { now: () => now, rng: () => 1 },
    );
    const first = await drainOutbox(executor);
    expect(first.retried).toBe(1);
    expect(first.done).toBe(0);
    let row = await db.outbox.where('messageKey').equals('chat:c1:send:x').first();
    expect(row?.state).toBe('pending');
    expect(row?.jobId).toBe('job-1');
    expect(row?.attempts).toBe(1);

    now += 500;
    const second = await drainOutbox(executor);
    expect(second.done).toBe(1);
    row = await db.outbox.where('messageKey').equals('chat:c1:send:x').first();
    expect(row?.state).toBe('done');
    expect(row?.jobId).toBe('job-1');
    expect(calls).toBe(2);
  });

  it('keeps a streaming row inflight while its execute promise is pending', async () => {
    await enqueueIntent({
      messageKey: 'send',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/chats/c1/actions',
      actionType: 'send',
      payload: {},
      chatId: 'c1',
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const drainPromise = drainOutbox(
      successExecutor(async () => {
        await gate;
        return { result: { kind: 'done' } };
      }),
    );
    // Wait until the row is claimed inflight.
    let row = await db.outbox.where('messageKey').equals('send').first();
    for (let i = 0; i < 50 && row?.state !== 'inflight'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      row = await db.outbox.where('messageKey').equals('send').first();
    }
    expect(row?.state).toBe('inflight');
    const claimed = await claimOutboxRows({
      now: Date.now(),
      activeTokens: new Set(row?.leaseToken ? [row.leaseToken] : []),
    });
    expect(claimed).toHaveLength(0);
    release();
    await drainPromise;
    row = await db.outbox.where('messageKey').equals('send').first();
    expect(row?.state).toBe('done');
  });

  it('reapplies ui-state-patch conflicts up to 3 conflict attempts then fails', async () => {
    const initial = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { mode: 'dark' }, revision: 1, schema_version: 1 },
    });
    const executions: number[] = [];
    const conflicts: number[] = [];
    const executor: OutboxExecutor = {
      execute: async (row) => {
        executions.push(row.conflictAttempts ?? 0);
        throw new ApiError({
          status: 409,
          code: 'ui_state_conflict',
          message: 'revision mismatch',
          current: { namespace: 'ui.prefs', key: 'theme', scope: 'ui', value: {}, revision: 1, schema_version: 1, updated_at: 1, bytes: 2 },
        });
      },
      onConflict: async (row, error): Promise<ConflictResolution> => {
        expect(row.attempts).toBe(0);
        const current = error.current as { revision: number };
        const body = row.body as { patch: Record<string, unknown>; revision: number; schema_version: number };
        const nextRevision = Math.max(current.revision, body.revision) + 1;
        conflicts.push(nextRevision);
        return {
          retry: true,
          body: { patch: body.patch, revision: nextRevision, schema_version: body.schema_version },
        };
      },
    };
    await drainOutbox(executor);
    expect(executions).toEqual([0, 1, 2, 3]);
    expect(conflicts).toEqual([2, 3, 4]);
    const row = await db.outbox.get(initial.seq ?? 0);
    expect(row?.state).toBe('failed');
    // Conflict attempts are tracked separately from network retry attempts.
    expect(row?.attempts).toBe(0);
    expect(row?.conflictAttempts).toBe(MAX_UI_STATE_CONFLICT_RETRIES);
    expect(row?.error?.name).toBe('ApiError');
    if (row?.error?.name === 'ApiError') {
      expect(row.error.code).toBe('ui_state_conflict');
    }
    expect(row?.body).toEqual({ patch: { mode: 'dark' }, revision: 4, schema_version: 1 });
  });

  it('routes uistate-put conflicts through onConflict and swaps kind/source metadata', async () => {
    const initial = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-put',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { value: { mode: 'dark' }, revision: 0, schema_version: 1 },
      sourcePatch: { mode: 'dark' },
    });
    let calls = 0;
    let conflictCalls = 0;
    const executor: OutboxExecutor = {
      execute: async (row) => {
        calls++;
        if (calls === 1) {
          throw new ApiError({
            status: 409,
            code: 'ui_state_conflict',
            message: 'create conflict',
            current: {},
          });
        }
        expect(row.intentKind).toBe('uistate-patch');
        expect(row.sourcePatch).toBeUndefined();
        expect((row.body as { patch?: unknown }).patch).toEqual({ mode: 'dark' });
        return { result: { revision: 5 } };
      },
      onConflict: async (row): Promise<ConflictResolution> => {
        conflictCalls++;
        expect(row.conflictAttempts ?? 0).toBe(0);
        return {
          retry: true,
          intentKind: 'uistate-patch',
          body: { patch: { mode: 'dark' }, revision: 4, schema_version: 1 },
          sourcePatch: null,
        };
      },
    };
    const result = await drainOutbox(executor);
    expect(conflictCalls).toBe(1);
    expect(calls).toBe(2);
    expect(result.done).toBe(1);
    expect(result.requeued).toBe(1);
    const row = await db.outbox.get(initial.seq ?? 0);
    expect(row?.state).toBe('done');
    expect(row?.intentKind).toBe('uistate-patch');
    expect(row?.sourcePatch).toBeUndefined();
    expect(row?.conflictAttempts).toBe(1);
    expect(row?.attempts).toBe(0);
  });

  it('preserves a local body composed while a conflict is being resolved', async () => {
    const messageKey = 'ui:ui.prefs:theme:ui';
    const initial = await enqueueIntent({
      messageKey,
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1 }, revision: 2, schema_version: 1 },
    });
    let calls = 0;
    const executor: OutboxExecutor = {
      execute: async (row) => {
        calls++;
        if (calls === 1) {
          throw new ApiError({
            status: 409,
            code: 'ui_state_conflict',
            message: 'revision mismatch',
            current: {},
          });
        }
        expect(row.body).toEqual({ patch: { a: 1, b: 2 }, revision: 5, schema_version: 1 });
        expect(row.conflictAttempts ?? 0).toBe(0);
        expect(row.attempts).toBe(0);
        return { result: { revision: 6 } };
      },
      onConflict: async () => {
        // Simulate a concurrent local write in another tab while conflict
        // resolution is awaiting the server current row.
        await enqueueIntent({
          messageKey,
          group: 'ui:ui.prefs',
          intentKind: 'uistate-patch',
          method: 'PUT',
          path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
          body: { patch: { a: 1, b: 2 }, revision: 5, schema_version: 1 },
        });
        return {
          retry: true,
          body: { patch: { a: 1 }, revision: 5, schema_version: 1 },
          conflictAttempts: 1,
        };
      },
    };
    const result = await drainOutbox(executor);
    expect(result.done).toBe(1);
    const row = await db.outbox.get(initial.seq ?? 0);
    expect(row?.state).toBe('done');
    expect(row?.body).toEqual({ patch: { a: 1, b: 2 }, revision: 5, schema_version: 1 });
    expect(row?.conflictAttempts).toBe(0);
    expect(row?.attempts).toBe(0);
    expect(row?.bodyVersion).toBe(2);
  });

  it('sends what was written while an older body was refused', async () => {
    const messageKey = 'ui:ui.prefs:theme:ui';
    const write = (patch: Record<string, unknown>) =>
      enqueueIntent({
        messageKey,
        group: 'ui:ui.prefs',
        intentKind: 'uistate-patch',
        method: 'PUT',
        path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
        body: { patch, revision: 2, schema_version: 1 },
      });
    const initial = await write({ a: 'wrong' });
    const sent: unknown[] = [];
    const settled: string[] = [];
    await drainOutbox({
      execute: async (row) => {
        sent.push((row.body as { patch: unknown }).patch);
        if (sent.length > 1) return { result: { revision: 3 } };
        await write({ a: 'right' });
        throw new ApiError({ status: 400, code: 'validation', message: 'refused' });
      },
      onSettled: async ({ outcome }) => void settled.push(outcome),
    });
    expect(sent).toEqual([{ a: 'wrong' }, { a: 'right' }]);
    expect(settled).toEqual(['requeued', 'done']);
    expect((await db.outbox.get(initial.seq ?? 0))?.state).toBe('done');
  });

  it('tries again when the current row of a conflict could not be read', async () => {
    const initial = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1 }, revision: 2, schema_version: 1 },
    });
    await drainOutbox({
      execute: async () => {
        throw new ApiError({ status: 409, code: 'ui_state_conflict', message: 'revision mismatch' });
      },
      onConflict: async () => {
        throw new ApiError({ status: 503, code: 'unavailable', message: 'busy' });
      },
    });
    const row = await db.outbox.get(initial.seq ?? 0);
    expect(row?.state).toBe('pending');
    expect(row?.retryAt).toBeGreaterThan(0);
  });

  it('resets conflict budget on retryFailed and on a new local write reviving a failed row', async () => {
    const messageKey = 'ui:ui.prefs:theme:ui';
    const row = await enqueueIntent({
      messageKey,
      group: 'ui:ui.prefs',
      intentKind: 'uistate-put',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { value: { a: 1 }, revision: 0, schema_version: 1 },
      chatId: 'c1',
      jobId: 'j1',
    });
    const failedError = {
      name: 'ApiError' as const,
      status: 409,
      code: 'ui_state_conflict',
      message: 'conflict',
      retryable: false,
      network: false,
    };
    await db.outbox.update(row.seq ?? 0, {
      state: 'failed',
      attempts: 2,
      conflictAttempts: 3,
      error: failedError,
      result: { stale: true },
    });
    expect(await retryFailed(row.seq ?? 0)).toBe(true);
    let fresh = await db.outbox.get(row.seq ?? 0);
    expect(fresh).toMatchObject({
      state: 'pending',
      attempts: 0,
      conflictAttempts: 0,
      chatId: 'c1',
      jobId: 'j1',
    });
    expect(fresh?.error).toBeUndefined();

    await db.outbox.update(row.seq ?? 0, {
      state: 'failed',
      attempts: 2,
      conflictAttempts: 3,
      error: failedError,
      result: { stale: true },
      sourcePatch: { old: true },
    });
    const revived = await enqueueIntent({
      messageKey,
      group: 'ui:ui.prefs',
      intentKind: 'uistate-put',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { value: { a: 2 }, revision: 0, schema_version: 1 },
    });
    expect(revived).toMatchObject({
      state: 'pending',
      attempts: 0,
      conflictAttempts: 0,
      chatId: 'c1',
      jobId: 'j1',
    });
    expect(revived.error).toBeUndefined();
    expect(revived.result).toBeUndefined();
    expect(revived.sourcePatch).toBeUndefined();
    expect(revived.bodyVersion).toBeGreaterThan(fresh?.bodyVersion ?? 0);
    fresh = await db.outbox.get(row.seq ?? 0);
    expect(fresh?.state).toBe('pending');
  });

  it('honors retry_after seconds when retrying throttled responses', async () => {
    let now = 10_000;
    let attempts = 0;
    await enqueueIntent({ messageKey: 'a1', group: 'A', intentKind: 'request' });
    const executor = successExecutor(
      async () => {
        if (attempts === 0) {
          attempts++;
          throw new ApiError({
            status: 429,
            code: 'throttled',
            message: 'slow down',
            retryAfter: 5,
          });
        }
        return { result: { ok: true } };
      },
      { now: () => now, rng: () => 0 },
    );
    const first = await drainOutbox(executor);
    expect(first.retried).toBe(1);
    let row = await db.outbox.where('messageKey').equals('a1').first();
    expect(row?.retryAt).toBe(now + 5000);
    now += 4999;
    expect((await drainOutbox(executor)).claimed).toBe(0);
    now += 1;
    const second = await drainOutbox(executor);
    expect(second.done).toBe(1);
    row = await db.outbox.where('messageKey').equals('a1').first();
    expect(row?.state).toBe('done');
  });

  it('classifies 403 step_up_required as a permanent failure that pauses its group', async () => {
    const first = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
    });
    const second = await enqueueIntent({
      messageKey: 'ui:ui.prefs:locale:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/locale?scope=ui',
    });
    let failFirst = true;
    const executor = successExecutor(async (row) => {
      if (failFirst && row.messageKey === 'ui:ui.prefs:theme:ui') {
        failFirst = false;
        throw new ApiError({
          status: 403,
          code: 'step_up_required',
          message: 'verify your session',
        });
      }
      return { result: { revision: 2, value: row.body } };
    });
    const firstDrain = await drainOutbox(executor);
    expect(firstDrain.failed).toBe(1);
    const rows = await db.outbox.orderBy('seq').toArray();
    const failedRow = rows.find((row) => row.messageKey === 'ui:ui.prefs:theme:ui');
    const nextRow = rows.find((row) => row.messageKey === 'ui:ui.prefs:locale:ui');
    expect(failedRow?.seq).toBe(first.seq);
    expect(failedRow?.state).toBe('failed');
    expect(failedRow?.error?.code).toBe('step_up_required');
    expect(nextRow?.seq).toBe(second.seq);
    expect(nextRow?.state).toBe('pending');

    // The failed row pauses its group until retried or discarded.
    const paused = await drainOutbox(executor);
    expect(paused.claimed).toBe(0);

    expect(await retryFailed(failedRow?.seq ?? 0)).toBe(true);
    const resumed = await drainOutbox(executor);
    expect(resumed.done).toBe(2);
  });
});

async function flushTasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (await condition()) return;
    await flushTasks(2);
  }
  throw new Error('condition not satisfied');
}

describe('drainOutbox lease heartbeat and lease loss', () => {
  it('heartbeat renews leaseAt before TTL so a fresh claim cannot reclaim a long execution', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    let release: () => void = () => undefined;
    let drainPromise: Promise<DrainResult> | null = null;
    try {
      vi.setSystemTime(1_000_000);
      await enqueueIntent({ messageKey: 'long', group: 'A', intentKind: 'request' });
      let started = false;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let execSignal: AbortSignal | undefined;
      const executor: OutboxExecutor = {
        leaseTtlMs: 60_000,
        execute: async (_row, ctx) => {
          execSignal = ctx.signal;
          started = true;
          await gate;
          return { result: { ok: true } };
        },
      };
      drainPromise = drainOutbox(executor);
      await until(() => started);
      const initial = await db.outbox.where('messageKey').equals('long').first();
      const seq = initial?.seq ?? 0;
      expect(initial?.state).toBe('inflight');
      expect(initial?.leaseAt).toBe(1_000_000);

      await vi.advanceTimersByTimeAsync(20_000);
      await flushTasks();
      expect((await db.outbox.get(seq))?.leaseAt).toBe(1_020_000);

      await vi.advanceTimersByTimeAsync(20_000);
      await flushTasks();
      expect((await db.outbox.get(seq))?.leaseAt).toBe(1_040_000);

      await vi.advanceTimersByTimeAsync(25_000);
      await flushTasks();
      const renewed = await db.outbox.get(seq);
      expect(1_065_000 - (renewed?.leaseAt ?? 0)).toBeLessThan(60_000);
      const reclaimed = await claimOutboxRows({
        now: 1_065_000,
        leaseTtlMs: 60_000,
        activeTokens: new Set(),
      });
      expect(reclaimed).toHaveLength(0);
      expect(execSignal?.aborted).toBe(false);

      release();
      release = () => undefined;
      const result = await drainPromise;
      drainPromise = null;
      expect(result).toMatchObject({ done: 1, failed: 0, leaseLost: 0 });
      const finalRow = await db.outbox.get(seq);
      expect(finalRow?.state).toBe('done');
      expect(finalRow?.result).toEqual({ ok: true });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      release();
      await drainPromise?.catch(() => undefined);
      vi.useRealTimers();
    }
  });

  it('clears the heartbeat timer after short success and error executions', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      vi.setSystemTime(2_000_000);
      await enqueueIntent({ messageKey: 'short', group: 'A', intentKind: 'request' });
      const result = await drainOutbox({
        execute: async () => ({ result: { ok: true } }),
      });
      expect(result.done).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      await enqueueIntent({ messageKey: 'fail', group: 'B', intentKind: 'request' });
      const failed = await drainOutbox({
        execute: async () => {
          throw new ApiError({ status: 400, code: 'validation', message: 'bad' });
        },
      });
      expect(failed.failed).toBe(1);
      expect(failed.leaseLost).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts with LeaseLost when renewal loses ownership and leaves the new owner row untouched', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    let drainPromise: Promise<DrainResult> | null = null;
    try {
      vi.setSystemTime(3_000_000);
      await enqueueIntent({ messageKey: 'owned', group: 'A', intentKind: 'request' });
      let started = false;
      let aborts = 0;
      const lostEvents: OutboxLeaseLostEvent[] = [];
      const executor: OutboxExecutor = {
        leaseTtlMs: 60_000,
        execute: async (_row, ctx) => {
          started = true;
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener(
              'abort',
              () => {
                aborts++;
                resolve();
              },
              { once: true },
            );
          });
          return { result: { late: true } };
        },
        onLeaseLost: (event) => {
          lostEvents.push(event);
        },
      };
      drainPromise = drainOutbox(executor);
      await until(() => started);
      const row = await db.outbox.where('messageKey').equals('owned').first();
      const seq = row?.seq ?? 0;
      const otherLeaseAt = 3_020_000;
      await db.outbox.update(seq, {
        leaseToken: 'other-owner',
        leaseAt: otherLeaseAt,
        updatedAt: otherLeaseAt,
        jobId: 'j-other',
      });
      await vi.advanceTimersByTimeAsync(20_000);
      await until(() => aborts === 1);
      const result = await drainPromise;
      drainPromise = null;
      expect(result).toMatchObject({ leaseLost: 1, done: 0, failed: 0 });
      expect(lostEvents).toHaveLength(1);
      expect(lostEvents[0]?.error).toMatchObject({ name: 'LeaseLost', code: 'lease_lost' });
      const after = await db.outbox.get(seq);
      expect(after).toMatchObject({
        state: 'inflight',
        leaseToken: 'other-owner',
        leaseAt: otherLeaseAt,
        jobId: 'j-other',
      });
      expect(after?.result).toBeUndefined();
      expect(after?.error).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await drainPromise?.catch(() => undefined);
      vi.useRealTimers();
    }
  });

  it('reports explicit LeaseLost when settling finds the row claimed by another token', async () => {
    await enqueueIntent({ messageKey: 'settle', group: 'A', intentKind: 'request' });
    const lostEvents: OutboxLeaseLostEvent[] = [];
    const executor: OutboxExecutor = {
      execute: async () => {
        const row = await db.outbox.where('messageKey').equals('settle').first();
        if (row?.seq !== undefined) {
          await db.outbox.update(row.seq, {
            leaseToken: 'new-owner',
            leaseAt: Date.now(),
            updatedAt: Date.now(),
            jobId: 'j-new',
          });
        }
        return { result: { late: true } };
      },
      onLeaseLost: (event) => {
        lostEvents.push(event);
      },
    };
    const result = await drainOutbox(executor);
    expect(result).toMatchObject({ leaseLost: 1, done: 0, failed: 0 });
    expect(lostEvents).toHaveLength(1);
    expect(lostEvents[0]?.error).toMatchObject({ name: 'LeaseLost', code: 'lease_lost' });
    const after = await db.outbox.where('messageKey').equals('settle').first();
    expect(after).toMatchObject({ state: 'inflight', leaseToken: 'new-owner', jobId: 'j-new' });
    expect(after?.result).toBeUndefined();
    expect(after?.error).toBeUndefined();
  });

  it('throws LeaseLost from context updates after ownership changes without overwriting the row', async () => {
    await enqueueIntent({ messageKey: 'ctx', group: 'A', intentKind: 'request' });
    let updateError: unknown;
    const executor: OutboxExecutor = {
      execute: async (_row, ctx) => {
        const current = await db.outbox.where('messageKey').equals('ctx').first();
        if (current?.seq !== undefined) {
          await db.outbox.update(current.seq, {
            leaseToken: 'other',
            leaseAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
        try {
          await ctx.setJobId('job-x');
        } catch (err) {
          updateError = err;
        }
        return { result: { ok: true } };
      },
    };
    const result = await drainOutbox(executor);
    expect(updateError).toMatchObject({ name: 'LeaseLost', code: 'lease_lost' });
    expect(result).toMatchObject({ leaseLost: 1, done: 0, failed: 0 });
    const after = await db.outbox.where('messageKey').equals('ctx').first();
    expect(after?.leaseToken).toBe('other');
    expect(after?.jobId).toBeUndefined();
  });

  it('renews the lease through the execution context while ownership matches', async () => {
    await enqueueIntent({ messageKey: 'renew', group: 'A', intentKind: 'request' });
    let now = 5_000;
    let renewed: boolean | undefined;
    const result = await drainOutbox({
      now: () => now,
      execute: async (row, ctx) => {
        now = 5_500;
        renewed = await ctx.renewLease();
        const during = row.seq !== undefined ? await db.outbox.get(row.seq) : undefined;
        expect(during?.leaseAt).toBe(5_500);
        return { result: { ok: true } };
      },
    });
    expect(renewed).toBe(true);
    expect(result).toMatchObject({ done: 1, leaseLost: 0 });
    const after = await db.outbox.where('messageKey').equals('renew').first();
    expect(after?.leaseAt).toBeUndefined();
  });
});

describe('stop ordering', () => {
  const send = {
    messageKey: 'send-1',
    group: 'chat:c1:turn',
    intentKind: 'action-stream' as const,
    actionType: 'send',
    chatId: 'c1',
    payload: { text: 'hello' },
  };
  const cancel = {
    messageKey: 'cancel-1',
    group: 'chat:c1:cancel',
    intentKind: 'action-stream' as const,
    actionType: 'cancel',
    chatId: 'c1',
  };
  const claimKeys = async (now: number): Promise<string[]> =>
    (await claimOutboxRows({ now })).map((row) => row.messageKey);

  it('withdraws a never-dispatched send instead of racing it', async () => {
    await enqueueIntent(send);
    expect(await enqueueStopIntent({ chatId: 'c1', cancel })).toBeNull();
    const rows = await db.outbox.toArray();
    expect(rows.map((row) => [row.messageKey, row.state, row.result])).toEqual([
      ['send-1', 'done', { kind: 'cancelled' }],
    ]);
  });

  it('withdraws a never-dispatched continue the same way', async () => {
    await enqueueIntent({ ...send, messageKey: 'continue-1', actionType: 'continue', payload: {} });
    expect(await enqueueStopIntent({ chatId: 'c1', cancel })).toBeNull();
    expect((await db.outbox.toArray()).map((row) => row.state)).toEqual(['done']);
  });

  it('holds the cancel until a dispatched send reaches the server', async () => {
    await enqueueIntent(send);
    await claimOutboxRows({ now: 1000 });
    const row = await enqueueStopIntent({ chatId: 'c1', cancel });
    expect(row?.afterMessageKey).toBe('send-1');
    expect(await claimKeys(1001)).toEqual([]);
    await db.outbox.where('messageKey').equals('send-1').modify({ reached: true });
    expect(await claimKeys(1002)).toEqual(['cancel-1']);
  });

  it('does not hold the cancel while a generation is live', async () => {
    await enqueueIntent(send);
    await claimOutboxRows({ now: 1000 });
    await db.jobs.put({ id: 'j1', chatId: 'c1', state: 'running' } as never);
    const row = await enqueueStopIntent({ chatId: 'c1', cancel });
    expect(row?.afterMessageKey).toBeUndefined();
    expect(await claimKeys(1001)).toEqual(['cancel-1']);
  });
});
