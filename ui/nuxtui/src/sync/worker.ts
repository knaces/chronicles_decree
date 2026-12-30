import { liveQuery } from 'dexie';
import type { Subscription } from 'dexie';
import type {
  Account,
  AccountResponse,
  AuthStatusResponse,
  CapabilitiesResponse,
} from '../contracts/wire.generated';
import { routePath } from '../contracts/endpoints';
import { errorMessage } from '../shared/errors';
import { isTextAction, isTextJobKind, jobKindFor } from '../shared/jobs';
import { LOST_REPLY, lostReplyRetry, sendWasWritten } from './lost-reply';
import { INACTIVE_AFTER_MS } from '../shared/page-visibility';
import {
  META_ACCOUNT,
  META_AUTH_STATUS,
  META_CAPABILITIES,
  META_SYNC_STATUS,
  META_UI_STATE_CURSOR,
  META_UI_STATE_HYDRATED,
  META_LAST_ACTIVE,
  META_LAST_BOOT_ERROR,
  META_LAST_VIEWED,
  META_MIRROR_SESSION,
  META_RESTORE_ID,
  META_BROWSER_ID,
  META_KEPT_DRAFTS_DUE,
  META_WORKER_HEARTBEAT,
  clearAllTables,
  closeDatabases,
  db,
  deleteMeta,
  getMeta,
  isLiveJobState,
  jobChatKey,
  jobCursorKey,
  jobMembersKey,
  setMeta,
} from './db';
import type { RowDoc } from './db';
import {
  clearOtherDatabases,
  forgetKeptDrafts,
  idleTime,
  keepDrafts,
  leftovers,
  restoreKeptDrafts,
  sendingCount,
} from './logout';
import {
  ApiError,
  ContractError,
  attachJobStream,
  errorFromShape,
  errorToShape,
  lastServerContactAt,
  onSessionExpired,
  requestByPath,
  requestRoute,
  startActionStreamByPath,
  subscribeUiStateFeed,
} from './transport';
import { LeaseLostError, drainOutbox, isSaveRow, markSendWritten, reclaimAllInflight } from './outbox';
import type {
  OutboxExecutionContext,
  OutboxExecutor,
  OutboxRow,
} from './outbox';
import {
  StreamProtocolError,
  StreamSession,
  messageWritten,
  parseStreamFrame,
} from './streams';
import type { ApplyStreamResult, FollowUpAction, StreamEvent, StreamTerminal } from './streams';
import {
  convergeUiStateSettled,
  processUiStateFeedFrame,
  readUiState,
  resolveUiStateConflictRow,
} from './ui-state';
import { removeChatLocal, rereadOlderRows, resetLocalMirror, resyncChat } from './resync';
import { idleLimitMs } from '../shared/idle';
import { prefixedId } from '../shared/ids';
import {
  createRetryableBoot,
  shouldReconcileChatOnJob,
  toCloneSafe,
} from './worker-core';
import type { JobReconcileInfo } from './worker-core';
import { createRpcMethods, refreshExtensions } from './rpc-methods';
import type { WorkerContext } from './rpc-methods';
import { BOOTING_SYNC_STATUS, WORKER_NAME } from './worker-rpc';
import {
  HEARTBEAT_INTERVAL_MS,
  SERVER_CHECK_TIMEOUT_MS,
  parseWorkerHeartbeat,
} from './worker-heartbeat';
import {
  BOOT_FETCH_TIMEOUT_MS,
  BOOT_HARD_TIMEOUT_MS,
  BOOT_TIMEOUT_MS,
  DB_OPEN_TIMEOUT_MS,
  LivenessError,
  bootTimeoutError,
  runWithDeadline,
  workerUnavailableError,
} from './worker-liveness';
import type {
  LogoutReason,
  LogoutResult,
  RpcRequest,
  RpcResponse,
  StatusPushMessage,
  SyncState,
  SyncStatus,
  TabToWorkerMessage,
  WorkerHelloMessage,
  WorkerToTabMessage,
} from './worker-rpc';
import type { ActionOwner, PartyNextResponse } from '../contracts/wire.generated';
import { createPartyConductor } from './party-conductor';

// SharedWorker host: one per origin owns transport, outbox drain, stream
// consumption, Zod validation and canonical Dexie writes. Tabs/popouts are
// peers over MessagePorts + the shared Dexie database.

const EXPECTED_API_MAJOR = '1';

export function isCompatibleApiVersion(version: string | number): boolean {
  const major = String(version).trim().split('.')[0];
  return major === EXPECTED_API_MAJOR;
}

const ports = new Set<MessagePort>();
const activeTokens = new Set<string>();
/** Epoch of this worker module instance (fresh on every worker (re)start). */
const WORKER_EPOCH = prefixedId('worker');
let bootSettled = false;
let bootAttemptSeq = 0;
let bootAbortController: AbortController | null = null;
let bootFailures = 0;
let bootRetryTimer: ReturnType<typeof setTimeout> | null = null;

// Terminal shutdown flag: no status/DB writes occur after it is set.
let workerClosed = false;
let shutdownPromise: Promise<void> | null = null;
/** Last contact recorded by the previous worker, so a restart is not an outage. */
let inheritedSyncAt = 0;
let beatRunning = false;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
const outboxShutdown = new AbortController();
const activeDrainPromises = new Set<Promise<void>>();
let feedTask: Promise<void> | null = null;
/** Server session this worker syncs in; '' until signed in. */
let sessionId = '';

// Pause state, owned here: windows only record when one was last visible.
let paused = false;
/** Only a visible window starts a worker, so starting counts as a view. */
let lastViewedAt = Date.now();
let lastBusyAt = 0;
let activeRequests = 0;
let viewedWatch: Subscription | null = null;

interface ActiveStreamTask {
  chatId: string | null;
  promise: Promise<undefined>;
}

const activeStreamAborts = new Map<AbortController, ActiveStreamTask>();
/** Active action-stream controllers aborted because their chat is being deleted. */
const deletedStreamAborts = new WeakSet<AbortController>();

let status: SyncStatus = { ...BOOTING_SYNC_STATUS, epoch: WORKER_EPOCH };

const boot = createRetryableBoot(runBootWithStatus, {
  timeoutMs: BOOT_HARD_TIMEOUT_MS,
  onTimeout: handleBootHardTimeout,
});

/** Post one message to a still-attached port; failed/removed ports are dropped. */
function sendToPort(port: MessagePort, message: WorkerToTabMessage): boolean {
  if (!ports.has(port)) return false;
  try {
    port.postMessage(message);
    return true;
  } catch {
    removePort(port);
    return false;
  }
}

/** Detach a port from the broadcast set and close the worker-side handle. */
function removePort(port: MessagePort): void {
  ports.delete(port);
  port.onmessage = null;
  port.onmessageerror = null;
  try {
    port.close();
  } catch {
    // Port already closed.
  }
}

function broadcast(message: StatusPushMessage): void {
  for (const port of [...ports]) sendToPort(port, message);
}

/** Bounded set so a local delete plus its scope_removed echo announces once. */
const announcedDeletedChats = new Set<string>();

function broadcastChatDeleted(chatId: string): void {
  if (!chatId || announcedDeletedChats.has(chatId)) return;
  announcedDeletedChats.add(chatId);
  if (announcedDeletedChats.size > 256) {
    const oldest = announcedDeletedChats.values().next().value;
    if (oldest !== undefined) announcedDeletedChats.delete(oldest);
  }
  for (const port of [...ports]) sendToPort(port, { kind: 'chat-deleted', chatId });
}

function chatIdFromScope(scope: string): string | null {
  if (!scope.startsWith('chat:')) return null;
  const id = scope.slice('chat:'.length);
  return id.length > 0 ? id : null;
}

async function setStatus(patch: Partial<SyncStatus>): Promise<SyncStatus> {
  if (workerClosed) return status;
  status = { ...status, ...patch, updatedAt: Date.now() };
  try {
    await setMeta(META_SYNC_STATUS, status);
  } catch {
    // The local mirror can be unavailable (e.g. Dexie open blocked/failed);
    // the in-memory status + port broadcast stay authoritative so tabs still
    // observe the error status instead of a rejected boot handshake.
  }
  if (workerClosed) return status;
  broadcast({ kind: 'status', status });
  return status;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function linkAbort(signal: AbortSignal | undefined, controller: AbortController): () => void {
  if (!signal) return () => undefined;
  if (signal.aborted) {
    controller.abort();
    return () => undefined;
  }
  const onAbort = (): void => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

function actionLeaseLostError(): LeaseLostError {
  return new LeaseLostError('Outbox lease lost during action stream');
}

/** Race a shared task promise against an abort signal without cancelling the task. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(actionLeaseLostError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(actionLeaseLostError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function networkLossError(message: string): ApiError {
  return new ApiError({
    status: 0,
    code: 'network',
    message,
    retryable: true,
    network: true,
  });
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// --- UI-state feed manager --------------------------------------------------

let feedAbort: AbortController | null = null;
let feedRunning = false;

function stopFeed(): void {
  feedAbort?.abort();
  feedAbort = null;
  feedRunning = false;
}

function startFeed(): void {
  if (workerClosed || feedRunning || status.state !== 'authenticated') return;
  const controller = new AbortController();
  feedAbort = controller;
  feedRunning = true;
  const run = async (): Promise<void> => {
    let backoff = 500;
    while (!controller.signal.aborted && !workerClosed) {
      let streamBroken = false;
      try {
        const cursor = await getMeta<number>(META_UI_STATE_CURSOR);
        if (controller.signal.aborted || workerClosed) break;
        const conn = await subscribeUiStateFeed(
          cursor !== undefined && cursor > 0 ? cursor : undefined,
          controller.signal,
        );
        try {
          for await (const frame of conn.frames) {
            if (controller.signal.aborted || workerClosed) break;
            const result = await processUiStateFeedFrame(frame);
            if (controller.signal.aborted || workerClosed) break;
            if (result.scopeRemoved) {
              await handleChatScopeRemoved(result.scopeRemoved);
            }
          }
        } finally {
          conn.abort();
        }
        backoff = 500;
      } catch (err) {
        if (controller.signal.aborted || workerClosed) break;
        streamBroken = true;
        await setStatus({
          online: err instanceof ApiError ? !err.network : status.online,
          error: errorToShape(err),
        });
        if (err instanceof ContractError) {
          try {
            await readUiState({ replace: true });
          } catch (readErr) {
            await setStatus({
              online: readErr instanceof ApiError ? !readErr.network : status.online,
              error: errorToShape(readErr),
            });
          }
        }
        if (err instanceof ApiError && err.status === 401) break;
      }
      if (controller.signal.aborted || workerClosed) break;
      if (!streamBroken) backoff = 500;
      await abortableDelay(backoff, controller.signal);
      backoff = Math.min(backoff * 2, 15_000);
    }
  };
  let task: Promise<void>;
  task = run().finally(() => {
    if (feedAbort === controller) {
      feedAbort = null;
      feedRunning = false;
    }
    if (feedTask === task) feedTask = null;
  });
  feedTask = task;
}

// --- Job stream tasks -------------------------------------------------------

type JobTaskResult =
  | { kind: 'terminal'; terminal: StreamTerminal }
  | { kind: 'lost'; error: ApiError }
  | { kind: 'error'; error: unknown }
  | { kind: 'aborted' };

interface JobTask {
  promise: Promise<JobTaskResult>;
  controller: AbortController;
  chatId: string | null;
  loop: boolean;
}

const jobTasks = new Map<string, JobTask>();

async function resolveJobChatId(jobId: string): Promise<string | null> {
  const job = await db.jobs.get(jobId);
  if (job?.chatId) return job.chatId;
  const liveDoc = await db.live.get(jobId);
  if (liveDoc?.chatId) return liveDoc.chatId;
  return (await getMeta<string>(jobChatKey(jobId))) ?? null;
}

async function cleanupLiveForJob(jobId: string): Promise<void> {
  await db.transaction('rw', [db.live, db.meta], async () => {
    await db.live.delete(jobId);
    await db.meta.delete(jobCursorKey(jobId));
    await db.meta.delete(jobChatKey(jobId));
  });
}

const chatRows = (chatId: string): Promise<RowDoc[]> =>
  db.rows.where('[chatId+position]').between([chatId, -Infinity], [chatId, Infinity]).toArray();

/** The server stopped while it worked on this job. Leaves a note and how to go on. */
async function handleJobLost(
  jobId: string,
  chatId: string | null,
  error: ApiError,
): Promise<void> {
  if (chatId) await resyncChat(chatId);
  const members = (await getMeta<string[]>(jobMembersKey(jobId))) ?? [];
  const rows = chatId ? await chatRows(chatId) : [];
  const now = Date.now();
  await db.transaction('rw', [db.live, db.jobs, db.meta, db.outbox], async () => {
    await db.live.delete(jobId);
    await db.meta.delete(jobCursorKey(jobId));
    await db.meta.delete(jobChatKey(jobId));
    await db.meta.delete(jobMembersKey(jobId));
    const action = await db.outbox.filter((row) => row.jobId === jobId).first();
    const job = await db.jobs.get(jobId);
    const text = chatId !== null && isTextAction(action?.actionType);
    if (!job && !text) return;
    await db.jobs.put({
      // The snapshot dropped the job; the note needs it.
      ...(job ?? {
        id: jobId,
        action_id: action?.actionId ?? '',
        kind: jobKindFor(action?.actionType ?? '', action?.payload),
        priority: 0,
        owner: { kind: 'chat', id: chatId ?? '' },
        chatId,
        chat_id: chatId ?? undefined,
        created_at: action?.createdAt ?? now,
      }),
      state: 'error',
      error: text || (job && isTextJobKind(job.kind)) ? LOST_REPLY : error.message,
      code: 'job_lost',
      // Found once: a second look no longer knows the members.
      retry: job?.retry ?? (text && action ? lostReplyRetry(action, jobId, rows, members) : null),
      updated_at: now,
      localUpdatedAt: now,
      finished_at: now,
    });
  });
}

function isJobLostError(err: unknown): err is ApiError {
  return err instanceof ApiError && (err.code === 'job_lost' || err.status === 410);
}

async function attachStreamOnce(
  jobId: string,
  chatId: string | null,
  signal: AbortSignal,
): Promise<StreamTerminal> {
  const metaCursor = await getMeta<number>(jobCursorKey(jobId));
  const live = await db.live.get(jobId);
  const job = await db.jobs.get(jobId);
  const cursor = metaCursor ?? live?.cursors.job;
  const conn = await attachJobStream(
    jobId,
    cursor !== undefined && cursor > 0 ? cursor : undefined,
    signal,
  );
  let session: StreamSession | null = null;
  try {
    session = await StreamSession.open({
      jobId,
      chatId: chatId ?? job?.chatId ?? live?.chatId ?? null,
      kind: job?.kind ?? live?.kind,
      owner: job?.owner ?? live?.owner,
    });
    for await (const frame of conn.frames) {
      if (signal.aborted) throw networkLossError('Job stream detached');
      const parsed = parseStreamFrame(frame);
      if (!parsed) continue;
      // Before the resume cursor moves past the event.
      if (messageWritten(parsed.event)) await markSendWritten(jobId);
      const result = await session.apply(parsed.event, parsed.seq);
      followActions(result, chatId);
      if (result.terminal) {
        await reconcileEndedJob(jobId, chatId);
        return result.terminal;
      }
    }
  } finally {
    conn.abort();
    session?.dispose();
  }
  throw networkLossError('Job stream ended before terminal event');
}

const followedActions = new Set<string>();

/** Watch the actions a job queued by itself, such as a picture for its reply. */
function followActions(result: ApplyStreamResult, chatId: string | null): void {
  for (const effect of result.effects) {
    if (effect.type !== 'follow-action' || !chatId || followedActions.has(effect.action.idempotency_key)) continue;
    followedActions.add(effect.action.idempotency_key);
    const { action } = effect;
    void followAction(chatId, action)
      .then((jobId) => (action.type === 'reword' && jobId ? jobTasks.get(jobId)?.promise : undefined))
      .catch((err: unknown) => setStatus({ error: errorToShape(err) }))
      .finally(() => {
        // Whatever became of it, nobody waits for other words any more.
        if (action.type === 'reword') void db.rows.update([chatId, String(action.payload.row_id)], { rewording: undefined });
      });
  }
}

/** Posting the action again replays it: its stream names the job once it runs. */
async function followAction(chatId: string, action: FollowUpAction): Promise<string | undefined> {
  const controller = new AbortController();
  const settled = createDeferred<undefined>();
  activeStreamAborts.set(controller, { chatId, promise: settled.promise });
  try {
    const submission = await startActionStreamByPath(
      routePath('chats.actions.submit', { id: chatId }),
      { type: action.type, payload: action.payload },
      action.idempotency_key,
      { signal: controller.signal },
    );
    if (submission.kind === 'accepted') {
      if (submission.action.job_id) startJobBackground(submission.action.job_id, chatId);
      return submission.action.job_id;
    }
    for await (const frame of submission.connection.frames) {
      const event = parseStreamFrame(frame)?.event;
      const jobId = event ? extractEventJobId(event) : null;
      if (!jobId) continue;
      startJobBackground(jobId, chatId);
      return jobId;
    }
    return undefined;
  } catch (err) {
    if (!controller.signal.aborted) throw err;
    return undefined;
  } finally {
    controller.abort();
    activeStreamAborts.delete(controller);
    settled.resolve(undefined);
  }
}

function unwrapTaskResult(result: JobTaskResult): StreamTerminal {
  if (result.kind === 'terminal') return result.terminal;
  if (result.kind === 'lost') throw result.error;
  if (result.kind === 'error') {
    if (result.error instanceof Error) throw result.error;
    throw new ApiError({
      status: 0,
      code: 'internal',
      message: String(result.error),
      retryable: false,
      network: false,
    });
  }
  throw networkLossError('Job stream aborted');
}

function startJobBackground(jobId: string, chatId?: string | null): void {
  if (workerClosed || jobTasks.has(jobId)) return;
  const controller = new AbortController();
  const task = {
    controller,
    chatId: chatId ?? null,
    loop: true,
  } as JobTask;
  const run = async (): Promise<JobTaskResult> => {
    let backoff = 500;
    const initialJob = await db.jobs.get(jobId);
    const initialChatId = chatId ?? initialJob?.chatId ?? (await db.live.get(jobId))?.chatId ?? null;
    if (task.chatId === null && initialChatId) task.chatId = initialChatId;
    maybeReconcileDestructiveJob(jobId, initialChatId, { kind: initialJob?.kind });
    let resolvedChatId =
      initialChatId ??
      (await db.jobs.get(jobId))?.chatId ??
      (await db.live.get(jobId))?.chatId ??
      null;
    if (task.chatId === null && resolvedChatId) task.chatId = resolvedChatId;
    while (!controller.signal.aborted && !workerClosed) {
      try {
        const terminal = await attachStreamOnce(jobId, resolvedChatId, controller.signal);
        return { kind: 'terminal', terminal };
      } catch (err) {
        if (controller.signal.aborted || workerClosed) return { kind: 'aborted' };
        if (isJobLostError(err)) {
          try {
            await handleJobLost(jobId, resolvedChatId, err);
          } catch (lostErr) {
            await setStatus({ error: errorToShape(lostErr) });
          }
          return { kind: 'lost', error: err };
        }
        if (err instanceof StreamProtocolError) {
          if (resolvedChatId) {
            try {
              await resyncChat(resolvedChatId);
            } catch (resyncErr) {
              await setStatus({ error: errorToShape(resyncErr) });
            }
          }
          await cleanupLiveForJob(jobId);
          return { kind: 'error', error: err };
        }
        if (err instanceof ApiError && err.retryable) {
          await setStatus({
            online: err.network ? false : status.online,
            error: err.toShape(),
          });
          await abortableDelay(backoff, controller.signal);
          backoff = Math.min(backoff * 2, 15_000);
          continue;
        }
        if (err instanceof ApiError) {
          const job = await db.jobs.get(jobId);
          if (job) {
            await db.jobs.put({
              ...job,
              state: 'error',
              error: err.message,
              code: err.code,
              localUpdatedAt: Date.now(),
            });
          }
          await cleanupLiveForJob(jobId);
          return { kind: 'error', error: err };
        }
        return { kind: 'error', error: err };
      }
    }
    return { kind: 'aborted' };
  };
  const promise = run().finally(() => {
    if (jobTasks.get(jobId) === task) jobTasks.delete(jobId);
  });
  task.promise = promise;
  jobTasks.set(jobId, task);
}

async function attachOnceForOutbox(
  jobId: string,
  chatId: string | null,
  signal: AbortSignal,
): Promise<StreamTerminal> {
  const existing = jobTasks.get(jobId);
  if (existing) {
    if (existing.chatId === null && chatId) existing.chatId = chatId;
    const result = await abortable(existing.promise, signal);
    return unwrapTaskResult(result);
  }
  const controller = new AbortController();
  const unlink = linkAbort(signal, controller);
  const task = { controller, chatId, loop: false } as JobTask;
  const run = async (): Promise<JobTaskResult> => {
    try {
      const terminal = await attachStreamOnce(jobId, chatId, controller.signal);
      return { kind: 'terminal', terminal };
    } catch (err) {
      if (controller.signal.aborted) return { kind: 'aborted' };
      if (isJobLostError(err)) {
        return { kind: 'lost', error: err };
      }
      return { kind: 'error', error: err };
    }
  };
  const promise = run().finally(() => {
    unlink();
    if (jobTasks.get(jobId) === task) jobTasks.delete(jobId);
  });
  task.promise = promise;
  jobTasks.set(jobId, task);
  const result = await promise;
  return unwrapTaskResult(result);
}

/** Follow a job to its end. One the server lost ends like a failed one: nothing waits behind it. */
async function attachedResult(
  jobId: string,
  chatId: string | null,
  signal: AbortSignal,
): Promise<TerminalResult> {
  try {
    return terminalResult(await attachOnceForOutbox(jobId, chatId, signal));
  } catch (err) {
    if (!isJobLostError(err)) throw err;
    await handleJobLost(jobId, chatId, err);
    return terminalResult({ kind: 'error', jobId, error: LOST_REPLY, code: 'job_lost' });
  }
}

function stopAllJobTasks(): void {
  for (const task of jobTasks.values()) task.controller.abort();
  jobTasks.clear();
  for (const controller of activeStreamAborts.keys()) controller.abort();
  activeStreamAborts.clear();
}

/**
 * Stop every background job task and action-stream controller owned by one
 * chat, awaiting settlement so in-flight stream persistence finishes before
 * the caller removes local chat rows. Prunes the chat's reconciled-job keys;
 * idempotent when the chat has no active tasks.
 */
async function stopChatJobs(chatId: string): Promise<void> {
  for (const [key, mappedChatId] of reconciledJobs) {
    if (mappedChatId === chatId) reconciledJobs.delete(key);
  }
  const tasks: Array<[string, JobTask]> = [];
  for (const [jobId, task] of jobTasks) {
    if (task.chatId === chatId) tasks.push([jobId, task]);
  }
  const streams: Array<[AbortController, ActiveStreamTask]> = [];
  for (const [controller, entry] of activeStreamAborts) {
    if (entry.chatId !== chatId) continue;
    streams.push([controller, entry]);
    deletedStreamAborts.add(controller);
    controller.abort();
  }
  for (const [, task] of tasks) task.controller.abort();
  await Promise.allSettled([
    ...tasks.map(([, task]) => task.promise),
    ...streams.map(([, entry]) => entry.promise),
  ]);
  for (const [jobId, task] of tasks) {
    if (jobTasks.get(jobId) === task) jobTasks.delete(jobId);
  }
  for (const [controller] of streams) activeStreamAborts.delete(controller);
}

/** Record a non-fatal chat-delete cleanup failure without throwing. */
async function reportCleanupError(err: unknown): Promise<void> {
  try {
    await setStatus({ error: errorToShape(err) });
  } catch {
    // Status mirror write failed; the deletion outcome itself is unaffected.
  }
}

/**
 * Server delete consumer for chat-scoped UI-state `scope_removed` events:
 * stop worker job tasks/streams, clear the shared chat mirror idempotently,
 * and announce the deletion to every UI port. Local cleanup errors are
 * non-fatal (recorded in status) and never prevent remaining cleanup/broadcast.
 */
async function handleChatScopeRemoved(scope: string): Promise<void> {
  const chatId = chatIdFromScope(scope);
  if (!chatId || workerClosed) return;
  try {
    await stopChatJobs(chatId);
  } catch (err) {
    await reportCleanupError(err);
  }
  try {
    await removeChatLocal(chatId);
  } catch (err) {
    await reportCleanupError(err);
  }
  broadcastChatDeleted(chatId);
}

async function attachActiveJobs(): Promise<void> {
  if (workerClosed) return;
  const jobs = await db.jobs.filter((job) => isLiveJobState(job.state)).toArray();
  const activeIds = new Set(jobs.map((job) => job.id));
  for (const job of jobs) startJobBackground(job.id, job.chatId);
  const liveDocs = await db.live.toArray();
  for (const live of liveDocs) {
    if (!activeIds.has(live.jobId)) startJobBackground(live.jobId, live.chatId);
  }
}

// --- Outbox execution -------------------------------------------------------

function parseActionPath(path: string): {
  owner: ActionOwner;
  chatId: string | null;
} {
  const pathname = path.split('?')[0] ?? path;
  const chat = /^\/chats\/([^/]+)\/actions$/.exec(pathname);
  if (chat?.[1]) {
    const id = decodeURIComponent(chat[1]);
    return { owner: { kind: 'chat', id }, chatId: id };
  }
  const character = /^\/characters\/([^/]+)\/actions$/.exec(pathname);
  if (character?.[1]) {
    return {
      owner: { kind: 'character', id: decodeURIComponent(character[1]) },
      chatId: null,
    };
  }
  const universe = /^\/universes\/([^/]+)\/actions$/.exec(pathname);
  if (universe?.[1]) {
    return {
      owner: { kind: 'universe', id: decodeURIComponent(universe[1]) },
      chatId: null,
    };
  }
  if (pathname === '/guided/actions') {
    return { owner: { kind: 'guided', id: '' }, chatId: null };
  }
  return { owner: { kind: 'chat', id: '' }, chatId: null };
}

function extractEventJobId(event: StreamEvent): string | null {
  switch (event.event) {
    case 'start':
      return event.job_id;
    case 'snapshot':
      return event.job_id;
    case 'job_done':
    case 'cancelled':
      return event.job_id;
    case 'error':
      return event.job_id ?? null;
    default:
      return null;
  }
}

type TerminalResult = ReturnType<typeof terminalResult>;

function terminalResult(terminal: StreamTerminal) {
  return {
    jobId: terminal.jobId,
    kind: terminal.kind,
    outcome: terminal.outcome ?? null,
    error: terminal.error ?? null,
    code: terminal.code ?? null,
  };
}

function terminalFromEvent(event: StreamEvent, fallbackJobId: string): StreamTerminal | null {
  switch (event.event) {
    case 'job_done':
      return { kind: 'done', jobId: event.job_id || fallbackJobId, outcome: event.outcome };
    case 'cancelled':
      return { kind: 'cancelled', jobId: event.job_id || fallbackJobId };
    case 'error':
      return {
        kind: 'error',
        jobId: fallbackJobId,
        error: event.error,
        code: event.code,
        details: event.details,
      };
    default:
      return null;
  }
}

/** Settle a send that ended without writing its message: a stop is a result, a refusal an error. */
async function endUnsent(
  terminal: Pick<TerminalResult, 'kind' | 'jobId'> & Partial<TerminalResult>,
  seq: number | null,
  outboxCtx: OutboxExecutionContext,
): Promise<{ result: unknown }> {
  // The recorded seq marks the key as used up.
  await outboxCtx.setLastEventId(seq ?? 1);
  if (terminal.kind === 'cancelled') return { result: terminalResult({ kind: 'cancelled', jobId: terminal.jobId }) };
  throw new ApiError({
    status: 0,
    code: terminal.code ?? 'internal',
    message: terminal.error ?? 'The message was not sent.',
    retryable: false,
    network: false,
  });
}

/** Drop the mirror of a job that wrote no message: the row alone tells about it. */
async function forgetUnsentJob(jobId: string): Promise<void> {
  await cleanupLiveForJob(jobId);
  await db.jobs.delete(jobId);
}

async function executeStreamAction(
  row: OutboxRow,
  outboxCtx: OutboxExecutionContext,
): Promise<{ result?: unknown }> {
  if (!row.path) {
    throw new ContractError('params', 'Streaming action outbox row is missing path');
  }
  if (!row.actionType) {
    throw new ContractError('params', 'Streaming action outbox row is missing actionType');
  }
  if (outboxCtx.signal.aborted) throw actionLeaseLostError();
  const actionPath = row.path;
  const actionType = row.actionType;
  const jobKind = jobKindFor(actionType, row.payload);
  const route = parseActionPath(actionPath);
  let chatId = row.chatId ?? route.chatId ?? null;
  const controller = new AbortController();
  const unlinkAbort = linkAbort(outboxCtx.signal, controller);
  const streamSettled = createDeferred<undefined>();
  const streamEntry: ActiveStreamTask = { chatId, promise: streamSettled.promise };
  activeStreamAborts.set(controller, streamEntry);
  const adoptChatId = (resolved: string | null): void => {
    if (chatId !== null || resolved === null) return;
    chatId = resolved;
    streamEntry.chatId = resolved;
  };
  try {
    const isSend = actionType === 'send';
    // The action is asked again until its message is written: only its replay
    // still says so after the job is gone.
    if (row.jobId && (!isSend || row.written)) {
      if (chatId === null) adoptChatId(await resolveJobChatId(row.jobId));
      maybeReconcileDestructiveJob(row.messageKey, chatId, {
        actionType,
        kind: jobKind,
      });
      return { result: await attachedResult(row.jobId, chatId, controller.signal) };
    }
    const submission = await startActionStreamByPath(
      actionPath,
      { type: actionType, payload: row.payload ?? {} },
      row.messageKey,
      { lastEventId: row.lastEventId, signal: controller.signal },
    );
    // The server has the action now: release a Stop ordered behind it.
    if (outboxCtx.markReached) {
      await outboxCtx.markReached();
      kickDrain();
    }
    if (submission.kind === 'accepted') {
      const action = submission.action;
      if (action.id) await outboxCtx.setActionId(action.id);
      if (action.job_id) {
        await outboxCtx.setJobId(action.job_id);
        if (chatId === null) adoptChatId(await resolveJobChatId(action.job_id));
        maybeReconcileDestructiveJob(row.messageKey, chatId, {
          actionType,
        });
        const result = await attachedResult(action.job_id, chatId, controller.signal);
        if (isSend && result.kind !== 'done' && !(await db.outbox.get({ messageKey: row.messageKey }))?.written) {
          await forgetUnsentJob(action.job_id);
          return await endUnsent(result, null, outboxCtx);
        }
        return { result: { ...result, actionId: action.id } };
      }
      return { result: action };
    }
    const conn = submission.connection;
    const { owner } = route;
    let session: StreamSession | null = null;
    let task: JobTask | null = null;
    let jobId: string | null = null;
    let written = false;
    const deferred = createDeferred<JobTaskResult>();
    /**
     * From the first event that names the job, a wait notice included, this is
     * its only stream. One attached in the background (a chat opened meanwhile, a
     * reload) lets go; what it stored is applied again from here.
     */
    const follow = async (id: string): Promise<void> => {
      if (jobId === id) return;
      jobId = id;
      if (chatId === null) adoptChatId(await resolveJobChatId(id));
      const other = jobTasks.get(id);
      task = { promise: deferred.promise, controller, chatId, loop: false };
      jobTasks.set(id, task);
      other?.controller.abort();
      await other?.promise;
    };
    try {
      // Asked again during a wait, the server may stay silent for long.
      if (row.jobId) await follow(row.jobId);
      for await (const frame of conn.frames) {
        if (outboxCtx.signal.aborted) throw actionLeaseLostError();
        if (controller.signal.aborted) throw networkLossError('Action stream detached');
        const parsed = parseStreamFrame(frame);
        if (!parsed) continue;
        const event = parsed.event;
        if (event.event === 'start') {
          adoptChatId(event.chat_id ?? null);
          maybeReconcileDestructiveJob(row.messageKey, chatId, {
            operation: event.operation,
            actionType,
          });
        }
        const knownJobId = jobId;
        const eventJobId =
          event.event === 'throttled' ? (chatId ? event.job_id : null) : extractEventJobId(event);
        if (eventJobId) await follow(eventJobId);
        let wrote = isSend && !written && messageWritten(event);
        if (isSend && !written && (event.event === 'error' || event.event === 'cancelled')) {
          // The provider refused the request, or Stop came before the first
          // token: the server wrote no message, so the text stays the user's.
          return await endUnsent(
            event.event === 'error'
              ? { kind: 'error', jobId: jobId ?? '', error: event.error, code: event.code }
              : { kind: 'cancelled', jobId: event.job_id },
            parsed.seq,
            outboxCtx,
          );
        }
        if (isSend && !written && chatId && event.event === 'snapshot' && event.code === 'job_lost') {
          // The server stopped before it could record how the send ended; the
          // chat tells whether the message got into it.
          await resyncChat(chatId);
          if (!sendWasWritten(await chatRows(chatId), row.payload?.text)) {
            return await endUnsent(
              { kind: 'error', jobId: jobId ?? '', error: 'The server stopped before it took the message.', code: 'job_lost' },
              parsed.seq,
              outboxCtx,
            );
          }
          wrote = true;
        }
        if (!jobId) {
          const terminal = terminalFromEvent(event, '');
          if (terminal) {
            if (parsed.seq !== null) await outboxCtx.setLastEventId(parsed.seq);
            deferred.resolve({ kind: 'terminal', terminal });
            return { result: terminalResult(terminal) };
          }
          if (event.event === 'throttled' || event.event === 'snapshot') {
            // A wait that names no chat's job, or the terminal replay of a
            // job-less action (e.g. cancel): nothing to mirror.
            if (parsed.seq !== null) await outboxCtx.setLastEventId(parsed.seq);
            continue;
          }
          throw new StreamProtocolError(
            `Action stream event "${event.event}" arrived without a job id`,
          );
        }
        if (jobId !== knownJobId) await outboxCtx.setJobId(jobId);
        if (wrote) {
          written = true;
          await markSendWritten(jobId);
        }
        session ??= await StreamSession.open({
          jobId,
          chatId,
          operation: event.event === 'start' ? event.operation : null,
          kind: jobKind,
          owner,
          about: row.about,
        });
        if (outboxCtx.signal.aborted) throw actionLeaseLostError();
        const applied = await session.apply(event, parsed.seq);
        followActions(applied, chatId);
        if (parsed.seq !== null && event.event !== 'delta') {
          await outboxCtx.setLastEventId(parsed.seq);
        }
        if (applied.terminal) {
          if (applied.terminal.code === 'job_lost') {
            await handleJobLost(
              jobId,
              chatId,
              new ApiError({ status: 410, code: 'job_lost', message: applied.terminal.error ?? 'job lost' }),
            );
          }
          await reconcileEndedJob(jobId, chatId);
          deferred.resolve({ kind: 'terminal', terminal: applied.terminal });
          return { result: terminalResult(applied.terminal) };
        }
      }
      throw networkLossError('Action stream ended before terminal event');
    } catch (err) {
      if (task) deferred.resolve({ kind: 'error', error: err });
      if (err instanceof StreamProtocolError && chatId) {
        try {
          await resyncChat(chatId);
        } catch (resyncErr) {
          await setStatus({ error: errorToShape(resyncErr) });
        }
      }
      throw err;
    } finally {
      conn.abort();
      session?.dispose();
      if (jobId && isSend && !written) await forgetUnsentJob(jobId);
      if (task && jobId && jobTasks.get(jobId) === task) jobTasks.delete(jobId);
      // Whatever waits for this stream goes on, however it ended.
      deferred.resolve({ kind: 'aborted' });
    }
  } catch (err) {
    if (outboxCtx.signal.aborted) {
      throw actionLeaseLostError();
    }
    if (deletedStreamAborts.has(controller)) {
      // Chat deletion aborted this action stream: never retry or resync.
      throw new ApiError({
        status: 0,
        code: 'chat_deleted',
        message: 'Chat deleted during action stream',
        retryable: false,
        network: false,
      });
    }
    // A resync only detaches: the server goes on, so the row reattaches.
    if (controller.signal.aborted && (!(err instanceof ApiError) || err.code === 'aborted')) {
      throw networkLossError('Action stream detached');
    }
    throw err;
  } finally {
    unlinkAbort();
    activeStreamAborts.delete(controller);
    deletedStreamAborts.delete(controller);
    streamSettled.resolve(undefined);
  }
}

/** Tail of the serialized destructive-job reconciles per chat. */
const reconcileTails = new Map<string, Promise<void>>();

/** Reconcile keys already handled, mapped to their owning chat for pruning. */
const reconciledJobs = new Map<string, string>();

function rememberReconciledJob(key: string, chatId: string): void {
  if (reconciledJobs.has(key)) return;
  reconciledJobs.set(key, chatId);
  if (reconciledJobs.size > 256) {
    const oldest = reconciledJobs.keys().next().value;
    if (oldest !== undefined) reconciledJobs.delete(oldest);
  }
}

/** Diagnostics/tests: owning chat recorded for a reconcile key. */
function reconciledJobChat(key: string): string | undefined {
  return reconciledJobs.get(key);
}

/**
 * Reconcile a chat snapshot when a destructive regenerate/party job starts
 * (rows are removed server-side without deletion events). Triggered from the
 * worker job/outbox path rather than per-window Pinia watchers.
 */
function maybeReconcileDestructiveJob(
  key: string,
  chatId: string | null,
  info: JobReconcileInfo,
): void {
  if (workerClosed || !chatId || !shouldReconcileChatOnJob(info)) return;
  if (reconciledJobs.has(key)) return;
  rememberReconciledJob(key, chatId);
  // Serialized per chat: a slow job-start snapshot must not land after, and
  // overwrite, the job-end one.
  const run = (reconcileTails.get(chatId) ?? Promise.resolve())
    .then(async () => {
      if (workerClosed || reconciledJobs.get(key) !== chatId) return;
      await resyncChat(chatId);
    })
    .catch(async (err: unknown) => {
      await setStatus({ error: errorToShape(err) });
    })
    .finally(() => {
      if (reconcileTails.get(chatId) === run) reconcileTails.delete(chatId);
    });
  reconcileTails.set(chatId, run);
}

/**
 * Reconcile again once a destructive job is terminal: its deletions have no
 * events, and the snapshot taken at its start may predate them.
 */
async function reconcileEndedJob(jobId: string, chatId: string | null): Promise<void> {
  const job = await db.jobs.get(jobId);
  const owner = chatId ?? job?.chatId ?? null;
  maybeReconcileDestructiveJob(`${jobId}:end`, owner, { kind: job?.kind });
  // The reply's commands may have changed what the card stores.
  if (owner && !workerClosed) {
    void refreshExtensions(owner).catch((err: unknown) => setStatus({ error: errorToShape(err) }));
  }
}

const outboxExecutor: OutboxExecutor = {
  isPaused: () => workerClosed || outboxShutdown.signal.aborted || status.state !== 'authenticated',
  execute: async (row, execution) => {
    if (workerClosed || outboxShutdown.signal.aborted || status.state !== 'authenticated') {
      throw new ApiError({
        status: 401,
        code: 'unauthorized',
        message: 'Session expired; outbox paused',
        retryable: false,
      });
    }
    if (row.intentKind === 'action-stream') {
      return executeStreamAction(row, execution);
    }
    if (isSaveRow(row)) {
      return { result: await rpcMethods(row.actionType ?? '', row.payload, ctx) };
    }
    if (!row.path) {
      throw new ContractError('params', 'Outbox row is missing path');
    }
    const result = await requestByPath<unknown>({
      method: row.method ?? 'GET',
      path: row.path,
      body: row.body,
      headers: row.headers,
      idempotencyKey: row.messageKey,
      signal: execution.signal,
    });
    return { result };
  },
  onConflict: async (row, error) => resolveUiStateConflictRow(row, error),
  onSettled: async (event) => {
    await convergeUiStateSettled(event);
  },
  onLeaseLost: async (event) => {
    await setStatus({ error: event.error.toShape() });
  },
};

// --- Drain scheduling -------------------------------------------------------

/** A claim is running; at most one at a time. */
let claiming = false;
/** Something changed during the running claim: claim once more after it. */
let claimAgain = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimerAt = 0;

function clearDrainTimers(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  retryTimerAt = 0;
}

/**
 * Wake up for the next waiting retry. Rows already due at `claimedAt` were
 * passed over by that claim: their group is held, and what ends the hold claims
 * again.
 */
async function scheduleRetryTimer(claimedAt: number): Promise<void> {
  if (workerClosed || outboxShutdown.signal.aborted || status.state !== 'authenticated') return;
  const pending = await db.outbox
    .filter((row) => row.state === 'pending' && row.retryAt !== undefined)
    .toArray();
  if (workerClosed || outboxShutdown.signal.aborted || status.state !== 'authenticated') return;
  let earliest = Number.POSITIVE_INFINITY;
  for (const row of pending) {
    if (row.retryAt !== undefined && row.retryAt > claimedAt && row.retryAt < earliest) {
      earliest = row.retryAt;
    }
  }
  if (!Number.isFinite(earliest)) return;
  if (retryTimer !== null && retryTimerAt <= earliest) return;
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimerAt = earliest;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryTimerAt = 0;
    kickDrain();
  }, Math.max(0, earliest - Date.now()) + 10);
}

/**
 * Claim every ready row and start it. Rows run on their own: how long one
 * streams never delays a claim, and each row that ends claims again (the next
 * row of its group, or its own retry).
 */
function kickDrain(): void {
  if (workerClosed || outboxShutdown.signal.aborted || status.state !== 'authenticated') return;
  if (claiming) {
    claimAgain = true;
    return;
  }
  claiming = true;
  const claimedAt = Date.now();
  let claimed = false;
  const onClaimed = (): void => {
    if (claimed) return;
    claimed = true;
    claiming = false;
    if (claimAgain) {
      claimAgain = false;
      kickDrain();
      return;
    }
    void scheduleRetryTimer(claimedAt).catch((err: unknown) => {
      void setStatus({ error: errorToShape(err) });
    });
  };
  let pass: Promise<void>;
  pass = drainOutbox(outboxExecutor, {
    activeTokens,
    signal: outboxShutdown.signal,
    maxRounds: 1,
    onClaimed,
    onRowEnd: kickDrain,
  })
    .then(
      () => undefined,
      async (err: unknown) => {
        await setStatus({
          online: err instanceof ApiError ? !err.network : status.online,
          error: errorToShape(err),
        });
      },
    )
    .finally(() => {
      activeDrainPromises.delete(pass);
      // The claim itself failed or was skipped.
      onClaimed();
    });
  activeDrainPromises.add(pass);
}

// --- Heartbeat and shutdown -------------------------------------------------

/** Record that this worker lives and when the server last answered. */
async function writeHeartbeat(): Promise<void> {
  if (workerClosed) return;
  await setMeta(META_WORKER_HEARTBEAT, {
    instanceId: WORKER_EPOCH,
    lastActiveAt: Date.now(),
    lastSyncAt: Math.max(inheritedSyncAt, lastServerContactAt()),
    // Pages opened before the fixed worker name run a worker of their own. It
    // closes itself once it reads a live row of another instance in this form.
    protocol: 1,
    schemaVersion: 3,
    buildId: 'single-worker',
  });
}

function stopHeartbeatTimer(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeatTimer(): void {
  stopHeartbeatTimer();
  if (workerClosed || typeof setInterval !== 'function') return;
  heartbeatTimer = setInterval(() => {
    void syncBeat().catch(() => undefined);
  }, HEARTBEAT_INTERVAL_MS);
  const unref = (heartbeatTimer as { unref?: () => void }).unref;
  if (typeof unref === 'function') unref.call(heartbeatTimer);
}

/**
 * The session ended (update, log out, revoked): stop all work, close Dexie and
 * end this worker. Windows are told last; each reloads, and the first one back
 * starts a new worker from the server's current files. A log out also empties
 * the database, once nothing can write to it any more.
 */
function retire(reason?: LogoutReason): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  const loggedOut = reason ?? leaving ?? undefined;
  workerClosed = true;
  shutdownPromise = (async () => {
    const pending: Promise<unknown>[] = [...activeDrainPromises];
    if (feedTask) pending.push(feedTask);
    for (const task of jobTasks.values()) pending.push(task.promise);
    for (const entry of activeStreamAborts.values()) pending.push(entry.promise);
    stopWorkerRuntime();
    stopFeed();
    stopAllJobTasks();
    outboxShutdown.abort();
    await Promise.race([Promise.allSettled(pending), abortableDelay(5_000)]);
    if (loggedOut) {
      await clearAllTables([META_BROWSER_ID]).catch(() => undefined);
      await clearOtherDatabases();
    }
    closeDatabases();
    for (const port of [...ports]) {
      sendToPort(port, { kind: 'retired', ...(loggedOut && { loggedOut }) });
      removePort(port);
    }
    (globalThis as { close?: () => void }).close?.();
  })();
  return shutdownPromise;
}

// --- Logging out ------------------------------------------------------------

/** Set once the session is being ended, whatever notices the end first. */
let leaving: LogoutReason | null = null;

/** How long a log out waits for work on its way to the server. */
const LOGOUT_SEND_MS = 5_000;
const LOGOUT_REQUEST_MS = 5_000;
const IDLE_CHECK_MS = 5_000;
/** Shorter than the server's allowance for it (`idleSlack`). */
const ACTIVITY_REPORT_MS = 60_000;

function logoutRequest<T>(label: string, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return runWithDeadline(request, { label, timeoutMs: LOGOUT_REQUEST_MS });
}

/** Give queued work a last chance to reach the server. */
async function sendQueued(): Promise<void> {
  const deadline = Date.now() + LOGOUT_SEND_MS;
  kickDrain();
  while (status.online && status.state === 'authenticated' && Date.now() < deadline && (await sendingCount()) > 0) {
    await abortableDelay(100);
    kickDrain();
  }
}

async function logout({ force }: { force: boolean }): Promise<LogoutResult> {
  await sendQueued();
  const left = await leftovers();
  let kept = 0;
  try {
    kept = await logoutRequest('keep drafts', keepDrafts);
  } catch {
    left.drafts += await db.drafts.filter((draft) => draft.text.trim() !== '').count();
  }
  if (!force && left.unsent + left.drafts + left.documents > 0) {
    if (kept > 0) await logoutRequest('forget drafts', forgetKeptDrafts).catch(() => undefined);
    return { left };
  }
  leaving = 'user';
  try {
    await requestRoute('auth.logout', { body: {} });
  } catch (err) {
    leaving = null;
    throw err;
  }
  void retire('user');
  return { left: null };
}

let idleTimer: ReturnType<typeof setInterval> | null = null;
let idleCheckRunning = false;
let activityReportedAt = 0;
let activityReported = 0;

/**
 * Log out once nobody used any window for as long as the profile allows. Runs
 * while syncing is paused too: being paused is no log out. Nobody is there to
 * ask, so what can neither be sent nor kept on the server is lost.
 */
async function logoutInactive(): Promise<void> {
  if (status.state === 'authenticated' && status.online) {
    await sendQueued();
    await logoutRequest('keep drafts', keepDrafts).catch(() => undefined);
  }
  // Someone came back in the last moment.
  if (!(await idleTime(status.account)).over) return;
  leaving = 'inactive';
  // The server ends the session by itself when this does not arrive.
  await logoutRequest('log out', (signal) =>
    requestRoute('auth.logout', { query: { reason: 'inactive' }, body: {}, signal }),
  ).catch(() => undefined);
  await retire('inactive');
}

async function checkIdle(): Promise<void> {
  if (workerClosed || idleCheckRunning) return;
  idleCheckRunning = true;
  try {
    const { limit, at, over } = await idleTime(status.account);
    if (limit === 0) return;
    if (at === undefined) await setMeta(META_LAST_ACTIVE, Date.now());
    else if (over) await logoutInactive();
    else if (status.state === 'authenticated' && at > activityReported && Date.now() - activityReportedAt >= ACTIVITY_REPORT_MS) {
      activityReportedAt = Date.now();
      await logoutRequest('report activity', (signal) =>
        requestRoute('account.activity', { body: { idle_ms: Date.now() - at }, signal }),
      );
      activityReported = at;
    }
  } catch {
    // The next check tries again.
  } finally {
    idleCheckRunning = false;
  }
}

function startIdleChecks(): void {
  if (idleTimer !== null) clearInterval(idleTimer);
  idleTimer = setInterval(() => void checkIdle(), IDLE_CHECK_MS);
  (idleTimer as { unref?: () => void }).unref?.();
}

// --- Pausing while nobody looks ---------------------------------------------

/**
 * Follow the `last_viewed` row every visible window renews. One timestamp for
 * all windows: closed and crashed ones simply stop renewing it.
 */
function watchViewed(): void {
  viewedWatch ??= liveQuery(() => db.meta.get(META_LAST_VIEWED)).subscribe({
    next: (row) => {
      if (typeof row?.value !== 'number' || row.value <= lastViewedAt) return;
      lastViewedAt = row.value;
      void resume().catch(() => undefined);
    },
    // Without the row a return cannot be seen, so the worker does not pause.
    error: () => {
      viewedWatch = null;
    },
  });
}

/** A reply, job, queued send, page request or start is under way. */
function isBusy(): boolean {
  return (
    jobTasks.size > 0 ||
    activeDrainPromises.size > 0 ||
    retryTimer !== null ||
    activeRequests > 0 ||
    authRefreshFlight !== null ||
    bootAbortController !== null
  );
}

/**
 * Pause once no window was visible and nothing ran for `INACTIVE_AFTER_MS`:
 * close the update stream and stop every timer. Returns the pause state.
 */
function pauseIfInactive(): boolean {
  if (paused) return true;
  const now = Date.now();
  if (isBusy()) {
    lastBusyAt = now;
    return false;
  }
  if (!viewedWatch || now - Math.max(lastViewedAt, lastBusyAt) < INACTIVE_AFTER_MS) return false;
  paused = true;
  stopHeartbeatTimer();
  if (bootRetryTimer !== null) clearTimeout(bootRetryTimer);
  bootRetryTimer = null;
  stopFeed();
  return true;
}

/** A window is viewed again or asks for something: continue from the stored cursor. */
async function resume(): Promise<void> {
  if (!paused || workerClosed) return;
  paused = false;
  if (!bootSettled) {
    await ensureBoot({ retryNow: true });
    return;
  }
  startHeartbeatTimer();
  startFeed();
  kickDrain();
  await syncBeat();
}

/**
 * One beat of the syncer: confirm the server is there, then record both
 * timestamps (worker alive, server last reached) in the heartbeat row every
 * window reads.
 */
async function syncBeat(): Promise<void> {
  if (workerClosed || beatRunning || pauseIfInactive()) return;
  beatRunning = true;
  try {
    await checkServer();
    await writeHeartbeat();
  } finally {
    beatRunning = false;
  }
}

/**
 * Any answer counts as contact, so a check stuck behind busy streams is not an
 * outage. Status changes only when the answer does; the first answer after an
 * outage resumes what it interrupted.
 */
async function checkServer(): Promise<void> {
  await runWithDeadline((signal) => requestRoute('health.get', { signal }), {
    label: 'health.get',
    timeoutMs: SERVER_CHECK_TIMEOUT_MS,
  }).catch(() => undefined);
  if (Date.now() - lastServerContactAt() >= HEARTBEAT_INTERVAL_MS) {
    if (status.online && status.state !== 'booting') await setStatus({ online: false });
    return;
  }
  if (workerClosed || status.online || status.state === 'booting') return;
  if (bootSettled) {
    await setStatus({ online: true, error: null });
    kickDrain();
  } else {
    void ensureBoot({ retryNow: true }).catch(() => undefined);
  }
}

function stopWorkerRuntime(): void {
  if (bootRetryTimer !== null) clearTimeout(bootRetryTimer);
  bootRetryTimer = null;
  if (idleTimer !== null) clearInterval(idleTimer);
  idleTimer = null;
  stopHeartbeatTimer();
  clearDrainTimers();
  partyConductor.stop();
  viewedWatch?.unsubscribe();
  viewedWatch = null;
}

// --- Capabilities / auth / boot --------------------------------------------

function boundedRequest<T>(
  label: string,
  request: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
): Promise<T> {
  return runWithDeadline(request, {
    label,
    timeoutMs: BOOT_FETCH_TIMEOUT_MS,
    code: 'boot_timeout',
    parent,
  });
}

async function openMirrorDatabase(parentSignal: AbortSignal): Promise<void> {
  type DexieEventLike = { unsubscribe?: (fn: (event: unknown) => void) => void };
  const events = db as unknown as {
    on: ((eventName: string, subscriber: (event: unknown) => void) => void) &
      ((eventName: string) => DexieEventLike);
  };
  let blockedHandler: ((event: unknown) => void) | null = null;
  const blocked = new Promise<never>((_, reject) => {
    blockedHandler = () => {
      reject(workerUnavailableError('Local mirror database open is blocked by another connection'));
    };
  });
  blocked.catch(() => undefined);
  let subscribed = false;
  if (typeof events.on === 'function') {
    try {
      events.on('blocked', blockedHandler!);
      subscribed = true;
    } catch {
      subscribed = false;
    }
  }
  try {
    await runWithDeadline(
      () => Promise.race([db.open(), blocked]),
      {
        label: 'Local mirror database open',
        timeoutMs: DB_OPEN_TIMEOUT_MS,
        code: 'worker_unavailable',
        parent: parentSignal,
      },
    );
  } catch (err) {
    if (err instanceof LivenessError) throw err;
    throw workerUnavailableError(
      `Local mirror database could not be opened: ${errorMessage(err)}`,
    );
  } finally {
    if (subscribed && blockedHandler && typeof events.on === 'function') {
      try {
        events.on('blocked').unsubscribe?.(blockedHandler);
      } catch {
        // Unsubscribing the blocked listener is best-effort.
      }
    }
  }
}

async function ensureCapabilities(signal?: AbortSignal): Promise<boolean> {
  if (workerClosed || signal?.aborted) return false;
  const capabilities = await boundedRequest(
    'capabilities.get',
    (requestSignal) =>
      requestRoute<CapabilitiesResponse>('capabilities.get', { signal: requestSignal }),
    signal,
  );
  if (workerClosed || signal?.aborted) return false;
  await setMeta(META_CAPABILITIES, capabilities);
  if (workerClosed || signal?.aborted) return false;
  if (!isCompatibleApiVersion(capabilities.api_version)) {
    await setStatus({
      state: 'error',
      capabilities,
      error: {
        name: 'Error',
        code: 'api_incompatible',
        message: `Server API version ${String(capabilities.api_version)} is not supported (expected ${EXPECTED_API_MAJOR}.x)`,
      },
    });
    return false;
  }
  status = { ...status, capabilities };
  await setStatus({ capabilities });
  return !workerClosed && !signal?.aborted;
}

interface AuthRefreshOptions {
  forceResync?: boolean;
  /** Queue one trailing pass when a refresh pass is already in flight. */
  rerun?: boolean;
  /** Boot deadline signal; bounds and cancels this refresh pass's fetches. */
  signal?: AbortSignal;
}

interface AuthRefreshFlight {
  promise: Promise<void>;
  rerun: boolean;
  rerunForceResync: boolean;
}

let authRefreshFlight: AuthRefreshFlight | null = null;

async function recordAuthRefreshError(err: unknown): Promise<void> {
  await setStatus({
    state: status.state === 'booting' ? 'error' : status.state,
    online: err instanceof ApiError ? !err.network : status.online,
    error: errorToShape(err),
  });
}

async function performAuthRefresh(forceResync: boolean, signal?: AbortSignal): Promise<void> {
  if (workerClosed || signal?.aborted) return;
  if (!status.capabilities) {
    const ok = await ensureCapabilities(signal);
    if (!ok || workerClosed || signal?.aborted) return;
  }
  let authStatus = await boundedRequest(
    'auth.status',
    (requestSignal) => requestRoute<AuthStatusResponse>('auth.status', { signal: requestSignal }),
    signal,
  );
  if (workerClosed || signal?.aborted) return;
  let account: Account | null = null;
  if (authStatus.authenticated) {
    if (status.state === 'needs_setup' || status.state === 'anonymous') await setStatus({ opening: true });
    try {
      const res = await boundedRequest(
        'account.get',
        (requestSignal) => requestRoute<AccountResponse>('account.get', { signal: requestSignal }),
        signal,
      );
      account = res.account;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        authStatus = { ...authStatus, authenticated: false, account: null };
        account = null;
      } else {
        throw err;
      }
    }
    if (workerClosed || signal?.aborted) return;
  }
  const prev = status;
  const authenticated = authStatus.authenticated;
  const stepUpRequired = !authenticated && authStatus.step_up_required === true;
  // Whatever ended the session, and whether the next sign-in is typed or (with
  // no password) automatic: windows reload first, then a new worker signs in.
  const restoreId = authStatus.restore_id ?? '';
  const nextSessionId = authenticated ? (authStatus.session_id ?? '') : '';
  if (sessionId && !stepUpRequired && nextSessionId !== sessionId) {
    void retire((await idleTime(prev.account)).over ? 'inactive' : undefined);
    return;
  }
  await setMeta(META_AUTH_STATUS, authStatus);
  if (workerClosed || signal?.aborted) return;
  // A drifted /auth/status response withholds account data and is not
  // authenticated, so /account is not fetched. Carry the last known account
  // (or a response account when one is present) into the step_up status so the
  // client keeps has_password for the step-up hint/validation policy.
  const statusAccount = authenticated
    ? account
    : stepUpRequired
      ? (authStatus.account ?? prev.account ?? null)
      : null;
  // A restarted worker has no in-memory account, but the mirror (including
  // queued writes) can belong to the previous browser session. Never publish
  // the new authenticated status or overwrite the persisted identity first.
  const switchedAccount = prev.state === 'authenticated' && prev.account?.id !== statusAccount?.id;
  let mirrorReset = false;
  if (authenticated && statusAccount) {
    const mirrorAccount = await getMeta<Account>(META_ACCOUNT);
    if (workerClosed || signal?.aborted) return;
    const mirrorSession = (await getMeta<string>(META_MIRROR_SESSION)) ?? '';
    if (workerClosed || signal?.aborted) return;
    const otherAccount = switchedAccount || mirrorAccount?.id !== statusAccount.id;
    if (otherAccount || mirrorSession !== nextSessionId) {
      // Pause dispatch and detach profile streams before wiping the old data.
      if (prev.state === 'authenticated') await setStatus({ state: 'booting' });
      stopFeed();
      stopAllJobTasks();
      if (workerClosed || signal?.aborted) return;
      // Before sending can start: unknown (first run) counts as not restored.
      const knownRestore = await getMeta<string>(META_RESTORE_ID);
      const restored = knownRestore !== undefined && knownRestore !== restoreId;
      if (workerClosed || signal?.aborted) return;
      await resetLocalMirror({ keepUnsent: !otherAccount, restored });
      mirrorReset = true;
      if (otherAccount) await setMeta(META_KEPT_DRAFTS_DUE, true);
      if (idleLimitMs(statusAccount) > 0) await setMeta(META_LAST_ACTIVE, Date.now());
    }
    if (workerClosed || signal?.aborted) return;
  }
  // Signed out, the row keeps naming the owner of the kept drafts and sends.
  if (statusAccount) await setMeta(META_ACCOUNT, statusAccount);
  if (authenticated) {
    sessionId = nextSessionId;
    await setMeta(META_MIRROR_SESSION, nextSessionId);
    await setMeta(META_RESTORE_ID, restoreId);
  }
  if (workerClosed || signal?.aborted) return;

  const wasAuthenticated = prev.state === 'authenticated';
  const prevAccountId = prev.account?.id ?? null;
  const nextAccountId = statusAccount?.id ?? null;
  const needsSetup =
    !authenticated && !stepUpRequired && !authStatus.has_accounts && authStatus.setup_allowed;
  const nextState: SyncState = authenticated
    ? 'authenticated'
    : stepUpRequired
      ? 'step_up'
      : needsSetup
        ? 'needs_setup'
        : 'anonymous';

  // AuthStatusResponse carries derived mode/login_required/auto_login/
  // user_count from account rows; status mirrors only summary fields while
  // authStatus keeps the full shape for store derivation.
  await setStatus({
    state: nextState,
    authStatus,
    account: statusAccount,
    authMode: authStatus.mode,
    hasAccounts: authStatus.has_accounts,
    setupAllowed: authStatus.setup_allowed,
    needsSetup,
    opening: false,
    error: null,
    online: true,
  });
  if (workerClosed || signal?.aborted) return;

  // Unauthenticated (auth expiry, step-up drift, anonymous boot): the server's
  // data goes; drafts and unsent work wait for the same account. After a log
  // out there is none, so what a window wrote in its last moment goes too.
  if (!authenticated) {
    stopFeed();
    stopAllJobTasks();
    if (workerClosed || signal?.aborted) return;
    await resetLocalMirror({ keepUnsent: (await getMeta(META_ACCOUNT)) !== undefined });
    return;
  }

  const accountChanged = prevAccountId !== nextAccountId;
  if (!wasAuthenticated || accountChanged || forceResync || mirrorReset) {
    stopFeed();
    stopAllJobTasks();
    if (workerClosed || signal?.aborted) return;
    // Hydration barrier: the marker is dropped before the read and written
    // only after a successful bounded read; failures propagate without marking
    // the mirror hydrated (boot records an error status instead).
    await deleteMeta(META_UI_STATE_HYDRATED);
    if (workerClosed || signal?.aborted) return;
    await boundedRequest(
      'ui-state read',
      (requestSignal) => readUiState({ replace: true, signal: requestSignal }),
      signal,
    );
    if (workerClosed || signal?.aborted) return;
    await setMeta(META_UI_STATE_HYDRATED, Date.now());
    if (workerClosed || signal?.aborted) return;
    if (await getMeta<boolean>(META_KEPT_DRAFTS_DUE)) {
      await boundedRequest('kept drafts', restoreKeptDrafts, signal).catch((err: unknown) =>
        console.warn(`[sync] kept drafts not read: ${errorMessage(err)}`),
      );
      if (workerClosed || signal?.aborted) return;
    }
    startFeed();
    await attachActiveJobs();
  } else {
    startFeed();
  }
  if (workerClosed || signal?.aborted) return;
  kickDrain();
}

/**
 * Single-flight auth status/account refresh. Concurrent callers share the
 * in-flight pass and await its final status (including any coalesced trailing
 * rerun); `forceResync` and the internal `rerun` signal OR-merge into at most
 * one trailing pass that starts after the active pass settles. Errors are
 * recorded in status.error before propagating to awaiting callers.
 */
function refreshAuth(opts: AuthRefreshOptions = {}): Promise<void> {
  const forceResync = opts.forceResync === true;
  const rerun = opts.rerun === true;
  const signal = opts.signal;
  const flight = authRefreshFlight;
  if (flight) {
    if (forceResync) {
      flight.rerun = true;
      flight.rerunForceResync = true;
    } else if (rerun) {
      flight.rerun = true;
    }
    return flight.promise;
  }
  const next: AuthRefreshFlight = {
    promise: Promise.resolve(),
    rerun: false,
    rerunForceResync: false,
  };
  const run = async (): Promise<void> => {
    try {
      let passForceResync = forceResync;
      let lastError: unknown = null;
      for (;;) {
        const passForce = passForceResync || next.rerunForceResync;
        next.rerun = false;
        next.rerunForceResync = false;
        try {
          await performAuthRefresh(passForce, signal);
          lastError = null;
        } catch (err) {
          lastError = err;
          if (!signal?.aborted) await recordAuthRefreshError(err);
        }
        passForceResync = false;
        if (workerClosed || signal?.aborted || !next.rerun) break;
      }
      if (lastError !== null) throw lastError;
      openTries = 0;
    } catch (err) {
      // A start has its own retries.
      if (!signal) {
        if (status.opening && isFinalAnswer(err)) await setStatus({ opening: false });
        else retryOpening();
      }
      throw err;
    } finally {
      if (authRefreshFlight === next) authRefreshFlight = null;
    }
  };
  next.promise = run();
  authRefreshFlight = next;
  return next.promise;
}

let openTries = 0;
let openRetryTimer: ReturnType<typeof setTimeout> | null = null;

/** The server said why the profile cannot be opened; asking again gives the same answer. */
function isFinalAnswer(err: unknown): boolean {
  return err instanceof ApiError && !err.network && err.status >= 400 && err.status !== 429 && err.code !== 'busy';
}

/** Signed in, but the profile did not load: ask again 1s, 2s, 4s, then 8s later. */
function retryOpening(): void {
  if (workerClosed || !status.opening || openRetryTimer !== null) return;
  openRetryTimer = setTimeout(() => {
    openRetryTimer = null;
    if (status.opening) void refreshAuth({ rerun: true }).catch(() => undefined);
  }, Math.min(1_000 * 2 ** openTries, 8_000));
  openTries += 1;
}

/**
 * After a sign-in that worked. What fails from here on is not the sign-in, so
 * it is recorded and tried again instead of failing the caller.
 */
async function openProfile(): Promise<void> {
  openTries = 0;
  await setStatus({ opening: true });
  await refreshAuth({ rerun: true }).catch(() => undefined);
}

function isActiveBootAttempt(attemptId: number, signal: AbortSignal): boolean {
  return !workerClosed && !signal.aborted && attemptId === bootAttemptSeq;
}

function abortActiveBootAttempt(): void {
  bootAttemptSeq += 1;
  const abort = bootAbortController;
  bootAbortController = null;
  abort?.abort();
}

function normalizeBootFailure(err: unknown): unknown {
  if (err instanceof LivenessError) return err;
  if (err instanceof ApiError && err.code === 'aborted') {
    return bootTimeoutError('Sync worker boot was cancelled before it settled');
  }
  return err;
}

async function handleBootHardTimeout(): Promise<void> {
  if (workerClosed) return;
  bootSettled = false;
  abortActiveBootAttempt();
  const error = bootTimeoutError('Sync worker boot did not settle before the deadline');
  await setStatus({
    state: 'error',
    error: error.toShape(),
    online: status.online,
  }).catch(() => undefined);
  await noteBootFailure();
}

async function runBootSteps(attemptId: number, signal: AbortSignal): Promise<boolean> {
  if (!isActiveBootAttempt(attemptId, signal)) return false;
  await openMirrorDatabase(signal);
  if (!isActiveBootAttempt(attemptId, signal)) return false;
  // The time ran out while the browser was closed: nothing old is shown.
  if ((await idleTime()).over) {
    await logoutInactive();
    return false;
  }
  startIdleChecks();
  const previous = parseWorkerHeartbeat(await getMeta(META_WORKER_HEARTBEAT));
  inheritedSyncAt = previous?.lastSyncAt ?? 0;
  await writeHeartbeat();
  if (!isActiveBootAttempt(attemptId, signal)) return false;
  startHeartbeatTimer();
  watchViewed();
  await partyConductor.start();
  await setStatus({
    state: 'booting',
    online: true,
    error: null,
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: null,
    hasAccounts: false,
    setupAllowed: false,
    needsSetup: false,
  });
  if (!isActiveBootAttempt(attemptId, signal)) return false;
  // This is the only worker, so whatever was in flight lost its sender.
  try {
    await reclaimAllInflight();
  } catch (err) {
    await setStatus({ error: errorToShape(err) });
  }
  if (!isActiveBootAttempt(attemptId, signal)) return false;
  const compatible = await ensureCapabilities(signal);
  if (!compatible || !isActiveBootAttempt(attemptId, signal)) return false;
  await refreshAuth({ signal });
  if (!isActiveBootAttempt(attemptId, signal)) return false;
  return status.state !== 'error' && status.error === null;
}

async function runBoot(): Promise<boolean> {
  if (workerClosed) return false;
  const attemptId = ++bootAttemptSeq;
  bootSettled = false;
  const previousAbort = bootAbortController;
  bootAbortController = null;
  previousAbort?.abort();
  const abort = new AbortController();
  bootAbortController = abort;
  try {
    const ok = await runWithDeadline((signal) => runBootSteps(attemptId, signal), {
      label: 'Sync worker boot',
      timeoutMs: BOOT_TIMEOUT_MS,
      code: 'boot_timeout',
      parent: abort.signal,
    });
    if (attemptId !== bootAttemptSeq) return false;
    if (workerClosed) return false;
    bootSettled = ok;
    return ok;
  } catch (err) {
    if (attemptId !== bootAttemptSeq) return false;
    if (workerClosed) return false;
    bootSettled = false;
    throw normalizeBootFailure(err);
  } finally {
    if (bootAbortController === abort) bootAbortController = null;
  }
}

async function runBootWithStatus(): Promise<boolean> {
  const attemptId = bootAttemptSeq + 1;
  try {
    const ok = await runBoot();
    if (workerClosed || attemptId !== bootAttemptSeq) return ok;
    if (ok) bootFailures = 0;
    else await noteBootFailure();
    return ok;
  } catch (err) {
    if (workerClosed) return false;
    await setStatus({
      state: 'error',
      error: errorToShape(err),
      online: err instanceof ApiError ? !err.network : status.online,
    });
    await noteBootFailure();
    return false;
  }
}

/**
 * Record why a start failed (console and `sync:last_boot_error`) and schedule
 * the next one 1s, 2s, 4s, 8s, then 15s later. Until then callers get the
 * recorded failure, so page requests never drive restarts.
 */
async function noteBootFailure(): Promise<void> {
  if (workerClosed) return;
  bootFailures += 1;
  const delay = Math.min(1_000 * 2 ** (bootFailures - 1), 15_000);
  if (bootRetryTimer !== null) clearTimeout(bootRetryTimer);
  bootRetryTimer = setTimeout(() => {
    if (pauseIfInactive()) return;
    void ensureBoot({ retryNow: true }).catch(() => undefined);
  }, delay);
  const { code, message } = status.error ?? { code: 'unknown', message: 'no error recorded' };
  console.warn(`[sync] start ${bootFailures} failed (${code}: ${message}); next in ${delay}ms`);
  await setMeta(META_LAST_BOOT_ERROR, {
    at: Date.now(),
    failures: bootFailures,
    code,
    message,
  }).catch(() => undefined);
}

/** Join the running or finished start; a failed one waits for its retry time. */
function ensureBoot({ retryNow = false } = {}): Promise<boolean> {
  if (bootRetryTimer !== null) {
    if (!retryNow) return Promise.resolve(false);
    clearTimeout(bootRetryTimer);
    bootRetryTimer = null;
  }
  return workerClosed ? Promise.resolve(false) : boot.ensure();
}

onSessionExpired(() => {
  if (workerClosed) return;
  // Always refresh: an in-flight pass may predate the expiry signal, so the
  // internal rerun latch queues one coalesced trailing pass. Errors are
  // recorded in status.error by refreshAuth; swallow here for background use.
  void refreshAuth({ rerun: true }).catch(() => undefined);
});

const partyConductor = createPartyConductor({
  pick: (chatId, passed) =>
    requestRoute<PartyNextResponse>('chats.party.next', { params: { id: chatId }, body: { passed } }),
  queued: kickDrain,
});

const rpcMethods = createRpcMethods();

const ctx: WorkerContext = {
  ready: async () => status,
  getStatus: () => status,
  refreshAuth,
  openProfile,
  logout,
  openChat: async (chatId, { olderRows = false } = {}): Promise<void> => {
    const state = await resyncChat(chatId);
    for (const job of state.jobs) {
      if (workerClosed) break;
      if (isLiveJobState(job.state)) {
        // The snapshot already reconciled the chat; avoid a duplicate resync
        // from the background attach for destructive jobs.
        if (shouldReconcileChatOnJob({ kind: job.kind })) {
          rememberReconciledJob(job.id, job.chat_id ?? chatId);
        }
        startJobBackground(job.id, job.chat_id ?? chatId);
      }
    }
    const first = state.rows[0];
    if (olderRows && first) await rereadOlderRows(chatId, first.position);
  },
  attachJob: async (jobId: string, chatId?: string | null) => {
    if (workerClosed) return;
    const job = await db.jobs.get(jobId);
    if (workerClosed) return;
    maybeReconcileDestructiveJob(jobId, chatId ?? job?.chatId ?? null, {
      kind: job?.kind,
    });
    startJobBackground(jobId, chatId ?? null);
  },
  onChatDeleted: stopChatJobs,
  notifyChatDeleted: (chatId: string) => {
    broadcastChatDeleted(chatId);
  },
  reportCleanupError,
};

// --- Port protocol ----------------------------------------------------------

async function handlePortMessage(port: MessagePort, raw: unknown): Promise<void> {
  if (workerClosed) return;
  if (!raw || typeof raw !== 'object') return;
  const message = raw as TabToWorkerMessage;
  if (message.kind === 'port-close') {
    removePort(port);
    return;
  }
  if (paused) void resume().catch(() => undefined);
  if (message.kind === 'reconnect') {
    // Explicit same-instance tab reconnect: one forced auth/resync pass once
    // boot settled; a running boot is joined and a failed one retried.
    if (bootSettled) void refreshAuth({ forceResync: true }).catch(() => undefined);
    else void ensureBoot().catch(() => undefined);
    return;
  }
  if (message.kind === 'outbox-nudge') {
    kickDrain();
    return;
  }
  if (message.kind !== 'rpc') return;
  const request = message as RpcRequest;
  activeRequests++;
  try {
    // The boot handshake (a window opening, or its Retry) may retry at once.
    let ready = await ensureBoot({ retryNow: request.method === 'boot.status' });
    if (workerClosed) return;
    if (ready && request.method === 'boot.status' && status.state === 'error') {
      // Explicit boot handshake against a settled-but-errored worker retries
      // boot (Retry path); a failed boot latch was already cleared.
      bootSettled = false;
      abortActiveBootAttempt();
      boot.reset();
      ready = await ensureBoot({ retryNow: true });
      if (workerClosed) return;
    }
    if (!ready) {
      if (request.method === 'boot.status') {
        sendToPort(port, {
          kind: 'rpc-result',
          id: request.id,
          ok: true,
          data: toCloneSafe(status, 'response'),
        } as RpcResponse);
      } else {
        const failure = status.error
          ? errorFromShape(status.error)
          : bootTimeoutError('Sync worker boot did not complete');
        sendToPort(port, {
          kind: 'rpc-result',
          id: request.id,
          ok: false,
          error: errorToShape(failure),
        } as RpcResponse);
      }
      return;
    }
    const data = await rpcMethods(request.method, request.params, ctx);
    if (workerClosed) return;
    const response: RpcResponse = {
      kind: 'rpc-result',
      id: request.id,
      ok: true,
      data: toCloneSafe(data, 'response'),
    };
    sendToPort(port, response);
  } catch (err) {
    if (workerClosed) return;
    const response: RpcResponse = {
      kind: 'rpc-result',
      id: request.id,
      ok: false,
      error: errorToShape(err),
    };
    sendToPort(port, response);
  } finally {
    activeRequests--;
  }
}

function workerHello(): WorkerHelloMessage {
  return {
    kind: 'hello',
    epoch: WORKER_EPOCH,
  };
}

/**
 * Attach a tab port: always replay hello + full status (including the worker
 * epoch) even for a same-instance reattach, then register message handlers.
 * Reattach auth/resync is requested explicitly by the tab's `reconnect`
 * message so ordinary additional tabs do not force a resync pass.
 */
function attachPort(port: MessagePort): void {
  if (workerClosed) {
    // Closing: `retire` tells this window with the others.
    ports.add(port);
    return;
  }
  ports.add(port);
  // Only visible windows attach.
  lastViewedAt = Date.now();
  void resume().catch(() => undefined);
  port.onmessage = (event: MessageEvent) => {
    void handlePortMessage(port, event.data);
  };
  port.onmessageerror = () => {
    removePort(port);
  };
  try {
    port.start();
  } catch {
    // onmessage assignment already starts the port in some implementations.
  }
  if (!sendToPort(port, workerHello())) return;
  sendToPort(port, { kind: 'status', status } satisfies StatusPushMessage);
}

function attachedPortCount(): number {
  return ports.size;
}

interface SharedWorkerScopeLike {
  name?: string;
  onconnect: ((event: MessageEvent) => void) | null;
}

function isWorkerRuntime(): boolean {
  const g = globalThis as { importScripts?: unknown; onconnect?: unknown };
  return (
    typeof g.importScripts === 'function' ||
    typeof g.onconnect === 'object' ||
    typeof g.onconnect === 'function'
  );
}

function bootstrapWorker(): void {
  const scope = globalThis as unknown as SharedWorkerScopeLike;
  if (typeof scope.name === 'string' && scope.name !== WORKER_NAME) {
    // A page that asks for a worker under another name (another build) is served
    // this script. The hello makes it offer a reload; booting would make a
    // second syncer.
    scope.onconnect = (event: MessageEvent) => {
      for (const port of event.ports) port.postMessage(workerHello());
    };
    return;
  }
  scope.onconnect = (event: MessageEvent) => {
    for (const port of event.ports) attachPort(port);
    if (workerClosed) return;
    // A new connection joins the running boot or retries a failed one; it never
    // cancels a boot other windows are waiting on.
    void ensureBoot().catch(() => undefined);
  };
}

if (isWorkerRuntime()) {
  bootstrapWorker();
}

// Helpers exported for diagnostics/tests without starting a worker in Node.
export {
  checkIdle,
  logout,
  attachPort,
  attachStreamOnce,
  attachedPortCount,
  bootstrapWorker,
  errorMessage as errorShapeMessage,
  executeStreamAction,
  handleChatScopeRemoved,
  isBusy,
  maybeReconcileDestructiveJob,
  reconciledJobChat,
  refreshAuth,
  openProfile,
  retire,
  startJobBackground,
  stopAllJobTasks,
  stopChatJobs,
  syncBeat,
  WORKER_EPOCH as workerEpoch,
};
