// SSE helpers: the reply stream is a POST (fetch + ReadableStream);
// replay/catch-up is a plain GET (EventSource).
import type { JobView } from "./types";
import { logLine } from "../state/log";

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
  onError?: (message: string) => void;
  onCancelled?: (job: JobView) => void;
  onJobDone?: (job: JobView) => void;
  onPartyStart?: (member: number) => void;
  onPartyDelta?: (text: string, member: number) => void;
  onPartyReasoning?: (text: string, member: number) => void;
  onPartyDone?: (
    text: string,
    swipe: { index: number; total: number } | undefined,
    member: number,
  ) => void;
  onPartyError?: (message: string, member: number) => void;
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
  const res = await fetch(`/chats/${chatId}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let msg = `${mode}: ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    logLine("error", "sse", `${endpoint} rejected: ${msg}`, chatId);
    handlers.onError?.(msg);
    throw new Error(msg);
  }
  const data = (await res.json()) as { job: JobView };
  logLine("debug", "sse", `${endpoint} queued job ${data.job.id}`, chatId);
  handlers.onQueued?.(data.job);
  await attachJob(chatId, data.job, handlers, 0, signal);
}

/** Starts a draft regeneration job and attaches to its stream. */
export async function streamDraftRegenerate(
  chatId: number,
  draftKey: string,
  handlers: ReplyHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const id = requestId();
  logLine("info", "sse", `regenerate draft ${draftKey} requested (chat ${chatId})`, chatId);
  const res = await fetch(`/chats/${chatId}/drafts/${encodeURIComponent(draftKey)}/regenerate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ request_id: id }),
    signal,
  });
  if (!res.ok) {
    let msg = `regenerate draft: ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    logLine("error", "sse", `draft regenerate rejected: ${msg}`, chatId);
    handlers.onError?.(msg);
    throw new Error(msg);
  }
  const data = (await res.json()) as { job: JobView };
  logLine("debug", "sse", `draft regenerate queued job ${data.job.id}`, chatId);
  handlers.onQueued?.(data.job);
  await attachJob(chatId, data.job, handlers, 0, signal);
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
  const res = await fetch(`/chats/${chatId}/continue`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ turn_id: turnId, request_id: id }),
    signal,
  });
  if (!res.ok) {
    let msg = `continue: ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    logLine("error", "sse", `continue rejected: ${msg}`, chatId);
    handlers.onError?.(msg);
    throw new Error(msg);
  }
  const data = (await res.json()) as { job: JobView };
  logLine("debug", "sse", `continue queued job ${data.job.id}`, chatId);
  handlers.onQueued?.(data.job);
  await attachJob(chatId, data.job, handlers, 0, signal);
}

/** Attaches to one job, replaying from `after` and reconnecting on drops. */
export async function attachJob(
  chatId: number,
  job: JobView,
  handlers: ReplyHandlers,
  after = 0,
  signal?: AbortSignal,
): Promise<void> {
  let cursor = after;
  let backoff = 500;
  for (;;) {
    logLine("debug", "sse", `job ${job.id} attaching (after ${cursor})`, chatId);
    const res = await fetch(
      `/chats/${chatId}/jobs/${encodeURIComponent(job.id)}/events?after=${cursor}`,
      { headers: { Accept: "text/event-stream" }, signal },
    );
    if (!res.ok || !res.body) {
      let msg = `attach: ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) msg = data.error;
      } catch {
        // ignore
      }
      logLine("error", "sse", `job ${job.id} attach failed: ${msg}`, chatId);
      handlers.onError?.(msg);
      throw new Error(msg);
    }
    logLine("debug", "sse", `job ${job.id} stream open`, chatId);
    let terminal = false;
    await streamSSE(res.body, (ev) => {
      cursor = Math.max(cursor, ev.id || 0);
      const payload = ev.data ? (JSON.parse(ev.data) as Record<string, unknown>) : {};
      const m = Number(payload.member ?? 0) || 0;
      logSSEEvent(chatId, job.id, ev.event, payload, m);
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
        case "party_reasoning":
          handlers.onPartyReasoning?.(String(payload.text ?? ""), m);
          break;
        case "party_done": {
          const swipe = payload.swipe as { index: number; total: number } | undefined;
          handlers.onPartyDone?.(String(payload.text ?? ""), swipe, m);
          break;
        }
        case "party_error":
          handlers.onPartyError?.(String(payload.error ?? "party phase failed"), m);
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
          terminal = true;
          break;
        case "job_done":
          if (payload.job) handlers.onJobDone?.(payload.job as JobView);
          terminal = true;
          break;
        case "error":
          handlers.onError?.(String(payload.error ?? "reply failed"));
          break;
      }
    });
    if (terminal) return;
    logLine("warn", "sse", `job ${job.id} stream ended early, retrying in ${backoff}ms`, chatId);
    await sleep(backoff, signal);
    backoff = Math.min(10_000, backoff * 2);
  }
}


