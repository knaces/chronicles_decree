import type { HttpMethod, JsonObject } from '../contracts/common';
import { unsentSuffix } from '../shared/draft';
import { prefixedId } from '../shared/ids';
import { isSideJobKind, isTextAction } from '../shared/jobs';
import { db } from './db';
import {
  ApiError,
  ContractError,
  errorFromShape,
  errorToShape,
  isNetworkFailure,
} from './transport';
import type { ApiErrorShape, RpcErrorShape } from './transport';

// Outbox state machine: unique semantic messageKey (dedupe/idempotency) plus
// group lock (one inflight row per group, lowest seq first) over Dexie.
// IndexedDB transactions serialize claims across tabs/popouts.
// Group vocabulary: `chat:<id>:turn`, `chat:<id>:cancel`, `chat:<id>:speech`, `chat:<id>:draft`, `chat:<id>:saves`,
// `ui:<namespace>`, `record:<kind>:<id>`; guided/character/universe actions use
// `<owner>:actions` and `<owner>:cancel`, voice previews `guided:speech`.
// A permanent 4xx/failed row pauses its group until retryFailed/discardFailed
// (exposed through the sync facade and stores for UI recovery). A failed save
// (`isSaveRow`) pauses nothing: later saves of the record stand on their own.

export const RETRY_BASE_MS = 500;
export const RETRY_CAP_MS = 30_000;
export const LEASE_TTL_MS = 60_000;
export const DONE_RETENTION_MS = 10 * 60_000;
export const MAX_UI_STATE_CONFLICT_RETRIES = 3;

export type OutboxState = 'pending' | 'inflight' | 'done' | 'failed';

/**
 * Raised when a claimed row's lease is lost (renewal sees the row changed
 * state/token, or a claimed-row update/settle finds it no longer owned). The
 * owning execution is aborted, the row is left untouched for its new owner,
 * and the drain reports an explicit lease-loss outcome.
 */
export class LeaseLostError extends Error {
  readonly code = 'lease_lost';
  readonly retryable = false;
  readonly network = false;

  constructor(message = 'Outbox lease lost') {
    super(message);
    this.name = 'LeaseLost';
  }

  toShape(): RpcErrorShape {
    return { name: 'Error', code: this.code, message: this.message };
  }
}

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
  /** Action type, or the RPC method id of a queued save. */
  actionType?: string;
  /** Action payload, or the RPC params of a queued save. */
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
  /** Set on first claim: from then on the request may have reached the server. */
  dispatched?: boolean;
  /** The server answered the action request, so it knows the action. */
  reached?: boolean;
  /**
   * A send whose message the server wrote into the chat. Only this takes the
   * text out of the draft; a job id is known before anything is written.
   */
  written?: boolean;
  /**
   * Hold this row until the referenced action is known to the server (or has
   * settled), so a cancel cannot overtake the send it cancels.
   */
  afterMessageKey?: string;
  /** A send whose text is the chat's draft: once written it leaves the draft. */
  fromDraft?: boolean;
  /** What the action is for, kept on its job; the server never sees it. */
  about?: JsonObject;
  /**
   * Client-side delta metadata for a patch-derived create put: on 409 the put
   * re-bases as a patch of this delta onto the server current row.
   */
  sourcePatch?: JsonObject;
  /** UI-state CAS conflicts resolved so far (bounded separately from `attempts`). */
  conflictAttempts?: number;
}

export interface EnqueueIntentInput {
  messageKey: string;
  group: string;
  /** Not before this time; each new write of the row moves it. */
  retryAt?: number;
  afterMessageKey?: string;
  intentKind: OutboxIntentKind;
  method?: HttpMethod;
  path?: string;
  body?: unknown;
  headers?: Record<string, string>;
  actionType?: string;
  payload?: JsonObject;
  chatId?: string;
  jobId?: string;
  /** The text of this send is the chat's draft. */
  fromDraft?: boolean;
  about?: JsonObject;
  /** Client-side source patch metadata for a patch-derived create put. */
  sourcePatch?: JsonObject;
}

/** A queued save: a `request` row that names an RPC method instead of a path. */
export function isSaveRow(row: OutboxRow): boolean {
  return row.intentKind === 'request' && row.actionType !== undefined;
}

/** The typed text of a chat's note, which a reply asked for after it waits for. */
function isNoteText(row: OutboxRow): boolean {
  return row.actionType === 'chats.starred.write';
}

function repliesTo(row: OutboxRow): string | undefined {
  return row.group === `chat:${row.chatId}:turn` || row.group === `chat:${row.chatId}:draft`
    ? row.chatId
    : undefined;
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
    fromDraft: input.fromDraft,
    about: input.about,
    sourcePatch: input.sourcePatch,
    afterMessageKey: input.afterMessageKey,
  };
  if (!existing) {
    const row: OutboxRow = {
      ...baseFields,
      chatId: input.chatId,
      jobId: input.jobId,
      retryAt: input.retryAt,
      state: 'pending',
      attempts: 0,
      conflictAttempts: 0,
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
    // A new local write starts a fresh conflict budget even while inflight.
    conflictAttempts: 0,
    retryAt: wasInflight ? existing.retryAt : input.retryAt,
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

export interface StopIntentInput {
  chatId: string;
  /** The cancel intent to enqueue when something may need cancelling. */
  cancel: EnqueueIntentInput;
}

/**
 * Stop, atomically. A send, continue or regenerate that was never dispatched is
 * withdrawn (settled as cancelled, so a send's text returns to the composer) instead of being raced by the
 * cancel; a dispatched send the server has not answered yet orders the cancel
 * after it. Returns null when withdrawing left nothing to cancel.
 */
export async function enqueueStopIntent(input: StopIntentInput): Promise<OutboxRow | null> {
  const turnGroup = `chat:${input.chatId}:turn`;
  return db.transaction('rw', db.outbox, db.jobs, async () => {
    const open = await db.outbox
      .where('group')
      .equals(turnGroup)
      .filter((row) => row.state === 'pending' || row.state === 'inflight')
      .toArray();
    const liveJob =
      (await db.jobs
        .where('chatId')
        .equals(input.chatId)
        .filter((job) => !isSideJobKind(job.kind) && (job.state === 'queued' || job.state === 'running'))
        .count()) > 0;
    const remaining: OutboxRow[] = [];
    let withdrawn = false;
    for (const row of open) {
      const neverSent =
        isTextAction(row.actionType) &&
        row.state === 'pending' &&
        !row.dispatched &&
        row.attempts === 0 &&
        !row.jobId &&
        !row.actionId &&
        row.lastEventId === undefined;
      if (neverSent && row.seq !== undefined) {
        await db.outbox.put({
          ...row,
          state: 'done',
          result: { kind: 'cancelled' },
          retryAt: undefined,
          error: undefined,
          updatedAt: Date.now(),
        });
        withdrawn = true;
      } else {
        remaining.push(row);
      }
    }
    if (withdrawn && !liveJob && remaining.length === 0) return null;
    // A live job must be cancelled at once; only an unanswered action is waited for.
    const unanswered = liveJob
      ? undefined
      : remaining.find(
          (row) =>
            isTextAction(row.actionType) &&
            !row.reached &&
            !row.jobId &&
            !row.actionId &&
            row.lastEventId === undefined,
        );
    return enqueueIntentWithin({ ...input.cancel, afterMessageKey: unanswered?.messageKey });
  });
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
 * has a live inflight row, a failed row (other than a save), or a pending row
 * waiting on retryAt.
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
    const byKey = new Map(all.map((row) => [row.messageKey, row]));
    const held = (row: OutboxRow): boolean => {
      const after = row.afterMessageKey ? byKey.get(row.afterMessageKey) : undefined;
      if (!after || (after.state !== 'pending' && after.state !== 'inflight')) return false;
      return !after.reached && !after.jobId && !after.actionId && after.lastEventId === undefined;
    };
    // A reply uses the notes as they stand when it is asked for: their text goes
    // first, without its pause, unless the server refuses it.
    const replyChats = new Set(
      all.filter((row) => row.state === 'pending').map(repliesTo).filter((id) => id !== undefined),
    );
    const awaitsNotes = (row: OutboxRow): boolean => {
      const chatId = repliesTo(row);
      return (
        chatId !== undefined &&
        (groups.get(`chat:${chatId}:saves`) ?? []).some(
          (note) => isNoteText(note) && note.state !== 'failed' && (!note.error || isNetworkFailure(note.error)),
        )
      );
    };
    const hurried = (row: OutboxRow): boolean =>
      isNoteText(row) && row.attempts === 0 && replyChats.has(row.chatId ?? '');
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
        if (row.state === 'failed' && !isSaveRow(row)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const pending = rows
        .filter((row) => row.state === 'pending')
        .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      const first = pending[0];
      if (!first || first.seq === undefined || held(first) || awaitsNotes(first)) continue;
      if (first.retryAt !== undefined && first.retryAt > now && !hurried(first)) continue;
      const leaseToken = makeToken();
      const updated: OutboxRow = {
        ...first,
        state: 'inflight',
        dispatched: true,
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

/**
 * Reset every inflight row to pending (worker boot after a crash/restart).
 * Live executions renew their lease via heartbeat; boot reclaim handles the
 * dead worker case before any heartbeat can resume. `claimOutboxRows` only
 * reclaims an inflight row whose lease expired without an active token.
 */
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

/**
 * Renew an owned inflight lease (`leaseAt = now`) only while the row is still
 * inflight under the same token. Returns false when ownership was lost; the
 * row is left untouched for its new owner.
 */
export async function renewOutboxLease(
  seq: number,
  leaseToken: string,
  now = Date.now(),
): Promise<boolean> {
  return db.transaction('rw', db.outbox, async () => {
    const current = await db.outbox.get(seq);
    if (!current || current.state !== 'inflight' || current.leaseToken !== leaseToken) {
      return false;
    }
    await db.outbox.put({ ...current, leaseAt: now });
    return true;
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
  /** Aborted as soon as heartbeat/ownership checks detect lease loss. */
  signal: AbortSignal;
  /** Renew this row's lease; false (and signal abort) when ownership is lost. */
  renewLease(): Promise<boolean>;
  /** Record the job id discovered from the stream so retries can reattach. Not yet a written message. */
  setJobId(jobId: string): Promise<void>;
  /** Record that the server answered the request (releases ordered cancels). */
  markReached?(): Promise<void>;
  setActionId(actionId: string): Promise<void>;
  /** Record the last SSE seq so action resubmission can send Last-Event-ID. */
  setLastEventId(lastEventId: number): Promise<void>;
}

export interface ConflictResolution {
  retry: boolean;
  /** Replacement body for the next attempt (e.g. updated revision/patch/value). */
  body?: unknown;
  /** Replacement intent kind (patch-derived create put converts to a patch). */
  intentKind?: OutboxIntentKind;
  /** Client-side source patch metadata: object sets, null clears, omitted keeps. */
  sourcePatch?: JsonObject | null;
  /** Conflict attempts consumed so far (defaults to the row's count + 1). */
  conflictAttempts?: number;
}

export type OutboxSettledOutcome = 'done' | 'retry' | 'failed' | 'requeued';

export interface OutboxSettledEvent {
  row: OutboxRow;
  outcome: OutboxSettledOutcome;
  result?: unknown;
}

export interface OutboxLeaseLostEvent {
  row: OutboxRow;
  error: LeaseLostError;
}

export interface OutboxExecutor {
  execute(row: OutboxRow, ctx: OutboxExecutionContext): Promise<{ result?: unknown }>;
  onConflict?(
    row: OutboxRow,
    error: ApiError,
    ctx: OutboxExecutionContext,
  ): Promise<ConflictResolution>;
  onSettled?(event: OutboxSettledEvent): Promise<void>;
  /** Report explicit lease loss (the row was not written by this execution). */
  onLeaseLost?(event: OutboxLeaseLostEvent): Promise<void> | void;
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
  leaseLost: number;
}

export interface DrainOptions {
  maxRounds?: number;
  activeTokens?: Set<string>;
  /** Aborted on takeover/shutdown: stop claiming, abort executions/heartbeats, no settlement writes. */
  signal?: AbortSignal;
  /** A round's rows are claimed (maybe none) and start now; they may stream for long. */
  onClaimed?: () => void;
  /** One claimed row ended, while others of its round may still run. */
  onRowEnd?: () => void;
}

function classifyError(err: unknown): { error: ApiError; shape: RpcErrorShape } {
  if (err instanceof ApiError) {
    return {
      error: err,
      shape: err.toShape(),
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
    };
  }
  const shape = errorToShape(err);
  if (shape.name === 'ApiError') {
    const api = errorFromShape(shape);
    if (api instanceof ApiError) {
      return {
        error: api,
        shape,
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

/**
 * Record that the send behind a job wrote its message. By job, not by lease:
 * whichever stream of the job hears of it first records it, and it stays true
 * whoever owns the row.
 */
export async function markSendWritten(jobId: string): Promise<void> {
  await db.transaction('rw', db.outbox, db.drafts, async () => {
    const row = await db.outbox
      .filter((entry) => entry.jobId === jobId && entry.actionType === 'send')
      .first();
    if (!row || row.written) return;
    await db.outbox.put({ ...row, written: true, updatedAt: Date.now() });
    await dropSentTextWithin(row);
  });
}

/**
 * Take a written message out of its chat's saved draft, keeping text typed
 * after it. Part of the transaction that records the message as written, so it
 * happens once and needs no window that watched the send (a reload may be under
 * way).
 */
async function dropSentTextWithin(row: OutboxRow): Promise<void> {
  const text = row.payload?.text;
  if (!row.fromDraft || !row.chatId || typeof text !== 'string' || text === '') return;
  const key = `chat:${row.chatId}`;
  const draft = await db.drafts.get(key);
  if (!draft) return;
  const rest = unsentSuffix(draft.text, text);
  if (rest === null) return;
  if (rest === '') await db.drafts.delete(key);
  else await db.drafts.put({ ...draft, text: rest, updatedAt: Date.now() });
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

interface LeaseHeartbeat {
  readonly signal: AbortSignal;
  readonly error: LeaseLostError | null;
  /** Record lease loss (idempotent): stop heartbeat and abort execution. */
  lose(message?: string): LeaseLostError;
  renew(): Promise<boolean>;
  stop(): void;
}

function startLeaseHeartbeat(
  seq: number,
  leaseToken: string,
  leaseTtlMs: number,
  nowFn: () => number,
  messageKey: string,
  shutdownSignal?: AbortSignal,
): LeaseHeartbeat {
  const controller = new AbortController();
  let lost: LeaseLostError | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let pending: Promise<boolean> | null = null;

  const stop = (): void => {
    stopped = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    shutdownSignal?.removeEventListener('abort', onShutdown);
  };
  const onShutdown = (): void => {
    stop();
    if (!controller.signal.aborted) controller.abort();
  };
  const lose = (message = `Outbox lease lost for "${messageKey}"`): LeaseLostError => {
    if (lost) return lost;
    lost = new LeaseLostError(message);
    stop();
    if (!controller.signal.aborted) controller.abort();
    return lost;
  };
  const renew = (): Promise<boolean> => {
    if (lost || stopped || shutdownSignal?.aborted) return Promise.resolve(false);
    if (pending) return pending;
    pending = (async () => {
      try {
        const ok = await renewOutboxLease(seq, leaseToken, nowFn());
        if (!ok && !stopped && !shutdownSignal?.aborted) {
          lose(`Outbox lease lost during renewal for "${messageKey}"`);
        }
        return ok;
      } catch {
        if (!stopped && !shutdownSignal?.aborted) {
          lose(`Outbox lease renewal failed for "${messageKey}"`);
        }
        return false;
      } finally {
        pending = null;
      }
    })();
    return pending;
  };

  if (leaseTtlMs > 0) {
    const intervalMs = Math.max(1, Math.floor(leaseTtlMs / 3));
    timer = setInterval(() => {
      void renew();
    }, intervalMs);
  }
  if (shutdownSignal) {
    if (shutdownSignal.aborted) onShutdown();
    else shutdownSignal.addEventListener('abort', onShutdown, { once: true });
  }
  return {
    get signal() {
      return controller.signal;
    },
    get error() {
      return lost;
    },
    lose,
    renew,
    stop,
  };
}

async function reportLeaseLost(
  claimedRow: OutboxRow,
  error: LeaseLostError,
  executor: OutboxExecutor,
  counts: DrainResult,
): Promise<void> {
  counts.leaseLost++;
  await executor.onLeaseLost?.({ row: claimedRow, error });
}

async function executeClaimedRow(
  claimedRow: OutboxRow,
  executor: OutboxExecutor,
  counts: DrainResult,
  shutdownSignal?: AbortSignal,
): Promise<void> {
  const seq = claimedRow.seq;
  const leaseToken = claimedRow.leaseToken;
  if (seq === undefined || leaseToken === undefined) return;
  const nowFn = (): number => executor.now?.() ?? Date.now();
  const leaseTtlMs = executor.leaseTtlMs ?? LEASE_TTL_MS;
  const lease = startLeaseHeartbeat(
    seq,
    leaseToken,
    leaseTtlMs,
    nowFn,
    claimedRow.messageKey,
    shutdownSignal,
  );
  const abortedByShutdown = (): boolean => shutdownSignal?.aborted === true;
  const updateOwned = async (
    update: (current: OutboxRow) => OutboxRow,
  ): Promise<OutboxRow> => {
    if (lease.error) throw lease.error;
    const updated = await updateClaimedRow(seq, leaseToken, update);
    if (!updated) {
      throw lease.lose(`Outbox lease lost while updating "${claimedRow.messageKey}"`);
    }
    return updated;
  };
  const ctx: OutboxExecutionContext = {
    leaseToken,
    signal: lease.signal,
    renewLease: () => lease.renew(),
    setJobId: async (jobId: string) => {
      await updateOwned((current) => ({
        ...current,
        jobId,
        updatedAt: nowFn(),
      }));
    },
    markReached: async () => {
      await updateOwned((current) => ({ ...current, reached: true, updatedAt: nowFn() }));
    },
    setActionId: async (actionId: string) => {
      await updateOwned((current) => ({
        ...current,
        actionId,
        updatedAt: nowFn(),
      }));
    },
    setLastEventId: async (lastEventId: number) => {
      await updateOwned((current) => ({
        ...current,
        lastEventId,
        updatedAt: nowFn(),
      }));
    },
  };
  const sentBodyVersion = claimedRow.bodyVersion ?? 1;

  try {
    let result: unknown;
    try {
      const outcome = await executor.execute(claimedRow, ctx);
      result = outcome.result;
    } catch (err) {
      if (abortedByShutdown()) {
        lease.stop();
        return;
      }
      if (lease.error || err instanceof LeaseLostError) {
        await reportLeaseLost(
          claimedRow,
          lease.error ?? (err as LeaseLostError),
          executor,
          counts,
        );
        return;
      }
      await handleExecutionError(claimedRow, err, executor, ctx, counts, lease, shutdownSignal);
      return;
    }

    if (abortedByShutdown()) {
      lease.stop();
      return;
    }
    if (lease.error) {
      await reportLeaseLost(claimedRow, lease.error, executor, counts);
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
      const error =
        lease.error ?? lease.lose(`Outbox lease lost before settling "${claimedRow.messageKey}"`);
      await reportLeaseLost(claimedRow, error, executor, counts);
      return;
    }
    lease.stop();
    if (settled.state === 'pending') {
      counts.requeued++;
      await executor.onSettled?.({ row: settled, outcome: 'requeued', result });
    } else {
      counts.done++;
      await executor.onSettled?.({ row: settled, outcome: 'done', result });
    }
  } finally {
    lease.stop();
  }
}

async function handleExecutionError(
  claimedRow: OutboxRow,
  err: unknown,
  executor: OutboxExecutor,
  ctx: OutboxExecutionContext,
  counts: DrainResult,
  lease: LeaseHeartbeat,
  shutdownSignal?: AbortSignal,
): Promise<void> {
  const seq = claimedRow.seq;
  const leaseToken = claimedRow.leaseToken;
  if (seq === undefined || leaseToken === undefined) return;
  if (shutdownSignal?.aborted) {
    lease.stop();
    return;
  }
  const nowFn = (): number => executor.now?.() ?? Date.now();
  const rng = executor.rng ?? Math.random;
  if (err instanceof LeaseLostError) {
    await reportLeaseLost(claimedRow, lease.error ?? err, executor, counts);
    return;
  }
  const classified = classifyError(err);
  const { error } = classified;

  const fresh = await db.outbox.get(seq);
  if (shutdownSignal?.aborted) {
    lease.stop();
    return;
  }
  if (!fresh || fresh.state !== 'inflight' || fresh.leaseToken !== leaseToken) {
    const lostError =
      lease.error ??
      lease.lose(`Outbox lease lost before recording failure "${claimedRow.messageKey}"`);
    await reportLeaseLost(claimedRow, lostError, executor, counts);
    return;
  }
  const reportLostUpdate = async (): Promise<void> => {
    const lostError =
      lease.error ?? lease.lose(`Outbox lease lost while settling "${claimedRow.messageKey}"`);
    await reportLeaseLost(claimedRow, lostError, executor, counts);
  };

  // Session expiry/logout pauses dispatch: return the row to pending without
  // consuming an attempt or failing it permanently.
  if (error.status === 401 || executor.isPaused?.()) {
    if (lease.error) {
      await reportLeaseLost(claimedRow, lease.error, executor, counts);
      return;
    }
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
      lease.stop();
      counts.requeued++;
      await executor.onSettled?.({ row: updated, outcome: 'requeued' });
    } else {
      await reportLostUpdate();
    }
    return;
  }

  const isUiStateIntent =
    fresh.intentKind === 'uistate-patch' || fresh.intentKind === 'uistate-put';
  const isUiStateConflict =
    isUiStateIntent &&
    error.status === 409 &&
    (error.code === 'ui_state_conflict' || error.code === 'conflict');
  const conflictAttemptsUsed = fresh.conflictAttempts ?? 0;

  if (
    isUiStateConflict &&
    executor.onConflict &&
    conflictAttemptsUsed < MAX_UI_STATE_CONFLICT_RETRIES
  ) {
    const conflictBodyVersion = fresh.bodyVersion ?? 1;
    let resolution: ConflictResolution;
    try {
      resolution = await executor.onConflict(fresh, error, ctx);
    } catch (conflictErr) {
      // The current row could not be read: that failure decides when to retry.
      const { error: readError } = classifyError(conflictErr);
      if (readError.status === 409) throw conflictErr;
      await handleExecutionError(claimedRow, conflictErr, executor, ctx, counts, lease, shutdownSignal);
      return;
    }
    if (lease.error) {
      await reportLeaseLost(claimedRow, lease.error, executor, counts);
      return;
    }
    if (resolution.retry) {
      const now = nowFn();
      const updated = await updateClaimedRow(seq, leaseToken, (current) => {
        const bodyChanged = (current.bodyVersion ?? 1) !== conflictBodyVersion;
        if (bodyChanged) {
          // A local write composed new intent inputs while the conflict was
          // resolving: requeue the latest body/metadata untouched.
          return {
            ...current,
            state: 'pending',
            retryAt: undefined,
            leaseToken: undefined,
            leaseAt: undefined,
            updatedAt: now,
          };
        }
        return {
          ...current,
          intentKind: resolution.intentKind ?? current.intentKind,
          body: resolution.body ?? current.body,
          sourcePatch:
            resolution.sourcePatch === null
              ? undefined
              : resolution.sourcePatch ?? current.sourcePatch,
          bodyVersion: (current.bodyVersion ?? 1) + 1,
          state: 'pending',
          conflictAttempts:
            resolution.conflictAttempts ?? conflictAttemptsUsed + 1,
          error: error.toShape(),
          retryAt: undefined,
          leaseToken: undefined,
          leaseAt: undefined,
          updatedAt: now,
        };
      });
      if (updated) {
        lease.stop();
        counts.requeued++;
        await executor.onSettled?.({ row: updated, outcome: 'requeued' });
      } else {
        await reportLostUpdate();
      }
      return;
    }
    // Conflict retry exhausted: fall through to permanent failure.
  }

  if (error.retryable) {
    if (lease.error) {
      await reportLeaseLost(claimedRow, lease.error, executor, counts);
      return;
    }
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
      lease.stop();
      counts.retried++;
      await executor.onSettled?.({ row: updated, outcome: 'retry' });
    } else {
      await reportLostUpdate();
    }
    return;
  }

  if (lease.error) {
    await reportLeaseLost(claimedRow, lease.error, executor, counts);
    return;
  }
  const now = nowFn();
  const updated = await updateClaimedRow(seq, leaseToken, (current) => {
    // The server refused what was sent; what was written since goes to it now.
    const rewritten = (current.bodyVersion ?? 1) !== (claimedRow.bodyVersion ?? 1);
    return {
      ...current,
      state: rewritten ? 'pending' : 'failed',
      error: rewritten ? undefined : classified.shape,
      retryAt: undefined,
      leaseToken: undefined,
      leaseAt: undefined,
      updatedAt: now,
    };
  });
  if (updated?.state === 'pending') {
    lease.stop();
    counts.requeued++;
    await executor.onSettled?.({ row: updated, outcome: 'requeued' });
  } else if (updated) {
    lease.stop();
    counts.failed++;
    await executor.onSettled?.({ row: updated, outcome: 'failed' });
  } else {
    await reportLostUpdate();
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
  const shutdownSignal = options.signal;
  const counts: DrainResult = {
    claimed: 0,
    done: 0,
    retried: 0,
    failed: 0,
    requeued: 0,
    leaseLost: 0,
  };
  const maxRounds = options.maxRounds ?? 50;
  const nowFn = (): number => executor.now?.() ?? Date.now();
  for (let round = 0; round < maxRounds; round++) {
    if (executor.isPaused?.() || shutdownSignal?.aborted) break;
    await pruneDone(nowFn(), executor.retentionMs);
    if (shutdownSignal?.aborted) break;
    const claimed = await claimOutboxRows({
      now: nowFn(),
      leaseTtlMs: executor.leaseTtlMs,
      activeTokens,
      newLeaseToken: () => makeLeaseToken(nowFn()),
    });
    for (const row of claimed) if (row.leaseToken) activeTokens.add(row.leaseToken);
    options.onClaimed?.();
    if (claimed.length === 0) break;
    if (shutdownSignal?.aborted) break;
    counts.claimed += claimed.length;
    const leaseLostBefore = counts.leaseLost;
    await Promise.all(
      claimed.map(async (row) => {
        try {
          await executeClaimedRow(row, executor, counts, shutdownSignal);
        } finally {
          if (row.leaseToken) activeTokens.delete(row.leaseToken);
          options.onRowEnd?.();
        }
      }),
    );
    if (shutdownSignal?.aborted) break;
    // Losing a lease hands the row to another owner; do not re-claim it in this
    // drain pass. A later scheduled drain resumes from the current state.
    if (counts.leaseLost > leaseLostBefore) break;
    if (executor.isPaused?.()) break;
  }
  return counts;
}

/**
 * Requeue a failed row (clears attempts/error, keeps its seq order). A send the
 * server already ran to a pre-start failure gets a new key: the old one would
 * only replay the recorded failure.
 */
export async function retryFailed(seq: number): Promise<boolean> {
  return db.transaction('rw', db.outbox, async () => {
    const row = await db.outbox.get(seq);
    if (!row || row.state !== 'failed') return false;
    const usedUp = row.actionType === 'send' && !row.written && row.lastEventId !== undefined;
    await db.outbox.put({
      ...row,
      ...(usedUp
        ? {
            messageKey: prefixedId('action:send'),
            jobId: undefined,
            actionId: undefined,
            lastEventId: undefined,
            reached: undefined,
          }
        : {}),
      state: 'pending',
      attempts: 0,
      conflictAttempts: 0,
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

/** Remove an action that was never sent. False: the server may know it. */
export async function withdrawUnsent(messageKey: string): Promise<boolean> {
  return db.transaction('rw', db.outbox, async () => {
    const row = await db.outbox.where('messageKey').equals(messageKey).first();
    if (!row || row.state !== 'pending' || row.dispatched) return false;
    await db.outbox.delete(row.seq!);
    return true;
  });
}

/** Whether the draft still holds the sent text, alone or with more typed after it. */
function draftHolds(draft: string, text: string): boolean {
  const start = draft.trimStart();
  return start.startsWith(text) && /^(\s|$)/.test(start.slice(text.length));
}

/** A draft with `text` after what is already written there, unless it holds it. */
export function joinDraft(draft: string, text: string): string {
  if (draftHolds(draft, text)) return draft;
  return draft.trim() === '' ? text : `${draft.trimEnd()}\n\n${text}`;
}

/**
 * Empty the queue after the server's data was replaced by a restore, inside the
 * caller's transaction (`db.outbox`, `db.drafts`). A message still on its way
 * goes to its chat's draft, after any text already there; every other action
 * was meant for the replaced data and is dropped.
 */
export async function withdrawQueueWithin(): Promise<void> {
  const rows = await db.outbox.orderBy('seq').toArray();
  for (const row of rows) {
    const text = row.payload?.text;
    // A failed row with a written message is a failed reply.
    const delivered = row.state === 'done' || (row.state === 'failed' && row.written);
    if (row.actionType !== 'send' || delivered || !row.chatId) continue;
    if (typeof text !== 'string' || text.trim() === '') continue;
    const key = `chat:${row.chatId}`;
    const draft = (await db.drafts.get(key))?.text ?? '';
    await db.drafts.put({
      key,
      chatId: row.chatId,
      text: joinDraft(draft, text),
      updatedAt: Date.now(),
      unsent: true,
    });
  }
  await db.outbox.clear();
}

export type { ApiErrorShape };
