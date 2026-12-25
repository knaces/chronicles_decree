import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db, chatLastSeqKey, jobChatKey, jobCursorKey } from '../db';
import type { JobDoc } from '../db';
import { removeChatLocal } from '../resync';
import type { OutboxExecutionContext, OutboxRow } from '../outbox';
import {
  executeStreamAction,
  maybeReconcileDestructiveJob,
  reconciledJobChat,
  startJobBackground,
  stopAllJobTasks,
  stopChatJobs,
} from '../worker';
import { jsonResponse, makeChat, makeChatState, makeJob, makeRow, sseResponse } from './fixtures';

function jobDoc(id: string, chatId: string): JobDoc {
  return {
    ...makeJob({ id, chat_id: chatId, state: 'running' }),
    chatId,
    localUpdatedAt: 1,
  };
}

function pendingAbortPromise(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    if (!signal) return;
    const abort = (): void => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

function actionRow(chatId: string, seq: number): OutboxRow {
  return {
    seq,
    messageKey: `chat:${chatId}:send:${seq}`,
    group: `chat:${chatId}:turn`,
    intentKind: 'action-stream',
    method: 'POST',
    path: `/chats/${chatId}/actions`,
    actionType: 'send',
    payload: {},
    chatId,
    state: 'inflight',
    attempts: 0,
    createdAt: 1,
    updatedAt: 1,
  };
}

const stubOutboxCtx: OutboxExecutionContext = {
  leaseToken: 'lease:test',
  signal: new AbortController().signal,
  renewLease: async () => true,
  setJobId: async () => undefined,
  setActionId: async () => undefined,
  setLastEventId: async () => undefined,
};

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  stopAllJobTasks();
  vi.unstubAllGlobals();
});

describe('failure before the job starts', () => {
  const failure = { job_id: 'j1', error: 'Bad Request: no such model', code: 'upstream' };

  function stubFailure() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse([`id: 1\nevent: error\ndata: ${JSON.stringify(failure)}\n\n`])),
    );
    return { ...stubOutboxCtx, setJobId: vi.fn(async () => undefined), setLastEventId: vi.fn(async () => undefined) };
  }

  it('fails a send as never accepted, with the reason', async () => {
    const ctx = stubFailure();
    await expect(executeStreamAction(actionRow('c1', 1), ctx)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'upstream',
      message: failure.error,
      retryable: false,
    });
    expect(ctx.setJobId).not.toHaveBeenCalled();
    expect(ctx.setLastEventId).toHaveBeenCalledWith(1);
  });

  it('settles a send stopped before the start without a job id', async () => {
    const ctx = stubFailure();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(['id: 1\nevent: cancelled\ndata: {"job_id":"j1"}\n\n'])),
    );
    await expect(executeStreamAction(actionRow('c1', 1), ctx)).resolves.toMatchObject({
      result: { kind: 'cancelled', jobId: 'j1' },
    });
    expect(ctx.setJobId).not.toHaveBeenCalled();
  });

  it('records other actions as a failed job', async () => {
    await executeStreamAction({ ...actionRow('c1', 1), actionType: 'continue' }, stubFailure());
    expect(await db.jobs.get('j1')).toMatchObject({
      chatId: 'c1',
      state: 'error',
      error: failure.error,
      code: 'upstream',
    });
  });
});

describe('a reply the server is still writing', () => {
  const start = `id: 1\nevent: start\ndata: ${JSON.stringify({
    job_id: 'j1',
    action_id: 'a1',
    chat_id: 'c1',
    operation: 'send',
    stages: [],
  })}\n\n`;
  const detached = { name: 'ApiError', code: 'network', retryable: true };

  /** Answers the send with `start`, then hands over the open body. */
  function openReply() {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal('fetch', async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller;
          controller.enqueue(new TextEncoder().encode(start));
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    });
    const setJobId = vi.fn(async () => undefined);
    const sent = executeStreamAction(actionRow('c1', 1), { ...stubOutboxCtx, setJobId }).then(
      () => 'ok',
      (err: unknown) => err,
    );
    return { sent, setJobId, breakConnection: () => body.error(new TypeError('network error')) };
  }

  it('is attached to again when the connection breaks', async () => {
    const { sent, setJobId, breakConnection } = openReply();
    await vi.waitFor(() => expect(setJobId).toHaveBeenCalledWith('j1'));
    breakConnection();
    expect(await sent).toMatchObject(detached);
  });

  it('is attached to again after a resync let go of it', async () => {
    const { sent, setJobId } = openReply();
    await vi.waitFor(() => expect(setJobId).toHaveBeenCalledWith('j1'));
    stopAllJobTasks();
    expect(await sent).toMatchObject(detached);
  });
});

describe('worker per-chat stop', () => {
  it('stopChatJobs aborts matching job tasks, awaits them, leaves other chats running, and is idempotent', async () => {
    const signals = new Map<string, AbortSignal>();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chats/c1/state') || url.endsWith('/chats/c2/state')) {
        const id = url.includes('/chats/c2/') ? 'c2' : 'c1';
        return Promise.resolve(
          jsonResponse(makeChatState({ chat: makeChat({ id }), rows: [], jobs: [] })),
        );
      }
      const match = /\/jobs\/([^/]+)\/events$/.exec(url);
      if (match?.[1]) {
        const signal = init?.signal;
        if (signal) signals.set(match[1], signal);
        return pendingAbortPromise(signal);
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await db.jobs.bulkPut([jobDoc('j1', 'c1'), jobDoc('j2', 'c2'), jobDoc('j3', 'c1')]);
    startJobBackground('j1', 'c1');
    startJobBackground('j2', 'c2');
    // No explicit chat id: resolves the chat from the job mirror before streaming.
    startJobBackground('j3');
    await vi.waitFor(() => expect(signals.size).toBe(3));

    maybeReconcileDestructiveJob('reconcile:c1', 'c1', { kind: 'regenerate' });
    maybeReconcileDestructiveJob('reconcile:c2', 'c2', { kind: 'regenerate' });
    expect(reconciledJobChat('reconcile:c1')).toBe('c1');
    expect(reconciledJobChat('reconcile:c2')).toBe('c2');
    await vi.waitFor(async () => {
      expect(await db.chats.get('c1')).toBeDefined();
      expect(await db.chats.get('c2')).toBeDefined();
    });

    const callsBeforeStop = fetchMock.mock.calls.length;
    await stopChatJobs('c1');

    expect(signals.get('j1')?.aborted).toBe(true);
    expect(signals.get('j3')?.aborted).toBe(true);
    expect(signals.get('j2')?.aborted).toBe(false);
    expect(reconciledJobChat('reconcile:c1')).toBeUndefined();
    expect(reconciledJobChat('reconcile:c2')).toBe('c2');
    expect(fetchMock.mock.calls.length).toBe(callsBeforeStop);

    // Idempotent: unknown chat and a repeated stop for the same chat are no-ops.
    await stopChatJobs('missing-chat');
    await stopChatJobs('c1');
    expect(signals.get('j2')?.aborted).toBe(false);

    await stopChatJobs('c2');
    expect(signals.get('j2')?.aborted).toBe(true);
    expect(reconciledJobChat('reconcile:c2')).toBeUndefined();
  });

  it('stopChatJobs aborts pending action-stream controllers for the chat and awaits settlement', async () => {
    const signals = new Map<string, AbortSignal>();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const chatId = url.endsWith('/chats/c1/actions')
        ? 'c1'
        : url.endsWith('/chats/c2/actions')
          ? 'c2'
          : null;
      if (!chatId) throw new Error(`unexpected fetch ${url}`);
      const signal = init?.signal;
      if (signal) signals.set(chatId, signal);
      return pendingAbortPromise(signal);
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = executeStreamAction(actionRow('c1', 1), stubOutboxCtx).then(
      () => 'ok',
      (err: unknown) => err,
    );
    const second = executeStreamAction(actionRow('c2', 2), stubOutboxCtx).then(
      () => 'ok',
      (err: unknown) => err,
    );
    await vi.waitFor(() => expect(signals.size).toBe(2));

    await stopChatJobs('c1');
    const firstResult = await first;
    expect(firstResult).toMatchObject({
      name: 'ApiError',
      code: 'chat_deleted',
      retryable: false,
    });
    expect(signals.get('c1')?.aborted).toBe(true);
    expect(signals.get('c2')?.aborted).toBe(false);
    expect(fetchMock.mock.calls).toHaveLength(2);

    await stopChatJobs('c2');
    const secondResult = await second;
    expect(secondResult).toMatchObject({ name: 'ApiError', code: 'chat_deleted' });
    expect(signals.get('c2')?.aborted).toBe(true);
  });

  it('awaits aborted stream tasks before cleanup so late frames never recreate deleted chat rows/jobs/live/meta and the chat is never resynced', async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let jobEventsCalls = 0;
    let stateCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/jobs/j1/events')) {
        jobEventsCalls++;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
        });
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        );
      }
      if (url.endsWith('/chats/c1/state')) {
        stateCalls++;
        return Promise.resolve(
          jsonResponse(
            makeChatState({ chat: makeChat({ id: 'c1' }), rows: [], images: [], jobs: [] }),
          ),
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await db.chats.put({
      ...makeChat({ id: 'c1' }),
      settings: { values: {}, revision: 0, updated_at: 1 },
      has_more_rows: false,
      has_more_images: false,
      synced_at: 1,
    });
    await db.jobs.put(jobDoc('j1', 'c1'));
    await db.meta.bulkPut([
      { key: chatLastSeqKey('c1'), value: 5, updatedAt: 1 },
      { key: jobCursorKey('j1'), value: 5, updatedAt: 1 },
      { key: jobChatKey('j1'), value: 'c1', updatedAt: 1 },
    ]);

    startJobBackground('j1', 'c1');
    await vi.waitFor(() => expect(jobEventsCalls).toBe(1));
    await vi.waitFor(() => expect(streamController).not.toBeNull());

    const encoder = new TextEncoder();
    streamController!.enqueue(
      encoder.encode(
        `id: 1\nevent: start\ndata: ${JSON.stringify({
          job_id: 'j1',
          action_id: 'a1',
          chat_id: 'c1',
          operation: 'send',
          stages: [{ stage: 'main', kind: 'main', role: 'assistant', position: 10 }],
        })}\n\n`,
      ),
    );
    await vi.waitFor(async () => expect(await db.live.get('j1')).toBeDefined());
    expect(await db.meta.get(chatLastSeqKey('c1'))).toBeDefined();

    // Queue a terminal frame and immediately abort: the aborted task must not
    // apply it after cleanup ran.
    streamController!.enqueue(
      encoder.encode(
        `id: 2\nevent: job_done\ndata: ${JSON.stringify({ job_id: 'j1', outcome: { ok: true } })}\n\n`,
      ),
    );
    await stopChatJobs('c1');
    await removeChatLocal('c1');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(await db.chats.get('c1')).toBeUndefined();
    expect(await db.rows.count()).toBe(0);
    expect(await db.images.count()).toBe(0);
    expect(await db.jobs.get('j1')).toBeUndefined();
    expect(await db.live.get('j1')).toBeUndefined();
    expect(await db.meta.get(chatLastSeqKey('c1'))).toBeUndefined();
    expect(await db.meta.get(jobCursorKey('j1'))).toBeUndefined();
    expect(await db.meta.get(jobChatKey('j1'))).toBeUndefined();
    expect(jobEventsCalls).toBe(1);
    expect(stateCalls).toBe(0);
  });
});

describe('worker action-stream lease loss', () => {
  it('aborts a pending action request on lease-loss signal and rejects LeaseLost without writes', async () => {
    const lease = new AbortController();
    const ctx: OutboxExecutionContext = {
      ...stubOutboxCtx,
      signal: lease.signal,
      renewLease: async () => false,
    };
    let requestSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chats/c1/actions')) {
        requestSignal = init?.signal;
        return pendingAbortPromise(init?.signal);
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = executeStreamAction(actionRow('c1', 1), ctx).then(
      () => 'ok',
      (err: unknown) => err,
    );
    await vi.waitFor(() => expect(requestSignal).toBeDefined());
    lease.abort();
    const result = await pending;
    expect(result).toMatchObject({ name: 'LeaseLost', code: 'lease_lost' });
    expect(requestSignal?.aborted).toBe(true);
    expect(await db.live.count()).toBe(0);
    expect(await db.jobs.count()).toBe(0);
    expect(await db.rows.count()).toBe(0);
    expect(await db.meta.count()).toBe(0);
  });

  it('refreshes restored rows from the snapshot when a destructive job ends', async () => {
    let stateCalls = 0;
    const frame = (id: number, event: string, data: unknown) =>
      `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/chats/c1/actions')) {
        return Promise.resolve(
          sseResponse([
            frame(1, 'start', {
              job_id: 'j1',
              action_id: 'a1',
              chat_id: 'c1',
              operation: 'regenerate',
              stages: [],
            }),
            frame(2, 'job_done', { job_id: 'j1', outcome: { ok: false } }),
          ]),
        );
      }
      if (url.endsWith('/chats/c1/state')) {
        stateCalls += 1;
        // The job-start snapshot sees the deleted tail; the next one the restore.
        const restored = stateCalls > 1;
        return Promise.resolve(
          jsonResponse(
            makeChatState({
              chat: makeChat({ id: 'c1' }),
              rows: restored ? [makeRow({ id: 'r1' })] : [],
              jobs: [],
            }),
          ),
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await executeStreamAction({ ...actionRow('c1', 1), actionType: 'regenerate' }, stubOutboxCtx);
    await vi.waitFor(async () => {
      expect(await db.rows.toArray()).toHaveLength(1);
    });
    expect(stateCalls).toBe(2);
  });

  it('stops applying stream frames after lease loss and never persists the queued terminal', async () => {
    const lease = new AbortController();
    const ctx: OutboxExecutionContext = {
      ...stubOutboxCtx,
      signal: lease.signal,
      renewLease: async () => false,
    };
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let requestSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chats/c1/actions')) {
        requestSignal = init?.signal;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
        });
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = executeStreamAction(actionRow('c1', 1), ctx).then(
      () => 'ok',
      (err: unknown) => err,
    );
    await vi.waitFor(() => expect(streamController).not.toBeNull());
    const encoder = new TextEncoder();
    streamController!.enqueue(
      encoder.encode(
        `id: 1\nevent: start\ndata: ${JSON.stringify({
          job_id: 'j1',
          action_id: 'a1',
          chat_id: 'c1',
          operation: 'send',
          stages: [],
        })}\n\n`,
      ),
    );
    await vi.waitFor(async () => expect(await db.live.get('j1')).toBeDefined());
    streamController!.enqueue(
      encoder.encode(
        `id: 2\nevent: job_done\ndata: ${JSON.stringify({ job_id: 'j1', outcome: { ok: true } })}\n\n`,
      ),
    );
    lease.abort();
    const result = await pending;
    expect(result).toMatchObject({ name: 'LeaseLost', code: 'lease_lost' });
    expect(requestSignal?.aborted).toBe(true);
    expect(await db.live.get('j1')).toBeDefined();
    expect((await db.jobs.get('j1'))?.state).toBe('running');
    expect(await db.rows.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});
