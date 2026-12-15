// Reply job: the one chat-scoped projection P3A consumes
// (ui-composer-jobs.md C-11, section 6 Phase 1). Pure derivation over the
// single job store; no records, no state, no subscription beyond the snapshot
// memos the hooks need for a stable `useSyncExternalStore` read.
//
// Load-bearing rules:
// - Text kinds only: image/entity jobs never move the reply phase.
// - `done` is a job-card state, never a `ReplyPhase`; dismissal never changes
//   the phase (the turn notice outlives the card). `openAttempt` removes the
//   chat's previous error/cancelled record, so the next attempt clears it.
// - `readCoverage` is the one R1-R6/Edit gate: it re-exports
//   `selectCoverage` (never a second frontier) and memoizes the result so a
//   `useSyncExternalStore` read stays referentially stable.
// - Import surface: `react` plus the jobs modules only (hard guard).

import { useSyncExternalStore } from "react";
import { jobStore } from "../../jobs/job-store";
import type { JobStoreState } from "../../jobs/job-store";
import { selectCoverage, selectReplyRecords } from "../../jobs/job-selectors";
import type { Coverage, CoverageOptions } from "../../jobs/job-selectors";
import type { JobRecord } from "../../jobs/job-types";

export type { Coverage, CoverageOptions };

export type ReplyPhase = "idle" | "queued" | "running" | "error" | "cancelled";

export interface ReplyJobState {
  phase: ReplyPhase;
  error?: string;
  requestId?: string;
}

/** A not-yet-sealed reply the projection may render before its row exists. */
export interface PendingBoundary {
  requestId: string;
  text: string;
}

/** Ascending order: `createdAt` (seconds) then id, so ties are deterministic. */
function isEarlier(left: JobRecord, right: JobRecord): boolean {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt;
  return left.id < right.id;
}

function withRequestId(state: ReplyJobState, requestId: string | undefined): ReplyJobState {
  if (requestId === undefined || requestId === "") return state;
  return { ...state, requestId };
}

/**
 * Phase precedence: running beats queued beats the newest terminal. The
 * `requestId` is always the earliest record of the winning phase.
 */
export function selectReplyJob(state: JobStoreState, chatId: number): ReplyJobState {
  if (!(chatId > 0)) return { phase: "idle" };
  const records = selectReplyRecords(state, chatId);
  let running: JobRecord | undefined;
  let queued: JobRecord | undefined;
  let newestTerminal: JobRecord | undefined;
  for (const record of records) {
    if (record.phase === "running") {
      if (!running || isEarlier(record, running)) running = record;
    } else if (record.phase === "queued") {
      if (!queued || isEarlier(record, queued)) queued = record;
    } else if (!newestTerminal || isEarlier(newestTerminal, record)) {
      newestTerminal = record;
    }
  }
  if (running) return withRequestId({ phase: "running" }, running.requestId);
  if (queued) return withRequestId({ phase: "queued" }, queued.requestId);
  if (!newestTerminal) return { phase: "idle" };
  if (newestTerminal.phase === "error") {
    const next: ReplyJobState = { phase: "error" };
    if (newestTerminal.error !== undefined) next.error = newestTerminal.error;
    return withRequestId(next, newestTerminal.requestId);
  }
  if (newestTerminal.phase === "cancelled") {
    return withRequestId({ phase: "cancelled" }, newestTerminal.requestId);
  }
  return { phase: "idle" };
}

function isBoundaryCandidate(record: JobRecord): boolean {
  return (
    record.kind === "reply" &&
    (record.phase === "queued" || record.phase === "running") &&
    record.sealed !== true &&
    typeof record.requestId === "string" &&
    record.requestId !== "" &&
    typeof record.text === "string" &&
    record.text !== ""
  );
}

/**
 * The newest reply attempt that still owns a boundary slot. Command attempts
 * carry no `text` and image attempts are another kind, so neither qualifies.
 */
export function selectPendingBoundary(
  state: JobStoreState,
  chatId: number,
): PendingBoundary | null {
  if (!(chatId > 0)) return null;
  let newest: JobRecord | undefined;
  for (const record of selectReplyRecords(state, chatId)) {
    if (!isBoundaryCandidate(record)) continue;
    if (!newest || isEarlier(newest, record)) newest = record;
  }
  if (!newest || newest.requestId === undefined || newest.text === undefined) return null;
  return { requestId: newest.requestId, text: newest.text };
}

// One memo per store state, each holding one snapshot per chat: returning a
// fresh object on every call would loop `useSyncExternalStore`, and a WeakMap
// lets the memo die with the state instead of growing per visited chat.
interface SnapshotMemo {
  reply: Map<number, ReplyJobState>;
  boundary: Map<number, PendingBoundary | null>;
  coverage: Map<string, Coverage>;
}

const snapshots = new WeakMap<JobStoreState, SnapshotMemo>();

function memoFor(state: JobStoreState): SnapshotMemo {
  const cached = snapshots.get(state);
  if (cached) return cached;
  const created: SnapshotMemo = { reply: new Map(), boundary: new Map(), coverage: new Map() };
  snapshots.set(state, created);
  return created;
}

const subscribeJobs = (listener: () => void): (() => void) => jobStore.subscribe(listener);

/** Stable `getSnapshot` for `useReplyJob`; exported for the stability test. */
export function readReplyJob(chatId: number): ReplyJobState {
  const state = jobStore.getState();
  const memo = memoFor(state);
  const cached = memo.reply.get(chatId);
  if (cached) return cached;
  const value = selectReplyJob(state, chatId);
  memo.reply.set(chatId, value);
  return value;
}

/** Stable `getSnapshot` for `usePendingBoundary`. */
export function readPendingBoundary(chatId: number): PendingBoundary | null {
  const state = jobStore.getState();
  const memo = memoFor(state);
  if (memo.boundary.has(chatId)) return memo.boundary.get(chatId) ?? null;
  const value = selectPendingBoundary(state, chatId);
  memo.boundary.set(chatId, value);
  return value;
}

export function useReplyJob(chatId: number): ReplyJobState {
  return useSyncExternalStore(subscribeJobs, () => readReplyJob(chatId));
}

export function usePendingBoundary(chatId: number): PendingBoundary | null {
  return useSyncExternalStore(subscribeJobs, () => readPendingBoundary(chatId));
}

/** Identity key of one coverage value: the fields a host branches on. */
function coverageKey(chatId: number, value: Coverage): string {
  return `${chatId}|${value.live ? 1 : 0}|${value.rangeStart ?? "-"}|${value.targetIds.join(",")}`;
}

/**
 * The R1-R6/Edit gate for one chat, memoized to the fields it reports: the
 * selector recomputes from the current state, but the returned object is the
 * one the store state already produced for those fields.
 */
export function readCoverage(chatId: number, options?: CoverageOptions): Coverage {
  const state = jobStore.getState();
  const value = selectCoverage(state, chatId, options);
  const memo = memoFor(state);
  const key = coverageKey(chatId, value);
  const cached = memo.coverage.get(key);
  if (cached) return cached;
  memo.coverage.set(key, value);
  return value;
}

export function useJobCoverage(chatId: number, options?: CoverageOptions): Coverage {
  return useSyncExternalStore(subscribeJobs, () => readCoverage(chatId, options));
}

/**
 * Cancels the earliest live text job of one chat: the reply the composer would
 * stop. `jobStore.cancel` leaves the record to the server event, so this is a
 * pure intent with no optimistic mutation.
 */
export async function cancelReply(chatId: number): Promise<void> {
  let earliest: JobRecord | undefined;
  for (const record of selectReplyRecords(jobStore.getState(), chatId)) {
    if (record.phase !== "queued" && record.phase !== "running") continue;
    if (!earliest || isEarlier(record, earliest)) earliest = record;
  }
  if (!earliest) return;
  await jobStore.cancel(earliest.id);
}
