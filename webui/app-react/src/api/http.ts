// Same-origin JSON, raw-body, and SSE transport for the chat data layer
// (ui-chat-stream.md 7). Framework-free: no React, no cache, no query keys.
// Errors keep the server `{error, code}` shape; a `401` refreshes once
// (single flight across parallel callers) and then expires the session with
// one `auth-expired` window event. SSE frames are split on the blank line, so
// an event split across arbitrary chunks is reassembled.
//
// `apiJSON` and `apiUpload` share one request path: only the body encoder (and
// therefore the content type) differs, so the refresh/retry and the error
// mapping can never drift between a JSON write and an upload.

/** A non-2xx response mapped onto the server error body. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /**
   * The 409 body's `current` row, copied verbatim. `editor/conflict.tsx` adopts
   * it so Reload shows the server value without a second read; absent on every
   * other status.
   */
  readonly current?: unknown;

  constructor(status: number, message: string, code = "", current?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.current = current;
  }
}

/** The session could not be refreshed: the UI must re-authenticate. */
export class AuthExpiredError extends ApiError {
  constructor(message = "authentication expired") {
    super(401, message, "auth_expired");
    this.name = "AuthExpiredError";
  }
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ApiRequest {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal;
}

type FetchLike = typeof fetch;

function getFetch(): FetchLike {
  const fn = (globalThis as { fetch?: FetchLike }).fetch;
  if (typeof fn !== "function") {
    throw new ApiError(0, "fetch is unavailable", "no_fetch");
  }
  // Some browsers reject a detached window.fetch.
  return fn.bind(globalThis) as FetchLike;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ErrorBody {
  message: string;
  code: string;
  /** Present only on a 409 that carries the conflicting row. */
  current?: unknown;
}

/**
 * Reads `{error, code, current}`; a non-JSON or empty body keeps the fallback
 * text. `current` is copied untouched so the conflict UI adopts the exact row.
 */
async function readErrorBody(res: Response, fallback: string): Promise<ErrorBody> {
  let message = fallback;
  let code = "";
  let current: unknown;
  try {
    const body: unknown = await res.json();
    if (isRecord(body)) {
      if (typeof body.error === "string" && body.error !== "") message = body.error;
      if (typeof body.code === "string") code = body.code;
      if ("current" in body) current = body.current;
    }
  } catch {
    // Non-JSON / empty error body: the status line is all we have.
  }
  const result: ErrorBody = { message, code };
  if (current !== undefined) result.current = current;
  return result;
}

let refreshInFlight: Promise<boolean> | null = null;

/**
 * One single-flight `POST /auth/refresh`, so parallel 401s cannot rotate the
 * refresh token more than once. Resolves false on network failure.
 */
function refreshSession(): Promise<boolean> {
  const current = refreshInFlight;
  if (current) return current;
  const flight = (async () => {
    try {
      const res = await getFetch()("/auth/refresh", {
        method: "POST",
        credentials: "same-origin",
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  refreshInFlight = flight;
  return flight;
}

function dispatchAuthExpired(): void {
  if (typeof window === "undefined" || typeof CustomEvent !== "function") return;
  window.dispatchEvent(new CustomEvent("auth-expired"));
}

function isAuthPath(path: string): boolean {
  return path.startsWith("/auth/");
}

/**
 * Same-origin JSON request. A `401` outside `/auth/` refreshes once and
 * retries exactly once; a second `401` (or a failed refresh) throws
 * `AuthExpiredError` after dispatching `auth-expired`.
 */
export async function apiJSON<T>(path: string, request: ApiRequest = {}): Promise<T> {
  const method = request.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  let body: BodyInit | undefined;
  if (request.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(request.body);
  }
  return send<T>(path, { method, headers, body, signal: request.signal }, false);
}

export interface ApiUploadOptions {
  /** Uploads are writes; `POST` is the only accepted method. */
  method?: "POST";
  /** Defaults to `application/octet-stream`. */
  contentType?: string;
}

/**
 * Posts a raw body (a `Blob`/`File`, e.g. a shared-folder upload or a `.zst`
 * archive) through the same path as `apiJSON`: same `fetch` call, same
 * single-flight `401` refresh + one retry, same `{error, code}` mapping.
 * Returns the parsed JSON body, or `undefined` for `204`/an empty body.
 */
export async function apiUpload<T>(
  path: string,
  body: Blob | File,
  options: ApiUploadOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": options.contentType ?? "application/octet-stream",
  };
  return send<T>(path, { method: options.method ?? "POST", headers, body }, false);
}

/** One encoded request: the single shape both transports hand to `fetch`. */
interface RawRequest {
  method: HttpMethod;
  headers: Record<string, string>;
  body: BodyInit | undefined;
  signal?: AbortSignal;
}

async function send<T>(path: string, request: RawRequest, retried: boolean): Promise<T> {
  const method = request.method;

  const res = await getFetch()(path, {
    method,
    credentials: "same-origin",
    headers: request.headers,
    body: request.body,
    signal: request.signal,
  });

  if (res.status === 401 && !isAuthPath(path)) {
    if (!retried && (await refreshSession())) {
      return send<T>(path, request, true);
    }
    const { message } = await readErrorBody(res, `${method} ${path}: 401`);
    dispatchAuthExpired();
    throw new AuthExpiredError(message);
  }

  if (!res.ok) {
    const { message, code, current } = await readErrorBody(res, `${method} ${path}: ${res.status}`);
    throw new ApiError(res.status, message, code, current);
  }

  if (res.status === 204 || res.status === 205) return undefined as T;
  const text = await res.text();
  if (text.trim() === "") return undefined as T;
  return JSON.parse(text) as T;
}

/** One parsed SSE frame; `event` defaults to `message`. */
export interface SseFrame {
  event: string;
  id: string | null;
  data: string;
}

const FRAME_BOUNDARY = /\r\n\r\n|\n\n|\r\r/;

/**
 * Parses SSE frames from any chunking. Frames are separated by a blank line;
 * `data:` lines join with `\n`; comments and unknown fields are ignored; the
 * OpenAI-style `[DONE]` sentinel is accepted and dropped.
 */
export async function* parseSSE(
  chunks: AsyncIterable<string> | Iterable<string>,
): AsyncGenerator<SseFrame> {
  let buffer = "";
  for await (const chunk of chunks) {
    buffer += chunk;
    for (;;) {
      const match = FRAME_BOUNDARY.exec(buffer);
      if (!match) break;
      const raw = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      const frame = parseFrame(raw);
      if (frame) yield frame;
    }
  }
  const tail = parseFrame(buffer);
  if (tail) yield tail;
}

function parseFrame(raw: string): SseFrame | null {
  if (raw === "") return null;
  let event = "message";
  let id: string | null = null;
  const data: string[] = [];
  let sawField = false;
  for (const line of raw.split(/\r\n|\n|\r/)) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") {
      event = value;
      sawField = true;
    } else if (field === "id") {
      id = value;
      sawField = true;
    } else if (field === "data") {
      data.push(value);
      sawField = true;
    }
  }
  if (!sawField) return null;
  const payload = data.join("\n");
  if (payload.trim() === "[DONE]") return null;
  return { event, id, data: payload };
}

export interface StreamSseOptions {
  signal?: AbortSignal;
  onEvent: (frame: SseFrame) => void | Promise<void>;
}

/**
 * Opens an SSE `GET` and awaits `onEvent` per frame. Resolves when the server
 * ends the stream; rejects on transport error or abort (`signal`).
 */
export async function streamSSE(path: string, opts: StreamSseOptions): Promise<void> {
  const res = await getFetch()(path, {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "text/event-stream" },
    signal: opts.signal,
  });
  if (!res.ok) {
    const { message, code, current } = await readErrorBody(res, `GET ${path}: ${res.status}`);
    if (res.status === 401 && !isAuthPath(path)) {
      dispatchAuthExpired();
      throw new AuthExpiredError(message);
    }
    throw new ApiError(res.status, message, code, current);
  }
  if (!res.body) {
    throw new ApiError(res.status, "stream response has no body", "stream_empty");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  try {
    const chunks = (async function* () {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield decoder.decode(value, { stream: true });
      }
    })();
    for await (const frame of parseSSE(chunks)) {
      await opts.onEvent(frame);
    }
  } finally {
    reader.releaseLock();
  }
}
