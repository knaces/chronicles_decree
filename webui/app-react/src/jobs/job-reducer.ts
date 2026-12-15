// Job reducer (ui-composer-jobs.md 4.1, C-12, section 6 Phase 1).
// Pure and total over `{byId, order}` (newest first): no fetch, no store, no
// React. Every unknown event, malformed payload, or unknown job id returns the
// same state reference and never throws.
// Load-bearing rules:
// - `queued`/`job_done`/`snapshot` upsert a `JobView`; only a NEW server id
//   takes over the chat's single live `attempt:<requestId>` slot, while a
//   known id merges in place and leaves any provisional attempt untouched.
// - `done`/`party_done` are NOT terminal (`job_done` reports the terminal
//   state); only `error`/`cancelled`/`job_done` end a job here.
// - Streamed text keeps the last line only, capped at 400 chars.

import { isJobView, isTerminalPhase, mergeAttempt, overlayRecord, toJobRecord } from "./job-types";
import type { JobKind, JobRecord } from "./job-types";
import type { JobView } from "../chat/data/wire";

/** Ephemeral transport/load signal; reducers never author it. */
export interface JobTransportState {
  online: boolean;
  error: string | null;
  loading: boolean;
}

export const DEFAULT_JOB_TRANSPORT: Readonly<JobTransportState> = {
  online: true,
  error: null,
  loading: false,
};

export interface JobStoreState {
  byId: Record<string, JobRecord>;
  order: string[];
  /** Optional ephemeral signal; absent means the defaults above. */
  transport?: JobTransportState;
}

const LIVE_TEXT_MAX = 400;
const ATTEMPT_PREFIX = "attempt:";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Last line of `text`, capped by keeping the newest characters. */
function tailLine(text: string): string {
  const line = text.slice(text.lastIndexOf("\n") + 1);
  return line.length > LIVE_TEXT_MAX ? line.slice(-LIVE_TEXT_MAX) : line;
}

function appendLive(record: JobRecord, text: string): JobRecord {
  const next = tailLine(`${record.liveText ?? ""}${text}`);
  if (next === record.liveText) return record;
  return { ...record, liveText: next };
}

/** Slots are numeric strings (`map[int64]string`); join in ascending order. */
function bufferText(buffers: Record<string, unknown>): string {
  const keys = Object.keys(buffers).sort((left, right) => {
    const a = Number(left);
    const b = Number(right);
    const rank = (value: number): number => (Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER);
    return rank(a) - rank(b);
  });
  let joined = "";
  for (const key of keys) {
    const value = buffers[key];
    if (typeof value === "string") joined += value;
  }
  return tailLine(joined);
}

function findAttempt(
  state: JobStoreState,
  chatId: number | null,
  kind: JobKind,
): JobRecord | undefined {
  if (chatId === null) return undefined;
  for (const id of state.order) {
    const record = state.byId[id];
    if (
      record &&
      record.id.startsWith(ATTEMPT_PREFIX) &&
      record.chatId === chatId &&
      record.kind === kind
    ) {
      return record;
    }
  }
  return undefined;
}

/**
 * Upserts a record: the same id merges in place and leaves any provisional
 * `attempt:` record alone (a duplicate or older frame must not consume a newer
 * send's snapshot); a new id adopts the live `attempt:` record for the same
 * chat and kind into its order slot instead of prepending.
 */
function upsert(state: JobStoreState, record: JobRecord): JobStoreState {
  const existing = state.byId[record.id];
  if (existing) {
    return {
      byId: { ...state.byId, [record.id]: overlayRecord(existing, record) },
      order: state.order,
    };
  }
  const provisional = findAttempt(state, record.chatId, record.kind);
  if (provisional) {
    const byId = { ...state.byId };
    delete byId[provisional.id];
    byId[record.id] = mergeAttempt(provisional, record);
    const order = state.order.map((id) => (id === provisional.id ? record.id : id));
    return { byId, order };
  }
  return { byId: { ...state.byId, [record.id]: record }, order: [record.id, ...state.order] };
}

function patchRecord(
  state: JobStoreState,
  id: string,
  update: (record: JobRecord) => JobRecord,
): JobStoreState {
  const existing = state.byId[id];
  if (!existing) return state;
  const next = update(existing);
  if (next === existing) return state;
  return { byId: { ...state.byId, [id]: next }, order: state.order };
}

function clearLive(state: JobStoreState, id: string): JobStoreState {
  return patchRecord(state, id, (record) => {
    if (record.liveText === undefined && record.queuePosition === undefined) return record;
    const next = { ...record };
    delete next.liveText;
    delete next.queuePosition;
    return next;
  });
}

function setLiveText(state: JobStoreState, id: string, text: string): JobStoreState {
  return patchRecord(state, id, (record) => {
    if (text === "") {
      if (record.liveText === undefined) return record;
      const next = { ...record };
      delete next.liveText;
      return next;
    }
    if (record.liveText === text) return record;
    return { ...record, liveText: text };
  });
}

/** Applies one job SSE frame. Total over `unknown`; never throws. */
export function reduceJobFrame(state: JobStoreState, event: string, data: unknown): JobStoreState {
  const payload = isRecord(data) ? data : {};

  if (event === "snapshot") {
    const snapshot = isRecord(payload.snapshot) ? payload.snapshot : null;
    if (!snapshot || !isJobView(snapshot.job)) return state;
    const record = toJobRecord(snapshot.job);
    const next = upsert(state, record);
    const buffers = isRecord(snapshot.buffers) ? snapshot.buffers : null;
    return setLiveText(next, record.id, buffers ? bufferText(buffers) : "");
  }

  const jobId = typeof payload.job_id === "string" && payload.job_id !== "" ? payload.job_id : null;
  if (jobId === null) return state;

  if (event === "queued" || event === "job_done") {
    if (!isJobView(payload.job)) return state;
    const record = toJobRecord(payload.job);
    const next = upsert(state, record);
    return event === "job_done" ? clearLive(next, record.id) : next;
  }

  if (!state.byId[jobId]) return state;

  switch (event) {
    case "start":
      return patchRecord(state, jobId, (record) =>
        record.phase === "queued"
          ? { ...record, phase: "running", phaseLabel: "starting" }
          : record,
      );

    case "delta":
    case "reasoning":
    case "party_start":
    case "party_delta":
    case "party_reasoning": {
      const text = typeof payload.text === "string" ? payload.text : "";
      if (text === "") return state;
      return patchRecord(state, jobId, (record) => appendLive(record, text));
    }

    case "done":
    case "party_done": {
      const text = typeof payload.text === "string" ? payload.text : "";
      if (text === "") return state;
      return patchRecord(state, jobId, (record) => {
        const next = tailLine(text);
        return next === record.liveText ? record : { ...record, liveText: next };
      });
    }

    case "retract":
    case "party_retract": {
      // Defensive only: `writeJobEvent` does not serialize `chars`, so a live
      // retract carries no count and is a no-op; the true text arrives with the
      // next `delta` or a `snapshot` rebuild.
      const chars = typeof payload.chars === "number" ? payload.chars : 0;
      if (chars <= 0) return state;
      return patchRecord(state, jobId, (record) => {
        if (record.liveText === undefined) return record;
        const points = Array.from(record.liveText);
        const next = points.slice(0, Math.max(0, points.length - chars)).join("");
        return next === record.liveText ? record : { ...record, liveText: next };
      });
    }

    case "error": {
      const error = typeof payload.error === "string" && payload.error !== "" ? payload.error : undefined;
      return patchRecord(state, jobId, (record) => {
        // A late error frame never regresses a job the server already finished
        // (cancelled or done); the terminal frame is authoritative.
        if (record.phase === "cancelled" || record.phase === "done") return record;
        return {
          ...record,
          phase: "error",
          phaseLabel: "error",
          error: error ?? record.error,
        };
      });
    }

    case "party_error": {
      const error = typeof payload.error === "string" && payload.error !== "" ? payload.error : undefined;
      if (error === undefined) return state;
      return patchRecord(state, jobId, (record) =>
        record.error === error ? record : { ...record, error },
      );
    }

    case "cancelled":
      return patchRecord(state, jobId, (record) => {
        if (record.phase === "done") return record;
        if (
          record.phase === "cancelled" &&
          record.phaseLabel === "cancelled" &&
          record.error === undefined
        ) {
          return record;
        }
        const next: JobRecord = { ...record, phase: "cancelled", phaseLabel: "cancelled" };
        delete next.error;
        return next;
      });

    case "throttled":
      return patchRecord(state, jobId, (record) => ({
        ...record,
        attempt: typeof payload.attempt === "number" ? payload.attempt : record.attempt,
        maxAttempts:
          typeof payload.max_attempts === "number" ? payload.max_attempts : record.maxAttempts,
        retryAfter: typeof payload.retry_after === "number" ? payload.retry_after : record.retryAfter,
        networkIssue:
          typeof payload.network_issue === "boolean" ? payload.network_issue : record.networkIssue,
      }));

    case "image_start":
    case "image_done":
    case "image_error": {
      const image = isRecord(payload.image) ? payload.image : {};
      const url = typeof image.url === "string" && image.url !== "" ? image.url : undefined;
      const imageError =
        typeof image.error === "string" && image.error !== ""
          ? image.error
          : typeof payload.error === "string" && payload.error !== ""
            ? payload.error
            : undefined;
      return patchRecord(state, jobId, (record) => {
        // Terminal frames win over late image frames: a cancelled or done
        // record never regresses to running or error, and an image_start never
        // lifts any terminal phase.
        if (event === "image_start" && isTerminalPhase(record.phase)) return record;
        if (
          (event === "image_done" || event === "image_error") &&
          (record.phase === "cancelled" || record.phase === "done")
        ) {
          return record;
        }
        const next = { ...record };
        if (url !== undefined) next.thumbnailUrl = url;
        if (event === "image_start") next.phase = "running";
        else if (event === "image_done") {
          next.phase = "done";
          next.phaseLabel = "done";
        } else {
          next.phase = "error";
          next.phaseLabel = "error";
          if (imageError !== undefined) next.error = imageError;
        }
        return next;
      });
    }

    default:
      return state;
  }
}

/**
 * Upserts a list snapshot (newest first) and reconciles the same attempts.
 * Records already present keep their order slot; a new record prepends.
 */
export function reduceJobSnapshot(state: JobStoreState, views: readonly JobView[]): JobStoreState {
  let next = state;
  for (let index = views.length - 1; index >= 0; index -= 1) {
    const view = views[index];
    if (!view) continue;
    next = upsert(next, toJobRecord(view));
  }
  return next;
}
