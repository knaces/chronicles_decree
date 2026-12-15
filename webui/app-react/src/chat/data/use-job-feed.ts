// The one producer of the job store for a chat (ui-chat-stream.md 7,
// ui-composer-jobs.md C-11/C-12). The chat sync snapshot carries the server
// `JobView` list; this module merges it and closes records the snapshot no
// longer reports, then keeps one refcounted per-job stream subscription open
// for the mounted host.
//
// Load-bearing rules:
// - No local job mirror: `jobs/job-store.ts` stays the only job state, so a
//   chat component reads `reply-job.ts` and never `jobs/*` directly.
// - One stream manager per document: the refcount owns one
//   `startJobStreams()` handle and closes it with the last consumer;
//   `useJobStreamLease()` lets a shell mount take a second lease (P2-8).
// - An absent snapshot feeds nothing: a missing read is not evidence that every
//   live job finished.

import { useEffect } from "react";
import { jobStore } from "../../jobs/job-store";
import { startJobStreams } from "../../jobs/job-stream";
import type { JobStreamsHandle } from "../../jobs/job-stream";
import type { ChatSyncSnapshot } from "./wire";

function activeIdsOf(snapshot: ChatSyncSnapshot): string[] {
  const ids: string[] = [];
  for (const job of snapshot.jobs ?? []) {
    const state = job.state;
    if (state !== "queued" && state !== "running") continue;
    ids.push(job.id);
  }
  return ids;
}

/** Merge the snapshot's jobs, then close the chat's jobs it no longer lists. */
export function feedJobSnapshot(
  chatId: number,
  snapshot: ChatSyncSnapshot | undefined,
): void {
  if (!snapshot) return;
  jobStore.mergeSnapshot(snapshot.jobs ?? []);
  jobStore.reconcileActive(chatId, activeIdsOf(snapshot));
  // A fresh sync snapshot is server truth for the active job list; it clears a
  // poll transport error without owning the poller's loading flag.
  jobStore.clearTransportError();
}

let streams: JobStreamsHandle | null = null;
let refs = 0;

function acquireStreams(): void {
  if (refs <= 0) streams = startJobStreams();
  refs += 1;
}

function releaseStreams(): void {
  refs -= 1;
  if (refs > 0) return;
  refs = 0;
  streams?.close();
  streams = null;
}

/**
 * One refcounted `startJobStreams()` lease for any shell-level holder. The
 * chat host and the standalone `JobSurfaces` mount both take one; the second
 * consumer is a no-op until the first releases (P2-8).
 */
export function useJobStreamLease(): void {
  useEffect(() => {
    acquireStreams();
    return releaseStreams;
  }, []);
}

/** Feeds the store from the snapshot and subscribes while the host is mounted. */
export function useJobFeed(chatId: number, snapshot: ChatSyncSnapshot | undefined): void {
  useEffect(() => {
    feedJobSnapshot(chatId, snapshot);
  }, [chatId, snapshot]);
  useJobStreamLease();
}
