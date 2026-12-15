// Job selectors (ui-composer-jobs.md C-12, C-14, 5.13.4, section 6 Phase 1).
// Pure functions over `JobStoreState`: no React, no store creation, no fetch.
// Load-bearing rules:
// - `chatId` scope = that chat's records PLUS every `entity_image` record.
// - Dismissed records never reach feed/dock/counts/worst; `selectReplyRecords`
//   keeps them (the turn notice outlives the card).
// - `selectCoverage` is client-derived: the server has no `live`/`rangeStart`.

import { isTextKind } from "./job-types";
import type { JobRecord } from "./job-types";
import { DEFAULT_JOB_TRANSPORT } from "./job-reducer";
import type { JobStoreState, JobTransportState } from "./job-reducer";

export const MAX_FEED = 50;
export const DOCK_SIZE = 3;

export interface JobScope {
  /** Undefined/null: every record. A number: that chat plus entity images. */
  chatId?: number | null;
}

export type JobPresentationStatus =
  | "queued"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "cancelled";

export type JobDockStatus = "queued" | "running" | "failed" | "done";

function isLive(record: JobRecord): boolean {
  return record.phase === "queued" || record.phase === "running";
}

function inScope(record: JobRecord, scope?: JobScope): boolean {
  const chatId = scope?.chatId;
  if (chatId === undefined || chatId === null) return true;
  if (record.kind === "entity_image") return true;
  return record.chatId === chatId;
}

/** In-scope, not dismissed, newest first (state order). */
function visible(state: JobStoreState, scope?: JobScope): JobRecord[] {
  const records: JobRecord[] = [];
  for (const id of state.order) {
    const record = state.byId[id];
    if (!record || record.dismissed || !inScope(record, scope)) continue;
    records.push(record);
  }
  return records;
}

/** Ephemeral transport/load view; absent state means online, no error, idle. */
export function selectTransport(state: JobStoreState): Readonly<JobTransportState> {
  return state.transport ?? DEFAULT_JOB_TRANSPORT;
}

export function selectFeed(state: JobStoreState, scope?: JobScope): JobRecord[] {
  return visible(state, scope).slice(0, MAX_FEED);
}

export function selectLive(state: JobStoreState, scope?: JobScope): JobRecord[] {
  return visible(state, scope).filter(isLive);
}

/**
 * Queue projection (ui-remaining-surfaces.md 9.3): the feed's newest-first
 * records whose stored phase is `queued` or whose presentation label is `paused`
 * (a server-owned retry window or an offline transport). A plain `running`
 * record stays in the dock and Notifications; the queue never repeats it.
 */
export function selectQueued(state: JobStoreState, scope?: JobScope): JobRecord[] {
  return selectFeed(state, scope).filter(
    (record) => record.phase === "queued" || jobStatusLabel(record) === "paused",
  );
}

export function selectDock(
  state: JobStoreState,
  scope?: JobScope,
): { items: JobRecord[]; total: number } {
  const records = visible(state, scope);
  const live = records.filter(isLive);
  const terminal = records.filter((record) => !isLive(record));
  return { items: [...live, ...terminal].slice(0, DOCK_SIZE), total: records.length };
}

export function selectCounts(
  state: JobStoreState,
  scope?: JobScope,
): { active: number; completed: number; total: number } {
  let active = 0;
  let completed = 0;
  for (const record of visible(state, scope)) {
    if (isLive(record)) active += 1;
    else completed += 1;
  }
  return { active, completed, total: active + completed };
}

/** `paused`/`failed` are display labels; neither is a stored phase. */
export function jobStatusLabel(record: JobRecord): JobPresentationStatus {
  if (record.phase === "error") return "failed";
  if (record.phase === "cancelled") return "cancelled";
  if (record.phase === "done") return "done";
  if ((record.retryAfter ?? 0) > 0 || record.networkIssue === true) return "paused";
  return record.phase;
}

const STATUS_RANK: Record<JobPresentationStatus, number> = {
  failed: 5,
  running: 4,
  paused: 3,
  queued: 2,
  cancelled: 1,
  done: 0,
};

function dockStatus(status: JobPresentationStatus): JobDockStatus {
  if (status === "paused") return "running";
  if (status === "cancelled") return "done";
  return status;
}

/** Worst visible status for the dock pill; `done` when nothing is visible. */
export function selectWorstStatus(state: JobStoreState, scope?: JobScope): JobDockStatus {
  let worst: JobPresentationStatus = "done";
  for (const record of visible(state, scope)) {
    const status = jobStatusLabel(record);
    if (STATUS_RANK[status] > STATUS_RANK[worst]) worst = status;
  }
  return dockStatus(worst);
}

export interface CoverageOptions {
  boundaryPosition?: number | null;
  positionOf?: (turnId: number) => number | null;
}

export interface Coverage {
  live: boolean;
  rangeStart: number | null;
  targetIds: number[];
}

/**
 * The M-21 frontier for one chat: `live` while a text-kind job is
 * queued/running, `targetIds` its turn targets, `rangeStart` the smallest
 * known position (boundary or target). No position resolves -> null.
 */
export function selectCoverage(
  state: JobStoreState,
  chatId: number,
  options: CoverageOptions = {},
): Coverage {
  const targets = new Set<number>();
  let anyLive = false;
  for (const id of state.order) {
    const record = state.byId[id];
    if (!record || !isTextKind(record.kind) || record.chatId !== chatId) continue;
    if (!isLive(record)) continue;
    anyLive = true;
    if (record.targetTurnId !== undefined) targets.add(record.targetTurnId);
  }
  const targetIds = [...targets].sort((left, right) => left - right);
  let rangeStart: number | null = null;
  const consider = (value: number | null | undefined): void => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    rangeStart = rangeStart === null ? value : Math.min(rangeStart, value);
  };
  consider(options.boundaryPosition);
  if (options.positionOf) {
    for (const targetId of targetIds) consider(options.positionOf(targetId));
  }
  return { live: anyLive, rangeStart, targetIds };
}

export function isInDock(state: JobStoreState, id: string, scope?: JobScope): boolean {
  return selectDock(state, scope).items.some((record) => record.id === id);
}

export function selectByRequestId(
  state: JobStoreState,
  requestId: string,
): JobRecord | undefined {
  for (const id of state.order) {
    const record = state.byId[id];
    if (record && record.requestId === requestId) return record;
  }
  return undefined;
}

/** Text kinds for one chat, newest first, dismissed included. */
export function selectReplyRecords(state: JobStoreState, chatId: number): JobRecord[] {
  const records: JobRecord[] = [];
  for (const id of state.order) {
    const record = state.byId[id];
    if (!record || record.chatId !== chatId || !isTextKind(record.kind)) continue;
    records.push(record);
  }
  return records;
}
