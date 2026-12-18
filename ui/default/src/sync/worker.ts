import type {
  Account,
  AccountResponse,
  AuthStatusResponse,
  CapabilitiesResponse,
  ChatStateResponse,
  UIStateRow,
} from '../contracts/wire.generated';
import { UIStateRowSchema } from '../contracts/wire.generated';
import {
  META_ACCOUNT,
  META_AUTH_STATUS,
  META_CAPABILITIES,
  META_SYNC_STATUS,
  META_UI_STATE_CURSOR,
  META_UI_STATE_HYDRATED,
  db,
  deleteMeta,
  getMeta,
  isLiveJobState,
  jobChatKey,
  jobCursorKey,
  setMeta,
} from './db';
import {
  ApiError,
  ContractError,
  attachJobStream,
  errorToShape,
  onSessionExpired,
  requestByPath,
  requestRoute,
  startActionStreamByPath,
  subscribeUiStateFeed,
} from './transport';
import {
  MAX_UI_STATE_CONFLICT_RETRIES,
  drainOutbox,
  reclaimAllInflight,
} from './outbox';
import type {
  ConflictResolution,
  OutboxExecutionContext,
  OutboxExecutor,
  OutboxRow,
  OutboxSettledEvent,
} from './outbox';
import {
  StreamProtocolError,
  StreamSession,
  parseStreamFrame,
} from './streams';
import type { StreamEvent, StreamTerminal } from './streams';
import {
  extractConflictPatch,
  fetchUiStateRow,
  processUiStateFeedFrame,
  readUiState,
  resolveUiStateConflict,
} from './ui-state';
import { clearProfileCaches, resyncChat } from './resync';
import {
  createRetryableBoot,
  shouldReconcileChatOnJob,
  toCloneSafe,
} from './worker-core';
import type { JobReconcileInfo } from './worker-core';
import { createRpcMethods } from './rpc-methods';
import type { WorkerContext } from './rpc-methods';
import type {
  RpcRequest,
  RpcResponse,
  StatusPushMessage,
  SyncState,
  SyncStatus,
  TabToWorkerMessage,
} from './worker-rpc';
import type { ActionOwner } from '../contracts/wire.generated';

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
const activeStreamAborts = new Set<AbortController>();

let status: SyncStatus = {
  state: 'booting',
  capabilities: null,
  authStatus: null,
  account: null,
  authMode: null,
  hasAccounts: false,
  setupAllowed: false,
  needsSetup: false,
  error: null,
  online: true,
  updatedAt: 0,
};

const boot = createRetryableBoot(runBootWithStatus);

function broadcast(message: StatusPushMessage): void {
  for (const port of ports) {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }
}

async function setStatus(patch: Partial<SyncStatus>): Promise<SyncStatus> {
  status = { ...status, ...patch, updatedAt: Date.now() };
  await setMeta(META_SYNC_STATUS, status);
  broadcast({ kind: 'status', status });
  return status;
}

function errorShapeMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
  if (feedRunning || status.state !== 'authenticated') return;
  const controller = new AbortController();
  feedAbort = controller;
  feedRunning = true;
  const run = async (): Promise<void> => {
    let backoff = 500;
    while (!controller.signal.aborted) {
      let streamBroken = false;
      try {
        const cursor = await getMeta<number>(META_UI_STATE_CURSOR);
        const conn = await subscribeUiStateFeed(
          cursor !== undefined && cursor > 0 ? cursor : undefined,
          controller.signal,
        );
        try {
          for await (const frame of conn.frames) {
            if (controller.signal.aborted) break;
            await processUiStateFeedFrame(frame);
          }
        } finally {
          conn.abort();
        }
        backoff = 500;
      } catch (err) {
        if (controller.signal.aborted) break;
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
      if (controller.signal.aborted) break;
      if (!streamBroken) backoff = 500;
      await abortableDelay(backoff, controller.signal);
      backoff = Math.min(backoff * 2, 15_000);
    }
  };
  void run().finally(() => {
    if (feedAbort === controller) {
      feedAbort = null;
      feedRunning = false;
    }
  });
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

async function cleanupLiveForJob(jobId: string): Promise<void> {
  await db.transaction('rw', [db.live, db.meta], async () => {
    await db.live.delete(jobId);
    await db.meta.delete(jobCursorKey(jobId));
    await db.meta.delete(jobChatKey(jobId));
  });
}

async function handleJobLost(
  jobId: string,
  chatId: string | null,
  error: ApiError,
): Promise<void> {
  await db.transaction('rw', [db.live, db.jobs, db.meta], async () => {
    await db.live.delete(jobId);
    const job = await db.jobs.get(jobId);
    if (job) {
      await db.jobs.put({
        ...job,
        state: 'error',
        error: error.message,
        code: error.code,
        localUpdatedAt: Date.now(),
      });
    }
    await db.meta.delete(jobCursorKey(jobId));
    await db.meta.delete(jobChatKey(jobId));
  });
  if (chatId) {
    await resyncChat(chatId);
  }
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
  const session = await StreamSession.open({
    jobId,
    chatId: chatId ?? job?.chatId ?? live?.chatId ?? null,
    kind: job?.kind ?? live?.kind,
    owner: job?.owner ?? live?.owner,
  });
  try {
    for await (const frame of conn.frames) {
      if (signal.aborted) throw networkLossError('Job stream detached');
      const parsed = parseStreamFrame(frame);
      if (!parsed) continue;
      const result = await session.apply(parsed.event, parsed.seq);
      if (result.terminal) return result.terminal;
    }
  } finally {
    conn.abort();
    session.dispose();
  }
  throw networkLossError('Job stream ended before terminal event');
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
  if (jobTasks.has(jobId)) return;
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
    maybeReconcileDestructiveJob(jobId, initialChatId, { kind: initialJob?.kind });
    let resolvedChatId =
      initialChatId ??
      (await db.jobs.get(jobId))?.chatId ??
      (await db.live.get(jobId))?.chatId ??
      null;
    while (!controller.signal.aborted) {
      try {
        const terminal = await attachStreamOnce(jobId, resolvedChatId, controller.signal);
        return { kind: 'terminal', terminal };
      } catch (err) {
        if (controller.signal.aborted) return { kind: 'aborted' };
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
    const result = await existing.promise;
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

function stopAllJobTasks(): void {
  for (const task of jobTasks.values()) task.controller.abort();
  jobTasks.clear();
  for (const controller of activeStreamAborts) controller.abort();
  activeStreamAborts.clear();
}

async function attachActiveJobs(): Promise<void> {
  const jobs = await db.jobs.filter((job) => isLiveJobState(job.state)).toArray();
  const activeIds = new Set(jobs.map((job) => job.id));
  for (const job of jobs) startJobBackground(job.id, job.chatId);
  const liveDocs = await db.live.toArray();
  for (const live of liveDocs) {
    if (!activeIds.has(live.jobId)) startJobBackground(live.jobId, live.chatId);
  }
}

// --- Outbox execution -------------------------------------------------------

function parseUiStatePath(
  path: string | undefined,
): { namespace: string; key: string; scope: string } | null {
  if (!path) return null;
  const qIndex = path.indexOf('?');
  const pathname = qIndex >= 0 ? path.slice(0, qIndex) : path;
  const search = qIndex >= 0 ? path.slice(qIndex + 1) : '';
  const match = /^\/ui-state\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  const namespace = match[2];
  const key = match[3];
  if (!namespace || !key) return null;
  const scope = new URLSearchParams(search).get('scope') ?? 'ui';
  return {
    namespace: decodeURIComponent(namespace),
    key: decodeURIComponent(key),
    scope,
  };
}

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

async function handleUiStateConflict(
  row: OutboxRow,
  error: ApiError,
): Promise<ConflictResolution> {
  const info = extractConflictPatch(row);
  const address = parseUiStatePath(row.path);
  if (!info || !address) return { retry: false };
  let current: UIStateRow | null = null;
  if (error.current !== undefined) {
    const parsed = UIStateRowSchema.safeParse(error.current);
    if (parsed.success) current = parsed.data;
  }
  if (!current) current = await fetchUiStateRow(address);
  if (!current) return { retry: false };
  const resolution = resolveUiStateConflict({
    current,
    patch: info.patch,
    schemaVersion: info.schemaVersion,
    attempts: row.attempts,
    maxRetries: MAX_UI_STATE_CONFLICT_RETRIES,
  });
  if (!resolution.retry || !resolution.body) return { retry: false };
  const dbKey: [string, string, string, string] = [
    row.path?.startsWith('/ui-state/') ? decodeURIComponent(row.path.split('/')[2] ?? '') : '',
    address.namespace,
    address.key,
    address.scope,
  ];
  const existing = await db.uiState.get(dbKey);
  if (existing) {
    await db.uiState.put({
      ...existing,
      value: resolution.value ?? existing.value,
      revision: resolution.revision ?? current.revision,
      schemaVersion: resolution.body.schema_version,
      pending: true,
      localUpdatedAt: Date.now(),
    });
  }
  return { retry: true, body: resolution.body, attempts: row.attempts + 1 };
}

async function handleOutboxSettled(event: OutboxSettledEvent): Promise<void> {
  const row = event.row;
  if (row.intentKind !== 'uistate-patch' && row.intentKind !== 'uistate-put') return;
  const address = parseUiStatePath(row.path);
  if (!address) return;
  const ui = row.path ? decodeURIComponent(row.path.split('/')[2] ?? '') : '';
  if (ui === '') return;
  const dbKey: [string, string, string, string] = [ui, address.namespace, address.key, address.scope];
  const existing = await db.uiState.get(dbKey);
  const now = Date.now();
  if (event.outcome === 'done') {
    if (!existing) return;
    const parsed = UIStateRowSchema.safeParse(event.result);
    if (!parsed.success) {
      throw new ContractError('response', 'UI-state echo failed validation', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
          code: issue.code,
        })),
      });
    }
    await db.uiState.put({
      ...existing,
      value: parsed.data.value as typeof existing.value,
      revision: parsed.data.revision,
      schemaVersion: parsed.data.schema_version,
      updatedAt: parsed.data.updated_at,
      pending: false,
      localUpdatedAt: now,
      bytes: parsed.data.bytes ?? existing.bytes,
    });
    return;
  }
  if (event.outcome === 'requeued') {
    if (!existing) return;
    const parsed = UIStateRowSchema.safeParse(event.result);
    if (parsed.success) {
      await db.uiState.put({
        ...existing,
        revision: parsed.data.revision,
        schemaVersion: parsed.data.schema_version,
        pending: true,
        localUpdatedAt: now,
      });
    }
    return;
  }
  if (event.outcome === 'failed') {
    if (!existing) return;
    const error = row.error;
    if (error && error.name === 'ApiError' && error.current !== undefined) {
      const current = UIStateRowSchema.safeParse(error.current);
      if (current.success) {
        await db.uiState.put({
          ...existing,
          value: current.data.value as typeof existing.value,
          revision: current.data.revision,
          schemaVersion: current.data.schema_version,
          updatedAt: current.data.updated_at,
          pending: false,
          localUpdatedAt: now,
        });
        return;
      }
    }
    await db.uiState.put({ ...existing, pending: false, localUpdatedAt: now });
  }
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
    default:
      return null;
  }
}

function terminalResult(terminal: StreamTerminal): Record<string, unknown> {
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
  if (row.jobId) {
    maybeReconcileDestructiveJob(row.messageKey, row.chatId ?? null, {
      actionType: row.actionType,
      kind: jobKindForActionType(row.actionType),
    });
  }
  const controller = new AbortController();
  activeStreamAborts.add(controller);
  try {
    if (row.jobId) {
      const terminal = await attachOnceForOutbox(row.jobId, row.chatId ?? null, controller.signal);
      return { result: terminalResult(terminal) };
    }
    const submission = await startActionStreamByPath(
      row.path,
      { type: row.actionType, payload: row.payload ?? {} },
      row.messageKey,
      { lastEventId: row.lastEventId, signal: controller.signal },
    );
    if (submission.kind === 'accepted') {
      const action = submission.action;
      if (action.id) await outboxCtx.setActionId(action.id);
      if (action.job_id) {
        await outboxCtx.setJobId(action.job_id);
        maybeReconcileDestructiveJob(row.messageKey, row.chatId ?? null, {
          actionType: row.actionType,
        });
        const terminal = await attachOnceForOutbox(
          action.job_id,
          row.chatId ?? null,
          controller.signal,
        );
        return {
          result: { ...terminalResult(terminal), actionId: action.id },
        };
      }
      return { result: action };
    }
    const conn = submission.connection;
    const { owner, chatId: routeChatId } = parseActionPath(row.path);
    const chatId = row.chatId ?? routeChatId ?? null;
    let session: StreamSession | null = null;
    let task: JobTask | null = null;
    let jobId: string | null = row.jobId ?? null;
    const deferred = createDeferred<JobTaskResult>();
    try {
      for await (const frame of conn.frames) {
        if (controller.signal.aborted) throw networkLossError('Action stream detached');
        const parsed = parseStreamFrame(frame);
        if (!parsed) continue;
        const event = parsed.event;
        if (event.event === 'start') {
          maybeReconcileDestructiveJob(row.messageKey, chatId, {
            operation: event.operation,
            actionType: row.actionType,
          });
        }
        const eventJobId = extractEventJobId(event);
        const nextJobId =
          eventJobId && eventJobId.length > 0 ? eventJobId : jobId;
        if (!nextJobId) {
          const terminal = terminalFromEvent(event, row.jobId ?? '');
          if (terminal) {
            if (parsed.seq !== null) await outboxCtx.setLastEventId(parsed.seq);
            deferred.resolve({ kind: 'terminal', terminal });
            return { result: terminalResult(terminal) };
          }
          if (event.event === 'throttled') {
            // Pre-start retry notice (may precede `start`; no job id in payload).
            if (parsed.seq !== null) await outboxCtx.setLastEventId(parsed.seq);
            continue;
          }
          if (event.event === 'snapshot') {
            // Terminal replay for a job-less action (e.g. cancel): nothing to mirror.
            if (parsed.seq !== null) await outboxCtx.setLastEventId(parsed.seq);
            continue;
          }
          throw new StreamProtocolError(
            `Action stream event "${event.event}" arrived without a job id`,
          );
        }
        if (jobId !== nextJobId) {
          jobId = nextJobId;
          await outboxCtx.setJobId(nextJobId);
        }
        if (!session) {
          session = await StreamSession.open({
            jobId: nextJobId,
            chatId,
            operation: event.event === 'start' ? event.operation : null,
            kind: jobKindForActionType(row.actionType),
            owner,
          });
          const registeredTask: JobTask = {
            promise: deferred.promise,
            controller,
            chatId,
            loop: false,
          };
          task = registeredTask;
          if (!jobTasks.has(nextJobId)) jobTasks.set(nextJobId, registeredTask);
        }
        const applied = await session.apply(event, parsed.seq);
        if (parsed.seq !== null && event.event !== 'delta') {
          await outboxCtx.setLastEventId(parsed.seq);
        }
        if (applied.terminal) {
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
      if (task && jobId && jobTasks.get(jobId) === task) jobTasks.delete(jobId);
    }
  } finally {
    activeStreamAborts.delete(controller);
  }
}

function jobKindForActionType(actionType: string): string {
  switch (actionType) {
    case 'regenerate':
      return 'regenerate';
    case 'continue':
      return 'continue';
    case 'image':
    case 'image.regenerate':
      return 'image';
    case 'image.generate':
      return 'entity_image';
    case 'card':
      return 'guided';
    case 'party':
      return 'regenerate';
    case 'send':
    default:
      return 'reply';
  }
}

const reconciledJobs = new Set<string>();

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
  if (!chatId || !shouldReconcileChatOnJob(info)) return;
  if (reconciledJobs.has(key)) return;
  reconciledJobs.add(key);
  if (reconciledJobs.size > 256) {
    const oldest = reconciledJobs.values().next().value;
    if (oldest !== undefined) reconciledJobs.delete(oldest);
  }
  void resyncChat(chatId).catch(async (err: unknown) => {
    await setStatus({ error: errorToShape(err) });
  });
}

const outboxExecutor: OutboxExecutor = {
  isPaused: () => status.state !== 'authenticated',
  execute: async (row, ctx) => {
    if (status.state !== 'authenticated') {
      throw new ApiError({
        status: 401,
        code: 'unauthorized',
        message: 'Session expired; outbox paused',
        retryable: false,
      });
    }
    if (row.intentKind === 'action-stream') {
      return executeStreamAction(row, ctx);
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
    });
    return { result };
  },
  onConflict: async (row, error) => handleUiStateConflict(row, error),
  onJobLost: async (row, error) => {
    const job = row.jobId ? await db.jobs.get(row.jobId) : undefined;
    const chatId = row.chatId ?? job?.chatId ?? null;
    if (row.jobId) await handleJobLost(row.jobId, chatId, error);
    else if (chatId) await resyncChat(chatId);
  },
  onSettled: async (event) => {
    await handleOutboxSettled(event);
  },
};

// --- Drain scheduling -------------------------------------------------------

let activeDrainPasses = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimerAt = 0;

async function scheduleRetryTimer(): Promise<void> {
  if (status.state !== 'authenticated') return;
  const pending = await db.outbox
    .filter((row) => row.state === 'pending' && row.retryAt !== undefined)
    .toArray();
  let earliest = Number.POSITIVE_INFINITY;
  for (const row of pending) {
    if (row.retryAt !== undefined && row.retryAt < earliest) earliest = row.retryAt;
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

function scheduleSoon(): void {
  if (retryTimer !== null && retryTimerAt <= Date.now() + 300) return;
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimerAt = Date.now() + 300;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryTimerAt = 0;
    kickDrain();
  }, 300);
}

function kickDrain(): void {
  if (status.state !== 'authenticated') return;
  if (activeDrainPasses >= 4) {
    scheduleSoon();
    return;
  }
  activeDrainPasses++;
  void drainOutbox(outboxExecutor, { activeTokens })
    .catch(async (err: unknown) => {
      await setStatus({
        online: err instanceof ApiError ? !err.network : status.online,
        error: errorToShape(err),
      });
    })
    .finally(() => {
      activeDrainPasses--;
      void scheduleRetryTimer().catch((err: unknown) => {
        void setStatus({ error: errorToShape(err) });
      });
    });
}

// --- Capabilities / auth / boot --------------------------------------------

async function ensureCapabilities(): Promise<boolean> {
  const capabilities = await requestRoute<CapabilitiesResponse>('capabilities.get');
  await setMeta(META_CAPABILITIES, capabilities);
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
  return true;
}

let authRefreshRunning = false;

async function refreshAuth(opts: { forceResync?: boolean } = {}): Promise<void> {
  if (authRefreshRunning) return;
  authRefreshRunning = true;
  try {
    if (!status.capabilities) {
      const ok = await ensureCapabilities();
      if (!ok) return;
    }
    let authStatus = await requestRoute<AuthStatusResponse>('auth.status');
    let account: Account | null = null;
    if (authStatus.authenticated) {
      try {
        const res = await requestRoute<AccountResponse>('account.get');
        account = res.account;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          authStatus = { ...authStatus, authenticated: false, account: null };
          account = null;
        } else {
          throw err;
        }
      }
    }
    await setMeta(META_AUTH_STATUS, authStatus);
    if (account) await setMeta(META_ACCOUNT, account);
    else await deleteMeta(META_ACCOUNT);

    const prev = status;
    const wasAuthenticated = prev.state === 'authenticated';
    const authenticated = authStatus.authenticated;
    const stepUpRequired = !authenticated && authStatus.step_up_required === true;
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
      account,
      authMode: authStatus.mode,
      hasAccounts: authStatus.has_accounts,
      setupAllowed: authStatus.setup_allowed,
      needsSetup,
      error: null,
      online: true,
    });

    // Step-up: stop feed/jobs, drop profile caches and the hydration marker,
    // keep the outbox paused; successful auth.stepUp -> refreshAuth rehydrates.
    if (!authenticated) {
      stopFeed();
      stopAllJobTasks();
      if (wasAuthenticated) {
        await clearProfileCaches();
        await deleteMeta(META_UI_STATE_CURSOR);
      }
      await deleteMeta(META_UI_STATE_HYDRATED);
      return;
    }

    const accountChanged = prev.account?.id !== (account?.id ?? null);
    if (!wasAuthenticated || accountChanged || opts.forceResync) {
      stopFeed();
      stopAllJobTasks();
      try {
        await deleteMeta(META_UI_STATE_HYDRATED);
        await readUiState({ replace: true });
        await setMeta(META_UI_STATE_HYDRATED, Date.now());
      } catch (err) {
        await setStatus({
          online: err instanceof ApiError ? !err.network : status.online,
          error: errorToShape(err),
        });
      }
      startFeed();
      await attachActiveJobs();
    } else {
      startFeed();
    }
    kickDrain();
  } catch (err) {
    await setStatus({
      state: status.state === 'booting' ? 'error' : status.state,
      online: err instanceof ApiError ? !err.network : status.online,
      error: errorToShape(err),
    });
  } finally {
    authRefreshRunning = false;
  }
}

async function runBoot(): Promise<boolean> {
  await db.open();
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
  try {
    await reclaimAllInflight();
  } catch (err) {
    await setStatus({ error: errorToShape(err) });
  }
  const compatible = await ensureCapabilities();
  if (!compatible) return false;
  await refreshAuth();
  return status.state !== 'error';
}

async function runBootWithStatus(): Promise<boolean> {
  try {
    return await runBoot();
  } catch (err) {
    await setStatus({
      state: 'error',
      error: errorToShape(err),
      online: err instanceof ApiError ? !err.network : status.online,
    });
    return false;
  }
}

function ensureBoot(): Promise<void> {
  return boot.ensure();
}

onSessionExpired(() => {
  if (!authRefreshRunning) {
    void refreshAuth();
  }
});

const rpcMethods = createRpcMethods();

const ctx: WorkerContext = {
  ready: async () => {
    await ensureBoot();
    return status;
  },
  getStatus: () => status,
  refreshAuth,
  kickDrain,
  openChat: async (chatId: string): Promise<ChatStateResponse> => {
    const state = await resyncChat(chatId);
    for (const job of state.jobs) {
      if (isLiveJobState(job.state)) {
        // The snapshot already reconciled the chat; avoid a duplicate resync
        // from the background attach for destructive jobs.
        if (shouldReconcileChatOnJob({ kind: job.kind })) reconciledJobs.add(job.id);
        startJobBackground(job.id, job.chat_id ?? chatId);
      }
    }
    return state;
  },
  attachJob: async (jobId: string, chatId?: string | null) => {
    const job = await db.jobs.get(jobId);
    maybeReconcileDestructiveJob(jobId, chatId ?? job?.chatId ?? null, {
      kind: job?.kind,
    });
    startJobBackground(jobId, chatId ?? null);
  },
};

// --- Port protocol ----------------------------------------------------------

async function handlePortMessage(port: MessagePort, raw: unknown): Promise<void> {
  if (!raw || typeof raw !== 'object') return;
  const message = raw as TabToWorkerMessage;
  if (message.kind === 'outbox-nudge') {
    kickDrain();
    return;
  }
  if (message.kind !== 'rpc') return;
  const request = message as RpcRequest;
  try {
    await ensureBoot();
    const data = await rpcMethods(request.method, request.params, ctx);
    const response: RpcResponse = {
      kind: 'rpc-result',
      id: request.id,
      ok: true,
      data: toCloneSafe(data, 'response'),
    };
    port.postMessage(response);
  } catch (err) {
    const response: RpcResponse = {
      kind: 'rpc-result',
      id: request.id,
      ok: false,
      error: errorToShape(err),
    };
    port.postMessage(response);
  }
}

function attachPort(port: MessagePort): void {
  if (!ports.has(port)) {
    ports.add(port);
    try {
      port.postMessage({ kind: 'status', status } satisfies StatusPushMessage);
    } catch {
      ports.delete(port);
      return;
    }
  }
  port.onmessage = (event: MessageEvent) => {
    void handlePortMessage(port, event.data);
  };
  try {
    port.start();
  } catch {
    // onmessage assignment already starts the port in some implementations.
  }
}

interface SharedWorkerScopeLike {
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
  scope.onconnect = (event: MessageEvent) => {
    for (const port of event.ports) attachPort(port);
    void ensureBoot();
  };
}

if (isWorkerRuntime()) {
  bootstrapWorker();
}

// Helper exported for diagnostics/tests without starting a worker in Node.
export { errorShapeMessage };
