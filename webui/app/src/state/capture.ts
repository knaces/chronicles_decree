// Bounded client-side capture of recent generation jobs.
//
// Records the request body the client sent plus a compact lifecycle timeline
// and per-member stream progress. The data lives in memory only, is capped,
// and relays to other windows (the popped-out Debug window) so a live stream
// can be inspected next to the chat. The exact provider payload remains the
// server-side opt-in capture behind the Turn details Payload tab.
export type CaptureJobState = "queued" | "running" | "done" | "error" | "cancelled";

export interface CaptureEvent {
  seq: number;
  ts: number;
  event: string;
  member: number;
  chars: number;
  detail?: string;
}

export interface CaptureStream {
  member: number;
  chars: number;
  reasoningChars: number;
  state: "generating" | "done" | "error";
  text: string;
  textTruncated: boolean;
  error?: string;
}

export interface CaptureJob {
  /** Local key (also the relay identity). */
  key: string;
  jobId: string;
  chatId: number;
  kind: string;
  path: string;
  attached: boolean;
  request?: unknown;
  requestBytes: number;
  requestTruncated: boolean;
  startedAt: number;
  updatedAt: number;
  state: CaptureJobState;
  events: CaptureEvent[];
  streams: Record<number, CaptureStream>;
  error?: string;
}

/** Newest jobs kept in memory. */
export const CAPTURE_JOBS = 8;
/** Lifecycle events kept per job (deltas are coalesced, not listed). */
export const CAPTURE_EVENTS = 160;
/** Received text kept per stream (a tail; total chars stay counted). */
export const CAPTURE_TEXT = 20000;
/** Largest request body kept verbatim. */
export const CAPTURE_REQUEST_BYTES = 128 * 1024;

const CHANNEL = "chronicles-decree-capture";
const RELAY_INTERVAL_MS = 400;

const ownId =
  globalThis.crypto?.randomUUID?.() ?? `c_${Date.now()}_${Math.random().toString(16).slice(2)}`;

let seq = 0;
let jobs: CaptureJob[] = [];
const listeners = new Set<(jobs: CaptureJob[]) => void>();
let emitTimer: ReturnType<typeof setTimeout> | undefined;

type RelayMessage =
  | { type: "job"; origin: string; job: CaptureJob }
  | { type: "all"; origin: string; jobs: CaptureJob[] }
  | { type: "request"; origin: string }
  | { type: "clear" };

const channel: BroadcastChannel | null =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;

if (channel) {
  channel.addEventListener("message", (ev: MessageEvent<RelayMessage>) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "clear") {
      jobs = [];
      emit();
      return;
    }
    if (msg.type === "request") {
      if (msg.origin === ownId || jobs.length === 0) return;
      channel.postMessage({
        type: "all",
        origin: ownId,
        jobs: jobs.map(snapshot),
      } satisfies RelayMessage);
      return;
    }
    if (msg.origin === ownId) return;
    if (msg.type === "all") {
      for (const job of msg.jobs ?? []) mergeIncoming(job);
      emit();
      return;
    }
    if (msg.type !== "job" || !msg.job) return;
    mergeIncoming(msg.job);
    emit();
  });
}

function mergeIncoming(incoming: CaptureJob): void {
  if (!incoming || typeof incoming.key !== "string") return;
  const index = jobs.findIndex((job) => job.key === incoming.key);
  if (index >= 0) {
    if (incoming.updatedAt < jobs[index].updatedAt) return;
    jobs = jobs.map((job, i) => (i === index ? incoming : job));
    return;
  }
  jobs = [...jobs, incoming];
  trimJobs();
}

/** Asks the other windows for their current captures (debug window mount). */
export function requestCaptures(): void {
  channel?.postMessage({ type: "request", origin: ownId } satisfies RelayMessage);
}

const pendingPosts = new Set<string>();
const lastPost = new Map<string, number>();

function emit(): void {
  for (const listener of listeners) listener(jobs);
}

/** Coalesces high-frequency delta updates into ~7 renders per second. */
function emitSoon(): void {
  if (emitTimer) return;
  emitTimer = setTimeout(() => {
    emitTimer = undefined;
    emit();
  }, 150);
}

function trimJobs(): void {
  if (jobs.length > CAPTURE_JOBS) {
    jobs = jobs.slice(jobs.length - CAPTURE_JOBS);
  }
}

function snapshot(job: CaptureJob): CaptureJob {
  return {
    ...job,
    events: [...job.events],
    streams: Object.fromEntries(
      Object.entries(job.streams).map(([member, stream]) => [member, { ...stream }]),
    ),
  };
}

/** Posts one job to the other windows, throttled while text streams. */
function relay(key: string, immediate = false): void {
  if (!channel) return;
  const now = Date.now();
  const last = lastPost.get(key) ?? 0;
  if (!immediate && now - last < RELAY_INTERVAL_MS) {
    if (!pendingPosts.has(key)) {
      pendingPosts.add(key);
      setTimeout(() => {
        pendingPosts.delete(key);
        relay(key, true);
      }, RELAY_INTERVAL_MS);
    }
    return;
  }
  const job = jobs.find((item) => item.key === key);
  if (!job) return;
  lastPost.set(key, now);
  channel.postMessage({ type: "job", origin: ownId, job: snapshot(job) } satisfies RelayMessage);
}

function requestPayload(request: unknown): {
  value?: unknown;
  bytes: number;
  truncated: boolean;
} {
  if (request === undefined) return { bytes: 0, truncated: false };
  let raw: string;
  try {
    raw = JSON.stringify(request) ?? "";
  } catch {
    return { truncated: true, bytes: 0 };
  }
  if (raw.length > CAPTURE_REQUEST_BYTES) {
    return { bytes: raw.length, truncated: true };
  }
  return { value: request, bytes: raw.length, truncated: false };
}

export interface BeginCaptureInput {
  chatId: number;
  kind: string;
  path: string;
  request?: unknown;
  attached?: boolean;
  jobId?: string;
}

/** Starts one capture entry and returns its local key. */
export function beginCapture(input: BeginCaptureInput): string {
  const key = `cap_${Date.now()}_${++seq}`;
  const payload = requestPayload(input.request);
  const now = Date.now();
  const job: CaptureJob = {
    key,
    jobId: input.jobId ?? "",
    chatId: input.chatId,
    kind: input.kind,
    path: input.path,
    attached: input.attached === true,
    request: payload.value,
    requestBytes: payload.bytes,
    requestTruncated: payload.truncated,
    startedAt: now,
    updatedAt: now,
    state: "queued",
    events: [],
    streams: {},
  };
  jobs = [...jobs, job];
  trimJobs();
  emit();
  relay(key, true);
  return key;
}

/** Binds the server job id once the POST returns. */
export function bindCaptureJob(key: string, jobId: string): void {
  update(key, (job) => {
    job.jobId = jobId;
    if (job.state === "queued") job.state = "running";
  }, true);
}

function update(
  key: string,
  mutate: (job: CaptureJob) => void,
  immediate = false,
): void {
  let changed = false;
  jobs = jobs.map((job) => {
    if (job.key !== key) return job;
    const next: CaptureJob = {
      ...job,
      events: [...job.events],
      streams: Object.fromEntries(
        Object.entries(job.streams).map(([member, stream]) => [member, { ...stream }]),
      ),
    };
    mutate(next);
    next.updatedAt = Date.now();
    changed = true;
    return next;
  });
  if (!changed) return;
  if (immediate) {
    emit();
  } else {
    emitSoon();
  }
  relay(key, immediate);
}

function streamFor(job: CaptureJob, member: number): CaptureStream {
  const existing = job.streams[member];
  if (existing) return existing;
  const created: CaptureStream = {
    member,
    chars: 0,
    reasoningChars: 0,
    state: "generating",
    text: "",
    textTruncated: false,
  };
  job.streams = { ...job.streams, [member]: created };
  return created;
}

function appendText(job: CaptureJob, member: number, chunk: string): void {
  if (!chunk) return;
  const stream = streamFor(job, member);
  stream.chars += chunk.length;
  const combined = stream.text + chunk;
  if (combined.length > CAPTURE_TEXT) {
    stream.text = combined.slice(combined.length - CAPTURE_TEXT);
    stream.textTruncated = true;
  } else {
    stream.text = combined;
  }
}

function setFinalText(job: CaptureJob, member: number, text: string): void {
  const stream = streamFor(job, member);
  stream.state = "done";
  if (text.length > stream.chars) stream.chars = text.length;
  if (text.length > CAPTURE_TEXT) {
    stream.text = text.slice(text.length - CAPTURE_TEXT);
    stream.textTruncated = true;
  } else if (text.length >= stream.text.length) {
    stream.text = text;
  }
}

function appendEvent(job: CaptureJob, event: string, member: number, chars: number, detail?: string): void {
  if (job.events.length >= CAPTURE_EVENTS) {
    job.events = job.events.slice(job.events.length - CAPTURE_EVENTS + 1);
  }
  job.events = [
    ...job.events,
    { seq: ++seq, ts: Date.now(), event, member, chars, detail },
  ];
}

/** Records one SSE frame for a captured job. Deltas update stream counters. */
export function recordCapture(
  key: string,
  event: string,
  payload: Record<string, unknown>,
  member: number,
): void {
  update(key, (job) => {
    const text = String(payload.text ?? "");
    switch (event) {
      case "delta":
      case "party_delta":
        appendText(job, member, text);
        return;
      case "reasoning":
      case "party_reasoning": {
        const stream = streamFor(job, member);
        stream.reasoningChars += text.length;
        return;
      }
      case "done":
        setFinalText(job, member, text);
        appendEvent(job, event, member, text.length);
        return;
      case "party_done":
        setFinalText(job, member, text);
        appendEvent(job, event, member, text.length);
        return;
      case "party_error": {
        const message = String(payload.error ?? "party phase failed");
        const stream = streamFor(job, member);
        stream.state = "error";
        stream.error = message;
        appendEvent(job, event, member, text.length, message);
        return;
      }
      case "error": {
        const message = String(payload.error ?? "reply failed");
        job.state = "error";
        job.error = message;
        appendEvent(job, event, member, 0, message);
        return;
      }
      case "throttled":
        appendEvent(
          job,
          event,
          member,
          0,
          `${payload.network_issue === true ? "network" : "throttled"} retry ${Number(payload.retry_after ?? 0)}s (${Number(payload.attempt ?? 0)}/${Number(payload.max_attempts ?? 0)})`,
        );
        return;
      case "snapshot": {
        const snap = payload.snapshot as
          | { buffers?: Record<string, string>; reasoning?: Record<string, string> }
          | undefined;
        const buffers = Object.keys(snap?.buffers ?? {}).length;
        appendEvent(job, event, member, 0, `${buffers} buffered stream(s)`);
        return;
      }
      case "queued":
        job.state = "queued";
        appendEvent(job, event, member, 0);
        return;
      case "start":
      case "party_start":
        job.state = "running";
        appendEvent(job, event, member, 0);
        return;
      case "cancelled":
        job.state = "cancelled";
        appendEvent(job, event, member, 0);
        return;
      case "job_done":
        appendEvent(job, event, member, 0);
        return;
      default:
        appendEvent(job, event, member, text.length);
    }
  });
}

/** Marks a capture finished. A later "done" never overwrites an error. */
export function finishCapture(
  key: string,
  state: CaptureJobState,
  error?: string,
): void {
  update(key, (job) => {
    if (job.state === "error" && state === "done") return;
    job.state = state;
    if (error) job.error = error;
  }, true);
}

/** Newest-last snapshot. */
export function captureJobs(): CaptureJob[] {
  return jobs;
}

export function subscribeCapture(fn: (jobs: CaptureJob[]) => void): () => void {
  listeners.add(fn);
  fn(jobs);
  return () => listeners.delete(fn);
}

export function clearCaptures(): void {
  jobs = [];
  lastPost.clear();
  pendingPosts.clear();
  emit();
  channel?.postMessage({ type: "clear" } satisfies RelayMessage);
}

/** Short duration label for a job card. */
export function formatCaptureDuration(job: CaptureJob): string {
  const end = job.state === "queued" || job.state === "running" ? Date.now() : job.updatedAt;
  const ms = Math.max(0, end - job.startedAt);
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Total received characters across every member stream. */
export function captureChars(job: CaptureJob): number {
  return Object.values(job.streams).reduce((sum, stream) => sum + stream.chars, 0);
}
