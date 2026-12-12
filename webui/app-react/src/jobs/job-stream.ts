// Per-job SSE subscription (ui-composer-jobs.md 5.9.1, 4.1, section 6 Phase 1).
// One connection per live job in the shell; frames are forwarded untouched
// because the reducer owns every event name.
// Load-bearing rules:
// - `GET /chats/{id}/jobs/{jobID}/events` has NO epoch parameter and no
//   `sync_snapshot`; resume is `?after=<last id>` plus the synthetic
//   `snapshot` frame (a ring loss), which is forwarded, not acted on here.
// - Backoff 500 ms, factor 2, cap 15 s; the attempt counter resets on the
//   first frame of a connection. `job_done` stops reconnecting, and a 404
//   (server pruned the job) stops too: the poller closes the record.

import { ApiError, streamSSE } from "../api/http";
import type { SseFrame } from "../api/http";
import { jobStore } from "./job-store";
import type { JobStore } from "./job-store";

export type JobStreamStatus = "connecting" | "live" | "reconnecting" | "closed";

export interface JobStreamOptions {
  chatId: number;
  jobId: string;
  onFrame: (event: string, data: unknown, id: number | null) => void;
  onStatus?: (status: JobStreamStatus) => void;
  retryBaseMs?: number;
  retryMaxMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface JobStreamHandle {
  close(): void;
}

const DEFAULT_RETRY_BASE_MS = 500;
const DEFAULT_RETRY_MAX_MS = 15_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseEventId(raw: string | null): number | null {
  if (raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function parseEventData(raw: string): unknown {
  if (raw === "") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * Opens one job stream and heals it until `job_done` or `close()`. The
 * returned handle is safe to close at any time.
 */
export function connectJobStream(options: JobStreamOptions): JobStreamHandle {
  const base = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  const max = options.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
  const sleep = options.sleep ?? defaultSleep;
  const controller = new AbortController();
  let closed = false;
  let finished = false;
  let lastId: number | null = null;
  let attempts = 0;
  let status: JobStreamStatus | null = null;

  const announce = (next: JobStreamStatus): void => {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  };

  const url = (): string => {
    const after = lastId === null ? 0 : lastId;
    return `/chats/${options.chatId}/jobs/${encodeURIComponent(options.jobId)}/events?after=${after}`;
  };

  const run = async (): Promise<void> => {
    announce("connecting");
    while (!closed && !finished) {
      let sawFrame = false;
      try {
        await streamSSE(url(), {
          signal: controller.signal,
          onEvent: (frame: SseFrame) => {
            if (!sawFrame) {
              sawFrame = true;
              attempts = 0;
              announce("live");
            }
            const id = parseEventId(frame.id);
            if (id !== null) lastId = id;
            options.onFrame(frame.event, parseEventData(frame.data), id);
            if (frame.event === "job_done") {
              finished = true;
              controller.abort();
            }
          },
        });
      } catch (error) {
        // 404: the server pruned the job; the poller closes the record.
        if (error instanceof ApiError && error.status === 404) finished = true;
      }
      if (closed || finished) break;
      announce("reconnecting");
      const delay = Math.min(max, base * 2 ** attempts);
      attempts += 1;
      await sleep(delay);
      if (closed || finished) break;
    }
    announce("closed");
  };

  void run();

  return {
    close(): void {
      if (closed) return;
      closed = true;
      controller.abort();
      announce("closed");
    },
  };
}

const ATTEMPT_PREFIX = "attempt:";

export interface JobStreamsOptions {
  jobs?: JobStore;
  /** Test seam: the default is `connectJobStream`. */
  connect?: (options: JobStreamOptions) => JobStreamHandle;
}

export interface JobStreamsHandle {
  close(): void;
}

interface OpenStream {
  chatId: number;
  handle: JobStreamHandle;
}

/**
 * Store-driven manager: one stream per live server-id job, opened when a record
 * becomes live and closed when it leaves the live set.
 * Load-bearing rules:
 * - No second state: the live set is derived from `JobStoreState` on every
 *   change, so a terminal record (`job_done` included) closes its stream;
 *   `job_done` also self-terminates the connection, making the close a no-op.
 * - `attempt:<requestId>` records are client-only and a record without a
 *   numeric `chatId` (entity images) has no route, so neither is streamed.
 * - Frames are forwarded untouched; the reducer owns every event name.
 */
export function startJobStreams(options: JobStreamsOptions = {}): JobStreamsHandle {
  const jobs = options.jobs ?? jobStore;
  const connect = options.connect ?? connectJobStream;
  const streams = new Map<string, OpenStream>();
  let closed = false;

  const sync = (): void => {
    if (closed) return;
    const state = jobs.getState();
    const live = new Map<string, number>();
    for (const id of state.order) {
      const record = state.byId[id];
      if (!record) continue;
      if (record.chatId === null || record.chatId <= 0) continue;
      if (record.phase !== "queued" && record.phase !== "running") continue;
      if (record.id.startsWith(ATTEMPT_PREFIX)) continue;
      live.set(record.id, record.chatId);
    }
    for (const [id, open] of streams) {
      if (live.get(id) === open.chatId) continue;
      open.handle.close();
      streams.delete(id);
    }
    for (const [id, chatId] of live) {
      if (streams.has(id)) continue;
      const handle = connect({
        chatId,
        jobId: id,
        onFrame: (event, data) => {
          jobs.applyFrame(event, data);
        },
      });
      streams.set(id, { chatId, handle });
    }
  };

  const unsubscribe = jobs.subscribe(sync);
  sync();

  return {
    close(): void {
      if (closed) return;
      closed = true;
      unsubscribe();
      for (const open of streams.values()) open.handle.close();
      streams.clear();
    },
  };
}
