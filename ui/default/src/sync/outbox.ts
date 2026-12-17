import type { HttpMethod, JsonObject } from '../contracts/common';
import { db } from './db';
import {
  ApiError,
  ContractError,
  errorFromShape,
  errorToShape,
} from './transport';
import type { ApiErrorShape, RpcErrorShape } from './transport';

// Outbox state machine: unique semantic messageKey (dedupe/idempotency) plus
// group lock (one inflight row per group, lowest seq first) over Dexie.
// IndexedDB transactions serialize claims across tabs/popouts.
// Group vocabulary: `chat:<id>:turn`, `chat:<id>:cancel`, `chat:<id>:meta`,
// `ui:<namespace>`, `record:<kind>:<id>` (guided/actions use owner groups).
// A permanent 4xx/failed row pauses its group until retryFailed/discardFailed
// (exposed through the sync facade and stores for UI recovery).

export const RETRY_BASE_MS = 500;
export const RETRY_CAP_MS = 30_000;
export const LEASE_TTL_MS = 60_000;
export const DONE_RETENTION_MS = 10 * 60_000;
export const MAX_UI_STATE_CONFLICT_RETRIES = 3;

export type OutboxState = 'pending' | 'inflight' | 'done' | 'failed';

export type OutboxIntentKind = 'request' | 'action-stream' | 'uistate-patch' | 'uistate-put';

export interface OutboxRow {
  seq?: number;
  messageKey: string;
  group: string;
  intentKind: OutboxIntentKind;
  method?: HttpMethod;
  path?: string;
  body?: unknown;
  headers?: Record<string, string>;
  actionType?: string;
  payload?: JsonObject;
  state: OutboxState;
  attempts: number;
  retryAt?: number;
  error?: RpcErrorShape;
  createdAt: number;
  updatedAt: number;
  result?: unknown;
  leaseToken?: string;
  leaseAt?: number;
  /** Incremented whenever intent inputs change; detects updates while inflight. */
  bodyVersion?: number;
  /** Chat/owner association used by streaming actions. */
  chatId?: string;
  actionId?: string;
  jobId?: string;
  /** Last SSE seq observed for this action/job (resume cursor). */
  lastEventId?: number;
}

export interface EnqueueIntentInput {
  messageKey: string;
  group: string;
  intentKind: OutboxIntentKind;
  method?: HttpMethod;
  path?: string;
  body?: unknown;
  headers?: Record<string, string>;
  actionType?: string;
  payload?: JsonObject;
  chatId?: string;
  jobId?: string;
}

/** Exponential backoff with jitter (attempt starts at 1). */
export function nextRetryDelay(attempt: number, rng: () => number = Math.random): number {
  const exponent = Math.max(0, attempt - 1);
  const base = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** exponent);
  const clampedRng = Math.min(1, Math.max(0, rng()));
  const jitter = 0.5 + 0.5 * clampedRng;
  return Math.round(base * jitter);
}

export interface ClaimPredicateOptions {
  leaseTtlMs?: number;
  activeTokens?: ReadonlySet<string>;
}

/** Whether a row is currently claimable (or reclaimable when stale). */
export function canClaim(
  row: OutboxRow,
  now: number,
  options: ClaimPredicateOptions = {},
): boolean {
  if (row.state === 'pending') {
    return row.retryAt === undefined || row.retryAt <= now;
  }
  if (row.state === 'inflight') {
    if (row.leaseToken && options.activeTokens?.has(row.leaseToken)) return false;
    const leaseTtlMs = options.leaseTtlMs ?? LEASE_TTL_MS;
    const leaseAt = row.leaseAt ?? row.updatedAt;
    return now - leaseAt >= leaseTtlMs;
  }
  return false;
}

function makeLeaseToken(now: number): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `lease:${now.toString(36)}:${random}`;
}

/**
 * Enqueue or update by semantic messageKey inside the current Dexie
 * transaction (caller's transaction must include `db.outbox`).
 */
export async function enqueueIntentWithin(input: EnqueueIntentInput): Promise<OutboxRow> {
  const now = Date.now();
  const existing = await db.outbox.where('messageKey').equals(input.messageKey).first();
  const baseFields = {
    messageKey: input.messageKey,
    group: input.group,
    intentKind: input.intentKind,
    method: input.method,
    path: input.path,
    body: input.body,
    headers: input.headers,
    actionType: input.actionType,
    payload: input.payload,
  };
  if (!existing) {
    const row: OutboxRow = {
      ...baseFields,
      chatId: input.chatId,
      jobId: input.jobId,
      state: 'pending',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      bodyVersion: 1,
    };
    const seq = await db.outbox.add(row);
    return { ...row, seq };
  }
  const wasInflight = existing.state === 'inflight';
  const next: OutboxRow = {
    ...existing,
    ...baseFields,
    chatId: input.chatId ?? existing.chatId,
    jobId: input.jobId ?? existing.jobId,
    state: wasInflight ? 'inflight' : 'pending',
    attempts: wasInflight ? existing.attempts : 0,
    retryAt: wasInflight ? existing.retryAt : undefined,
    error: undefined,
    leaseToken: wasInflight ? existing.leaseToken : undefined,
    leaseAt: wasInflight ? existing.leaseAt : undefined,
    result: wasInflight ? existing.result : undefined,
    updatedAt: now,
    bodyVersion: (existing.bodyVersion ?? 0) + 1,
  };
  await db.outbox.put(next);
  return next;
}

/** Enqueue/update an outbox intent in its own transaction. */
export async function enqueueIntent(input: EnqueueIntentInput): Promise<OutboxRow> {
  return db.transaction('rw', db.outbox, () => enqueueIntentWithin(input));
}

export interface ClaimOptions {
  now: number;
  leaseTtlMs?: number;
  activeTokens?: ReadonlySet<string>;
  newLeaseToken?: () => string;
}

/**
 * Transactionally claim the lowest-seq ready pending row of each unblocked
 * group (flipping it to inflight with a lease). A group is blocked while it
 * has a live inflight row, a failed row, or a pending row waiting on retryAt.
 * Stale inflight rows (dead worker/lease) are returned to pending and claimed.
 */
export async function claimOutboxRows(options: ClaimOptions): Promise<OutboxRow[]> {
  const now = options.now;
  const leaseTtlMs = options.leaseTtlMs ?? LEASE_TTL_MS;
  const activeTokens = options.activeTokens;
  const makeToken = options.newLeaseToken ?? (() => makeLeaseToken(now));

  return db.transaction('rw', db.outbox, async () => {
    const all = await db.outbox.orderBy('seq').toArray();
    const groups = new Map<string, OutboxRow[]>();
    for (const row of all) {
      if (row.state === 'done') continue;
      const list = groups.get(row.group);
      if (list) list.push(row);
      else groups.set(row.group, [row]);
    }
    const claimed: OutboxRow[] = [];
    for (const rows of groups.values()) {
      let blocked = false;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;
        if (row.state === 'inflight') {
          const tokenActive =
            row.leaseToken !== undefined && activeTokens?.has(row.leaseToken) === true;
          const leaseAt = row.leaseAt ?? row.updatedAt;
          const fresh = leaseTtlMs > 0 && now - leaseAt < leaseTtlMs;
          if (tokenActive || fresh) {
            blocked = true;
            break;
          }
          if (row.seq !== undefined) {
            await db.outbox.update(row.seq, {
              state: 'pending',
              leaseToken: undefined,
              leaseAt: undefined,
              updatedAt: now,
            });
          }
          rows[i] = {
            ...row,
            state: 'pending',
            leaseToken: undefined,
            leaseAt: undefined,
            updatedAt: now,
          };
        }
        if (row.state === 'failed') {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const pending = rows
        .filter((row) => row.state === 'pending')
        .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      const first = pending[0];
      if (!first || first.seq === undefined) continue;
      if (first.retryAt !== undefined && first.retryAt > now) continue;
      const leaseToken = makeToken();
      const updated: OutboxRow = {
        ...first,
        state: 'inflight',
        leaseToken,
        leaseAt: now,
        retryAt: undefined,
        updatedAt: now,
      };
      await db.outbox.put(updated);
      claimed.push(updated);
    }
    return claimed;
  });
}

/** Reset every inflight row to pending (worker boot after a crash/restart). */
export async function reclaimAllInflight(now = Date.now()): Promise<number> {
  return db.transaction('rw', db.outbox, async () => {
    const rows = await db.outbox.filter((row) => row.state === 'inflight').toArray();
    for (const row of rows) {
      if (row.seq !== undefined) {
        await db.outbox.update(row.seq, {
          state: 'pending',
          leaseToken: undefined,
          leaseAt: undefined,
          updatedAt: now,
        });
      }
    }
    return rows.length;
  });
}

/** Delete done rows older than the retention window. */
export async function pruneDone(
  now = Date.now(),
  retentionMs: number = DONE_RETENTION_MS,
): Promise<number> {
  return db.transaction('rw', db.outbox, async () => {
    const cutoff = now - retentionMs;
    const stale = await db.outbox
      .filter((row) => row.state === 'done' && row.updatedAt < cutoff)
      .toArray();
    const seqs = stale
      .map((row) => row.seq)
      .filter((seq): seq is number => seq !== undefined);
    if (seqs.length > 0) await db.outbox.bulkDelete(seqs);
    return seqs.length;
  });
}

// --- Drain executor contract ------------------------------------------------

export interface OutboxExecutionContext {
  leaseToken: string;
  /** Record the job id discovered from the stream so retries can reattach. */
  setJobId(jobId: string): Promise<void>;
  setActionId(actionId: string): Promise<void>;
  /** Record the last SSE seq so action resubmission can send Last-Event-ID. */
  setLastEventId(lastEventId: number): Promise<void>;
}

export interface ConflictResolution {
  retry: boolean;
  /** Replacement body for the next attempt (e.g. updated revision/patch). */
  body?: unknown;
  /** Conflict attempts consumed so far. */
  attempts?: number;
}

export type OutboxSettledOutcome = 'done' | 'retry' | 'failed' | 'requeued';

export interface OutboxSettledEvent {
  row: OutboxRow;
  outcome: OutboxSettledOutcome;
  result?: unknown;
}

export interface OutboxExecutor {
  execute(row: OutboxRow, ctx: OutboxExecutionContext): Promise<{ result?: unknown }>;
  onConflict?(
    row: OutboxRow,
    error: ApiError,
    ctx: OutboxExecutionContext,
  ): Promise<ConflictResolution>;
  onJobLost?(row: OutboxRow, error: ApiError): Promise<void>;
  onSettled?(event: OutboxSettledEvent): Promise<void>;
  /** True while dispatch must pause (e.g. session expired/logged out). */
  isPaused?: () => boolean;
  now?: () => number;
  rng?: () => number;
  leaseTtlMs?: number;
  retentionMs?: number;
}

export interface DrainResult {
  claimed: number;
  done: number;
  retried: number;
  failed: number;
  requeued: number;
}

export interface DrainOptions {
  maxRounds?: number;
  activeTokens?: Set<string>;
}

function classifyError(err: unknown): { error: ApiError; shape: RpcErrorShape; jobLost: boolean } {
  if (err instanceof ApiError) {
    return {
      error: err,
      shape: err.toShape(),
      jobLost: err.code === 'job_lost' || err.status === 410,
    };
  }
  if (err instanceof ContractError) {
    return {
      error: new ApiError({
        status: 0,
        code: 'contract',
        message: err.message,
        retryable: false,
        network: false,
      }),
      shape: err.toShape(),
      jobLost: false,
    };
  }
  const shape = errorToShape(err);
  if (shape.name === 'ApiError') {
    const api = errorFromShape(shape);
    if (api instanceof ApiError) {
      return {
        error: api,
        shape,
        jobLost: api.code === 'job_lost' || api.status === 410,
      };
    }
  }
  return {
    error: new ApiError({
      status: 0,
      code: shape.code || 'internal',
      message: shape.message,
      retryable: false,
      network: false,
    }),
    shape,
    jobLost: false,
  };
}

function revisionOfResult(result: unknown): number | null {
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const revision = (result as { revision?: unknown }).revision;
    if (typeof revision === 'number' && Number.isInteger(revision) && revision >= 0) {
      return revision;
    }
  }
  return null;
}

async function updateClaimedRow(
  seq: number,
  leaseToken: string,
  update: (current: OutboxRow) => OutboxRow,
): Promise<OutboxRow | null> {
  return db.transaction('rw', db.outbox, async () => {
    const current = await db.outbox.get(seq);
    if (!current || current.state !== 'inflight' || current.leaseToken !== leaseToken) {
      return null;
    }
    const next = update(current);
    await db.outbox.put(next);
    return next;
  });
}

async function executeClaimedRow(
  claimedRow: OutboxRow,
  executor: OutboxExecutor,
  counts: DrainResult,
): Promise<void> {
  const seq = claimedRow.seq;
  const leaseToken = claimedRow.leaseToken;
  if (seq === undefined || leaseToken === undefined) return;
  const nowFn = (): number => executor.now?.() ?? Date.now();
  const rng = executor.rng ?? Math.random;
  const ctx: OutboxExecutionContext = {
    leaseToken,
    setJobId: async (jobId: string) => {
      await updateClaimedRow(seq, leaseToken, (current) => ({
        ...current,
        jobId,
        updatedAt: nowFn(),
      }));
    },
    setActionId: async (actionId: string) => {
      await updateClaimedRow(seq, leaseToken, (current) => ({
        ...current,
        actionId,
        updatedAt: nowFn(),
      }));
    },
    setLastEventId: async (lastEventId: number) => {
      await updateClaimedRow(seq, leaseToken, (current) => ({
        ...current,
        lastEventId,
        updatedAt: nowFn(),
      }));
    },
  };
  const sentBodyVersion = claimedRow.bodyVersion ?? 1;

  let result: unknown;
  try {
    const outcome = await executor.execute(claimedRow, ctx);
    result = outcome.result;
  } catch (err) {
    await handleExecutionError(claimedRow, err, executor, ctx, counts);
    return;
  }

  const settled = await updateClaimedRow(seq, leaseToken, (current) => {
    const now = nowFn();
    const bodyChanged = (current.bodyVersion ?? 1) !== sentBodyVersion;
    if (bodyChanged) {
      let nextBody = current.body;
      if (current.intentKind === 'uistate-patch' || current.intentKind === 'uistate-put') {
        const revision = revisionOfResult(result);
        if (
          revision !== null &&
          nextBody !== null &&
          typeof nextBody === 'object' &&
          !Array.isArray(nextBody)
        ) {
          nextBody = { ...(nextBody as Record<string, unknown>), revision };
        }
      }
      return {
        ...current,
        body: nextBody,
        state: 'pending',
        leaseToken: undefined,
        leaseAt: undefined,
        retryAt: undefined,
        error: undefined,
        updatedAt: now,
      };
    }
    return {
      ...current,
      state: 'done',
      result,
      error: undefined,
      retryAt: undefined,
      leaseToken: undefined,
      leaseAt: undefined,
      updatedAt: now,
    };
  });
  if (!settled) {
    counts.failed++;
    return;
  }
  if (settled.state === 'pending') {
    counts.requeued++;
    await executor.onSettled?.({ row: settled, outcome: 'requeued', result });
  } else {
    counts.done++;
    await executor.onSettled?.({ row: settled, outcome: 'done', result });
  }
}

async function handleExecutionError(
  claimedRow: OutboxRow,
  err: unknown,
  executor: OutboxExecutor,
  ctx: OutboxExecutionContext,
  counts: DrainResult,
): Promise<void> {
  const seq = claimedRow.seq;
  const leaseToken = claimedRow.leaseToken;
  if (seq === undefined || leaseToken === undefined) return;
  const nowFn = (): number => executor.now?.() ?? Date.now();
  const rng = executor.rng ?? Math.random;
  const classified = classifyError(err);
  const { error } = classified;

  const fresh = await db.outbox.get(seq);
  if (!fresh || fresh.state !== 'inflight' || fresh.leaseToken !== leaseToken) {
    counts.failed++;
    return;
  }

  // Session expiry/logout pauses dispatch: return the row to pending without
  // consuming an attempt or failing it permanently.
  if (error.status === 401 || executor.isPaused?.()) {
    const updated = await updateClaimedRow(seq, leaseToken, (current) => ({
      ...current,
      state: 'pending',
      error: error.toShape(),
      retryAt: nowFn() + nextRetryDelay(1, rng),
      leaseToken: undefined,
      leaseAt: undefined,
      updatedAt: nowFn(),
    }));
    if (updated) {
      counts.requeued++;
      await executor.onSettled?.({ row: updated, outcome: 'requeued' });
    } else {
      counts.failed++;
    }
    return;
  }

  const isUiStateConflict =
    fresh.intentKind === 'uistate-patch' &&
    error.status === 409 &&
    (error.code === 'ui_state_conflict' || error.code === 'conflict');

  if (isUiStateConflict && executor.onConflict) {
    const resolution = await executor.onConflict(fresh, error, ctx);
    if (resolution.retry) {
      const now = nowFn();
      const updated = await updateClaimedRow(seq, leaseToken, (current) => ({
        ...current,
        body: resolution.body,
        bodyVersion: (current.bodyVersion ?? 1) + 1,
        state: 'pending',
        attempts: resolution.attempts ?? current.attempts + 1,
        error: error.toShape(),
        retryAt: undefined,
        leaseToken: undefined,
        leaseAt: undefined,
        updatedAt: now,
      }));
      if (updated) {
        counts.requeued++;
        await executor.onSettled?.({ row: updated, outcome: 'requeued' });
      } else {
        counts.failed++;
      }
      return;
    }
    // Conflict retry exhausted: fall through to permanent failure.
  }

  if (error.retryable) {
    const now = nowFn();
    const attempts = fresh.attempts + 1;
    const delay = Math.max(
      nextRetryDelay(attempts, rng),
      error.retryAfter !== undefined ? error.retryAfter * 1000 : 0,
    );
    const updated = await updateClaimedRow(seq, leaseToken, (current) => ({
      ...current,
      state: 'pending',
      attempts,
      retryAt: now + delay,
      error: error.toShape(),
      leaseToken: undefined,
      leaseAt: undefined,
      updatedAt: now,
    }));
    if (updated) {
      counts.retried++;
      await executor.onSettled?.({ row: updated, outcome: 'retry' });
    } else {
      counts.failed++;
    }
    return;
  }

  const now = nowFn();
  const failedShape: RpcErrorShape = error.toShape();
  const updated = await updateClaimedRow(seq, leaseToken, (current) => ({
    ...current,
    state: 'failed',
    error: failedShape,
    retryAt: undefined,
    leaseToken: undefined,
    leaseAt: undefined,
    updatedAt: now,
  }));
  if (updated) {
    counts.failed++;
    await executor.onSettled?.({ row: updated, outcome: 'failed' });
    if (classified.jobLost && executor.onJobLost) {
      await executor.onJobLost(updated, error);
    }
  }
}

/**
 * Drain claimable rows until no more are ready. Claimed rows execute
 * concurrently across groups (one per group); each round re-claims rows that
 * became ready (next row in a group, conflict retries, due retries).
 */
export async function drainOutbox(
  executor: OutboxExecutor,
  options: DrainOptions = {},
): Promise<DrainResult> {
  const activeTokens = options.activeTokens ?? new Set<string>();
  const counts: DrainResult = { claimed: 0, done: 0, retried: 0, failed: 0, requeued: 0 };
  const maxRounds = options.maxRounds ?? 50;
  const nowFn = (): number => executor.now?.() ?? Date.now();
  for (let round = 0; round < maxRounds; round++) {
    if (executor.isPaused?.()) break;
    await pruneDone(nowFn(), executor.retentionMs);
    const claimed = await claimOutboxRows({
      now: nowFn(),
      leaseTtlMs: executor.leaseTtlMs,
      activeTokens,
      newLeaseToken: () => makeLeaseToken(nowFn()),
    });
    if (claimed.length === 0) break;
    counts.claimed += claimed.length;
    await Promise.all(
      claimed.map(async (row) => {
        const token = row.leaseToken;
        if (token) activeTokens.add(token);
        try {
          await executeClaimedRow(row, executor, counts);
        } finally {
          if (token) activeTokens.delete(token);
        }
      }),
    );
    if (executor.isPaused?.()) break;
  }
  return counts;
}

/** Requeue a failed row (clears attempts/error, keeps its seq order). */
export async function retryFailed(seq: number): Promise<boolean> {
  return db.transaction('rw', db.outbox, async () => {
    const row = await db.outbox.get(seq);
    if (!row || row.state !== 'failed') return false;
    await db.outbox.put({
      ...row,
      state: 'pending',
      attempts: 0,
      retryAt: undefined,
      error: undefined,
      updatedAt: Date.now(),
    });
    return true;
  });
}

/** Permanently remove a failed row. */
export async function discardFailed(seq: number): Promise<boolean> {
  return db.transaction('rw', db.outbox, async () => {
    const row = await db.outbox.get(seq);
    if (!row || row.state !== 'failed') return false;
    await db.outbox.delete(seq);
    return true;
  });
}

export async function getOutboxRowByMessageKey(
  messageKey: string,
): Promise<OutboxRow | undefined> {
  return db.outbox.where('messageKey').equals(messageKey).first();
}

export async function findActiveOutboxForAddress(
  ui: string,
  namespace: string,
  key: string,
  scope: string,
): Promise<OutboxRow | undefined> {
  const messageKey = `ui:${namespace}:${key}:${scope}`;
  const row = await getOutboxRowByMessageKey(messageKey);
  if (!row) return undefined;
  return row.state === 'pending' || row.state === 'inflight' ? row : undefined;
}

export type { ApiErrorShape };
