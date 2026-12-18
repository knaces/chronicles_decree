import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_UI_STATE_CONFLICT_RETRIES,
  canClaim,
  claimOutboxRows,
  discardFailed,
  drainOutbox,
  enqueueIntent,
  nextRetryDelay,
  retryFailed,
} from '../outbox';
import type {
  ConflictResolution,
  OutboxExecutionContext,
  OutboxExecutor,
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
      path: '/ui-state/default/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1 }, revision: 0, schema_version: 1 },
    });
    const second = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/default/ui.prefs/theme?scope=ui',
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

  it('reapplies ui-state-patch conflicts up to 3 retries then fails', async () => {
    const initial = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/default/ui.prefs/theme?scope=ui',
      body: { patch: { mode: 'dark' }, revision: 1, schema_version: 1 },
    });
    const executions: number[] = [];
    const conflicts: Array<{ attempts: number; revision: number }> = [];
    const executor: OutboxExecutor = {
      execute: async (row) => {
        executions.push(row.attempts);
        throw new ApiError({
          status: 409,
          code: 'ui_state_conflict',
          message: 'revision mismatch',
          current: { namespace: 'ui.prefs', key: 'theme', scope: 'ui', value: {}, revision: 1, schema_version: 1, updated_at: 1, bytes: 2 },
        });
      },
      onConflict: async (row, error): Promise<ConflictResolution> => {
        if (row.attempts >= MAX_UI_STATE_CONFLICT_RETRIES) return { retry: false };
        const current = error.current as { revision: number };
        const body = row.body as { patch: Record<string, unknown>; revision: number; schema_version: number };
        const nextRevision = Math.max(current.revision, body.revision) + 1;
        conflicts.push({ attempts: row.attempts, revision: nextRevision });
        return {
          retry: true,
          body: { patch: body.patch, revision: nextRevision, schema_version: body.schema_version },
          attempts: row.attempts + 1,
        };
      },
    };
    await drainOutbox(executor);
    expect(executions).toEqual([0, 1, 2, 3]);
    expect(conflicts).toHaveLength(3);
    const row = await db.outbox.get(initial.seq ?? 0);
    expect(row?.state).toBe('failed');
    expect(row?.attempts).toBe(3);
    expect(row?.error?.name).toBe('ApiError');
    if (row?.error?.name === 'ApiError') {
      expect(row.error.code).toBe('ui_state_conflict');
    }
    expect(row?.body).toEqual({ patch: { mode: 'dark' }, revision: 4, schema_version: 1 });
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

  it('classifies 410 job_lost as permanent failure and calls onJobLost', async () => {
    await enqueueIntent({
      messageKey: 'send',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/chats/c1/actions',
      actionType: 'send',
      payload: { text: 'hi' },
      chatId: 'c1',
      jobId: 'j1',
    });
    let lost = 0;
    const executor: OutboxExecutor = {
      execute: async () => {
        throw new ApiError({ status: 410, code: 'job_lost', message: 'job lost' });
      },
      onJobLost: async () => {
        lost++;
      },
    };
    const result = await drainOutbox(executor);
    expect(result.failed).toBe(1);
    expect(lost).toBe(1);
    const row = await db.outbox.where('messageKey').equals('send').first();
    expect(row?.state).toBe('failed');
    expect(row?.error?.code).toBe('job_lost');
  });

  it('classifies 403 step_up_required as a permanent failure that pauses its group', async () => {
    const first = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/default/ui.prefs/theme?scope=ui',
    });
    const second = await enqueueIntent({
      messageKey: 'ui:ui.prefs:locale:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/default/ui.prefs/locale?scope=ui',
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
