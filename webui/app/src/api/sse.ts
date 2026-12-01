// SSE helpers: the reply stream is a POST (fetch + ReadableStream);
// replay/catch-up is a plain GET (EventSource).
import type { ChatSyncEvent, JobView } from "./types";
import { ApiError, unwrapError } from "./client";
import { logLine } from "../state/log";
import {
  beginCapture,
  bindCaptureJob,
  finishCapture,
  recordCapture,
} from "../state/capture";
import { errorMessage } from "./errors";

export interface SSEEvent {
  id: number;
  event: string;
  data: string;
}

/** Parses one complete SSE frame ("id: ..\nevent: ..\ndata: .."). */
export function parseFrame(raw: string): SSEEvent | null {
  const lines = raw.split("\n");
  let id = 0;
  let event = "message";
  const data: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    const idx = line.indexOf(":");
    const field = idx === -1 ? line : line.slice(0, idx);
    const value = idx === -1 ? "" : line.slice(idx + 1).replace(/^ /, "");
    switch (field) {
      case "id":
        id = Number(value) || 0;
        break;
      case "event":
        event = value;
        break;
      case "data":
        data.push(value);
        break;
    }
  }
  if (data.length === 0) return null;
  return { id, event, data: data.join("\n") };
}

/** Streams an SSE response, invoking onEvent per frame. */
export async function streamSSE(
  body: ReadableStream<Uint8Array>,
  onEvent: (ev: SSEEvent) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const ev = parseFrame(raw);
      if (ev) onEvent(ev);
    }
  }
}

export interface ReplyHandlers {
  onQueued?: (job: JobView) => void;
  onSnapshot?: (
    job: JobView,
    buffers: Record<string, string>,
    reasoning?: Record<string, string>,
  ) => void;
  onThrottled?: (info: { retryAfter: number; attempt: number; maxAttempts: number; networkIssue: boolean }) => void;
  onStart?: (member: number) => void;
  onDelta?: (text: string, member: number) => void;
  onReasoning?: (text: string, member: number) => void;
  onDone?: (
    text: string,
    swipe: { index: number; total: number } | undefined,
    member: number,
  ) => void;
  onError?: (message: string, code?: string) => void;
  onCancelled?: (job: JobView) => void;
  onJobDone?: (job: JobView) => void;
  onPartyStart?: (member: number) => void;
  onPartyDelta?: (text: string, member: number) => void;
  onRetract?: (chars: number, member: number) => void;
  onPartyRetract?: (chars: number, member: number) => void;
  onPartyReasoning?: (text: string, member: number) => void;
  onPartyDone?: (
    text: string,
    swipe: { index: number; total: number } | undefined,
    member: number,
  ) => void;
  onPartyError?: (message: string, member: number, code?: string) => void;
}

function requestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `req_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException("aborted", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

interface JobStartRequest {
  chatId: number;
  path: string;
  body: unknown;
  /** Fallback error prefix and activity-log label ("reply", "continue", …). */
  label: string;
  handlers: ReplyHandlers;
  signal?: AbortSignal;
}

/** Starts one job and attaches to its resumable stream (shared shape). */
async function startJob(req: JobStartRequest): Promise<void> {
  const captureKey = beginCapture({
    chatId: req.chatId,
    kind: req.label,
    path: req.path,
    request: req.body,
  });
  let res: Response;
  try {
    res = await fetch(req.path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(req.body),
      signal: req.signal,
    });
  } catch (err) {
    const message = errorMessage(err);
    const aborted = err instanceof Error && err.name === "AbortError";
    finishCapture(captureKey, aborted ? "cancelled" : "error", message);
    throw err;
  }
  if (!res.ok) {
    const { message, code } = await unwrapError(res, `${req.label}: ${res.status}`);
    logLine("error", "sse", `${req.label} rejected: ${message}`, req.chatId);
    finishCapture(captureKey, "error", message);
    req.handlers.onError?.(message, code);
    throw new ApiError(res.status, message, code);
  }
  const data = (await res.json()) as { job: JobView };
  logLine("debug", "sse", `${req.label} queued job ${data.job.id}`, req.chatId);
  bindCaptureJob(captureKey, data.job.id);
  req.handlers.onQueued?.(data.job);
  await attachJob(req.chatId, data.job, req.handlers, 0, req.signal, captureKey);
}

/** Starts a reply/regenerate job and attaches to its resumable stream. */
export async function streamReply(
  chatId: number,
  mode: "reply" | "regenerate",
  text: string | undefined,
  handlers: ReplyHandlers,
  target = 0,
  signal?: AbortSignal,
): Promise<void> {
  const id = requestId();
  const endpoint = mode === "reply" ? "reply" : "regenerate";
  const body = mode === "reply" ? { text, request_id: id } : { turn_id: target, request_id: id };
  logLine(
    "info",
    "sse",
    `${endpoint} requested (chat ${chatId}${mode === "regenerate" ? `, turn ${target}` : ""})`,
    chatId,
  );
  await startJob({
    chatId,
    path: `/chats/${chatId}/${endpoint}`,
    body,
    label: endpoint,
    handlers,
    signal,
  });
}

/** Mirrors one job frame into the client activity log. */
function logSSEEvent(
  chatId: number,
  jobId: string,
  event: string,
  payload: Record<string, unknown>,
  member: number,
): void {
  const textLen = String(payload.text ?? "").length;
  const at = member ? ` member ${member}` : "";
  switch (event) {
    case "delta":
    case "party_delta":
    case "reasoning":
    case "party_reasoning":
      logLine("debug", "sse", `job ${jobId} ${event} +${textLen} chars${at}`, chatId);
      return;
    case "start":
    case "party_start":
      logLine("info", "sse", `job ${jobId} ${event}${at}`, chatId);
      return;
    case "done":
    case "party_done":
      logLine("info", "sse", `job ${jobId} ${event}${at} (${textLen} chars)`, chatId);
      return;
    case "cancelled":
      logLine("warn", "sse", `job ${jobId} cancelled`, chatId);
      return;
    case "job_done":
      logLine("debug", "sse", `job ${jobId} finished`, chatId);
      return;
    case "error":
      logLine("error", "sse", `job ${jobId} error: ${String(payload.error ?? "reply failed")}`, chatId);
      return;
    case "party_error":
      logLine("error", "sse", `job ${jobId} party error${at}: ${String(payload.error ?? "failed")}`, chatId);
      return;
    case "throttled":
      logLine(
        "warn",
        "sse",
        `job ${jobId} throttled: retry in ${Number(payload.retry_after ?? 0)}s (attempt ${Number(payload.attempt ?? 0)}/${Number(payload.max_attempts ?? 0)})`,
        chatId,
      );
      return;
    case "snapshot":
      logLine("debug", "sse", `job ${jobId} snapshot`, chatId);
      return;
    default:
      logLine("debug", "sse", `job ${jobId} ${event}`, chatId);
  }
}

/** Starts a "new message" continuation after the tail and attaches to it. */
export async function streamContinue(
  chatId: number,
  turnId: number,
  handlers: ReplyHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const id = requestId();
  logLine("info", "sse", `continue requested (chat ${chatId}, after turn ${turnId})`, chatId);
  await startJob({
    chatId,
    path: `/chats/${chatId}/continue`,
    body: { turn_id: turnId, request_id: id },
    label: "continue",
    handlers,
    signal,
  });
}

/** Out-of-turn party reactions (no new user prompt or main reply). A member
 * id limits the job to that one member. */
export async function streamParty(
  chatId: number,
  handlers: ReplyHandlers,
  signal?: AbortSignal,
  member = 0,
): Promise<void> {
  const id = requestId();
  logLine("info", "sse", `party generate requested (chat ${chatId}${member ? `, member ${member}` : ""})`, chatId);
  await startJob({
    chatId,
    path: `/chats/${chatId}/party/generate`,
    body: member > 0 ? { request_id: id, member } : { request_id: id },
    label: member > 0 ? `party · member ${member}` : "party",
    handlers,
    signal,
  });
}

/**
 * Attaches to the chat-wide sync stream. The server sends a full
 * `sync_snapshot` when the cursor/epoch cannot be replayed, so the caller can
 * always treat every frame as an ordered event and resync on a gap.
 */
export async function streamChatSyncEvents(
  chatId: number,
  after: number,
  epoch: number,
  onEvent: (ev: ChatSyncEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(
    `/chats/${chatId}/sync/events?after=${after}&epoch=${epoch}`,
    { headers: { Accept: "text/event-stream" }, signal },
  );
  if (!res.ok || !res.body) {
    const { message, code } = await unwrapError(res, `sync: ${res.status}`);
    throw new ApiError(res.status, message, code);
  }
  await streamSSE(res.body, (ev) => {
    const data = ev.data ? (JSON.parse(ev.data) as ChatSyncEvent["data"]) : {};
    onEvent({ seq: ev.id, name: ev.event, data });
  });
}

/** Attaches to one job, replaying from `after` and reconnecting on drops. */
export async function attachJob(
  chatId: number,
  job: JobView,
  handlers: ReplyHandlers,
  after = 0,
  signal?: AbortSignal,
  captureKey?: string,
): Promise<void> {
  const key =
    captureKey ??
    beginCapture({
      chatId,
      kind: "attach",
      path: `/chats/${chatId}/jobs/${encodeURIComponent(job.id)}/events`,
      attached: true,
      jobId: job.id,
    });
  if (!captureKey) bindCaptureJob(key, job.id);
  let cursor = after;
  let backoff = 500;
  for (;;) {
    logLine("debug", "sse", `job ${job.id} attaching (after ${cursor})`, chatId);
    let res: Response;
    try {
      res = await fetch(
        `/chats/${chatId}/jobs/${encodeURIComponent(job.id)}/events?after=${cursor}`,
        { headers: { Accept: "text/event-stream" }, signal },
      );
    } catch (err) {
      const aborted = err instanceof Error && err.name === "AbortError";
      finishCapture(key, aborted ? "cancelled" : "error", errorMessage(err));
      throw err;
    }
    if (!res.ok || !res.body) {
      const { message } = await unwrapError(res, `attach: ${res.status}`);
      logLine("error", "sse", `job ${job.id} attach failed: ${message}`, chatId);
      finishCapture(key, "error", message);
      handlers.onError?.(message);
      throw new Error(message);
    }
    logLine("debug", "sse", `job ${job.id} stream open`, chatId);
    let terminal = false;
    try {
      await streamSSE(res.body, (ev) => {
        cursor = Math.max(cursor, ev.id || 0);
        const payload = ev.data ? (JSON.parse(ev.data) as Record<string, unknown>) : {};
        const m = Number(payload.member ?? 0) || 0;
        logSSEEvent(chatId, job.id, ev.event, payload, m);
        recordCapture(key, ev.event, payload, m);
        switch (ev.event) {
        case "queued":
          if (payload.job) handlers.onQueued?.(payload.job as JobView);
          break;
        case "snapshot": {
          const snap = payload.snapshot as
            | { job?: JobView; buffers?: Record<string, string>; reasoning?: Record<string, string> }
            | undefined;
          if (snap?.job) handlers.onSnapshot?.(snap.job, snap.buffers ?? {}, snap.reasoning ?? {});
          break;
        }
        case "start":
          handlers.onStart?.(m);
          break;
        case "reasoning":
          handlers.onReasoning?.(String(payload.text ?? ""), m);
          break;
        case "delta":
          handlers.onDelta?.(String(payload.text ?? ""), m);
          break;
        case "retract":
          handlers.onRetract?.(Number(payload.chars ?? 0) || 0, m);
          break;
        case "done": {
          const swipe = payload.swipe as { index: number; total: number } | undefined;
          handlers.onDone?.(String(payload.text ?? ""), swipe, m);
          break;
        }
        case "party_start":
          handlers.onPartyStart?.(m);
          break;
        case "party_delta":
          handlers.onPartyDelta?.(String(payload.text ?? ""), m);
          break;
        case "party_retract":
          handlers.onPartyRetract?.(Number(payload.chars ?? 0) || 0, m);
          break;
        case "party_reasoning":
          handlers.onPartyReasoning?.(String(payload.text ?? ""), m);
          break;
        case "party_done": {
          const swipe = payload.swipe as { index: number; total: number } | undefined;
          handlers.onPartyDone?.(String(payload.text ?? ""), swipe, m);
          break;
        }
        case "party_error":
          handlers.onPartyError?.(
            String(payload.error ?? "party phase failed"),
            m,
            typeof payload.code === "string" ? payload.code : undefined,
          );
          break;
        case "throttled":
          handlers.onThrottled?.({
            retryAfter: Number(payload.retry_after ?? 0),
            attempt: Number(payload.attempt ?? 0),
            maxAttempts: Number(payload.max_attempts ?? 0),
            networkIssue: payload.network_issue === true,
          });
          break;
        case "cancelled":
          if (payload.job) handlers.onCancelled?.(payload.job as JobView);
          finishCapture(key, "cancelled");
          terminal = true;
          break;
        case "job_done":
          if (payload.job) handlers.onJobDone?.(payload.job as JobView);
          finishCapture(key, "done");
          terminal = true;
          break;
        case "error":
          handlers.onError?.(
            String(payload.error ?? "reply failed"),
            typeof payload.code === "string" ? payload.code : undefined,
          );
          break;
      }
      });
    } catch (err) {
      const aborted = err instanceof Error && err.name === "AbortError";
      finishCapture(
        key,
        aborted ? "cancelled" : "error",
        errorMessage(err),
      );
      throw err;
    }
    if (terminal) return;
    logLine("warn", "sse", `job ${job.id} stream ended early, retrying in ${backoff}ms`, chatId);
    await sleep(backoff, signal);
    backoff = Math.min(10_000, backoff * 2);
  }
}

