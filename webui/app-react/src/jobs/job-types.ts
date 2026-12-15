// Job domain types (ui-composer-jobs.md 4.1, C-11, C-12, section 6 Phase 1).
// Wire -> record projection only: no fetch, no store creation, no React.
// Load-bearing rules:
// - `JobRecord.phase` is the only stored job phase (the five `JobState` wire
//   values); `phaseLabel` is display text and never a phase.
// - `request_id` never comes back on `JobView` or any event, so a provisional
//   `attempt:<requestId>` reconciles by chat scope and kind, not by id.
// - Client-only attempt fields (`text`, `sealed`) are `SendAttempt` projection:
//   never a card field, never rendered.
// - The job wire shapes live in `chat/data/wire.ts` (single wire owner); the
//   jobs layer re-exports and imports them read-only.

import type { JobState, JobView } from "../chat/data/wire";

export type {
  JobEventData,
  JobStreamEvent,
  JobStreamEventName,
  JobStreamSnapshot,
  JobSwipeInfo,
} from "../chat/data/wire";

/** `chat.jobKind` (server/src/chat/jobs.go:215-222). */
export type JobKind = "reply" | "regenerate" | "continue" | "party" | "image" | "entity_image";

/** The five wire values; no extra member (`JobView.state`). */
export type JobPhase = JobState;

export const TEXT_JOB_KINDS: readonly JobKind[] = ["reply", "regenerate", "continue", "party"];

export function isJobKind(value: string): value is JobKind {
  return (
    value === "reply" ||
    value === "regenerate" ||
    value === "continue" ||
    value === "party" ||
    value === "image" ||
    value === "entity_image"
  );
}

export function isTextKind(kind: JobKind): boolean {
  return TEXT_JOB_KINDS.includes(kind);
}

function isJobPhase(value: string): value is JobPhase {
  return (
    value === "queued" ||
    value === "running" ||
    value === "done" ||
    value === "error" ||
    value === "cancelled"
  );
}

export function isTerminalPhase(phase: JobPhase): boolean {
  return phase === "done" || phase === "error" || phase === "cancelled";
}

/** First line of the prompt, whitespace collapsed, capped for a card subtitle. */
export function jobSubtitle(text: unknown): string {
  if (typeof text !== "string" || text === "") return "";
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0] ?? "";
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  return collapsed.length > SUBTITLE_MAX ? `${collapsed.slice(0, SUBTITLE_MAX)}...` : collapsed;
}

const SUBTITLE_MAX = 80;

export function jobTitle(kind: JobKind): string {
  switch (kind) {
    case "reply":
      return "Universe reply";
    case "regenerate":
      return "Regenerate reply";
    case "continue":
      return "Continue";
    case "party":
      return "Party reply";
    case "image":
    case "entity_image":
      return "Image generation";
  }
}

/** One job record: server-derived fields plus two attempt projections. */
export interface JobRecord {
  /** Server job id, or `attempt:<requestId>` before the server answers. */
  id: string;
  /** Client UUID from the submit body; the server never echoes it. */
  requestId?: string;
  kind: JobKind;
  chatId: number | null;
  member?: number;
  imageId?: number;
  phase: JobPhase;
  phaseLabel?: string;
  title: string;
  subtitle: string;
  thumbnailUrl?: string;
  queuePosition?: number;
  attempt?: number;
  maxAttempts?: number;
  retryAfter?: number;
  targetTurnId?: number;
  error?: string;
  networkIssue?: boolean;
  liveText?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  dismissed: boolean;
  /** SendAttempt projection, never a card field: chat-mode draft snapshot. */
  text?: string;
  /** SendAttempt projection, never a card field: boundary evidence observed. */
  sealed?: boolean;
}

/**
 * `JobView` -> `JobRecord`. Zero means absent on the wire (`chat_id`,
 * `member`, `turn_id`, `queue_position`, timestamps); an unknown `kind` falls
 * back to `reply` so an unrecognised job still blocks destructive turn
 * actions instead of looking safe.
 */
export function toJobRecord(view: JobView): JobRecord {
  const kind: JobKind = isJobKind(view.kind) ? view.kind : "reply";
  const phase: JobPhase = isJobPhase(view.state) ? view.state : "queued";
  const record: JobRecord = {
    id: view.id,
    kind,
    chatId: typeof view.chat_id === "number" && view.chat_id > 0 ? view.chat_id : null,
    phase,
    phaseLabel: typeof view.phase === "string" && view.phase !== "" ? view.phase : view.state,
    title: jobTitle(kind),
    subtitle: jobSubtitle(view.prompt_text),
    createdAt: typeof view.created_at === "number" ? view.created_at : 0,
    networkIssue: view.network_issue === true,
    dismissed: false,
  };
  if (typeof view.member === "number" && view.member > 0) record.member = view.member;
  if (typeof view.image_id === "number" && view.image_id > 0) record.imageId = view.image_id;
  if (typeof view.turn_id === "number" && view.turn_id > 0) record.targetTurnId = view.turn_id;
  if (typeof view.attempt === "number" && view.attempt > 0) record.attempt = view.attempt;
  if (typeof view.max_attempts === "number" && view.max_attempts > 0) {
    record.maxAttempts = view.max_attempts;
  }
  if (typeof view.retry_after === "number" && view.retry_after > 0) {
    record.retryAfter = view.retry_after;
  }
  if (
    phase === "queued" &&
    typeof view.queue_position === "number" &&
    view.queue_position > 0
  ) {
    record.queuePosition = view.queue_position;
  }
  if (typeof view.started_at === "number" && view.started_at > 0) {
    record.startedAt = view.started_at;
  }
  if (typeof view.finished_at === "number" && view.finished_at > 0) {
    record.finishedAt = view.finished_at;
  }
  if (typeof view.error === "string" && view.error !== "") record.error = view.error;
  return record;
}

/** Copies every field `source` defines; an omitted field keeps the target. */
function copyDefined(source: JobRecord, target: JobRecord): void {
  for (const key of Object.keys(source) as (keyof JobRecord)[]) {
    assignDefined(target, key, source[key]);
  }
}

function assignDefined<K extends keyof JobRecord>(
  target: JobRecord,
  key: K,
  value: JobRecord[K],
): void {
  if (value === undefined) return;
  target[key] = value;
}

/**
 * Server record over a local one: defined fields of `next` win, the earlier
 * `createdAt` is kept, `dismissed` is OR, leaving `queued` drops the queue
 * position, and a terminal phase also clears the live text.
 */
export function overlayRecord(existing: JobRecord, next: JobRecord): JobRecord {
  const merged: JobRecord = { ...existing };
  copyDefined(next, merged);
  merged.createdAt = Math.min(existing.createdAt, next.createdAt);
  merged.dismissed = existing.dismissed || next.dismissed;
  if (merged.phase !== "queued") merged.queuePosition = undefined;
  if (isTerminalPhase(merged.phase)) merged.liveText = undefined;
  return merged;
}

/**
 * Provisional attempt -> server record, in the same store slot: the server id
 * wins, the client request id and original `createdAt` survive, and a terminal
 * phase drops the draft snapshot.
 */
export function mergeAttempt(provisional: JobRecord, incoming: JobRecord): JobRecord {
  const merged = overlayRecord(provisional, incoming);
  merged.id = incoming.id;
  merged.requestId = provisional.requestId ?? incoming.requestId;
  merged.createdAt = provisional.createdAt;
  if (isTerminalPhase(merged.phase)) merged.text = undefined;
  return merged;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Minimal `JobView` guard for untrusted JSON (list/get envelopes). Optional
 * fields stay unchecked here; every projection re-checks its type.
 */
export function isJobView(value: unknown): value is JobView {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id !== "" &&
    typeof value.chat_id === "number" &&
    typeof value.member === "number" &&
    typeof value.kind === "string" &&
    typeof value.operation === "string" &&
    typeof value.state === "string" &&
    typeof value.phase === "string" &&
    typeof value.priority === "number" &&
    typeof value.created_at === "number"
  );
}
