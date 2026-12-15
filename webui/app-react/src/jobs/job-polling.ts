// Shell-level job poller (ui-composer-jobs.md C-12, 4.1, section 6 Phase 1).
// `GET /chats/{id}/jobs?state=active` is the feed-completeness source; the
// per-job SSE stream is status only. The 5 s timer lives here, not in a rail
// panel, so completions stay visible when the panel is closed.
// Load-bearing rules:
// - Poll only while the document is visible and (a live record exists for the
//   chat OR the notifications panel is open); focus/visibility poll at once.
// - A live record missing from the active list is fetched once with
//   `GET /jobs/{id}`: 404 closes it as `done` + `unconfirmed`.
// - `chatId === null` starts nothing; `client-only` attempt records are never
//   fetched from the server.

import { useEffect } from "react";
import { ApiError, apiJSON } from "../api/http";
import { isJobView } from "./job-types";
import { jobStore } from "./job-store";
import type { JobStore } from "./job-store";
import type { JobRecord } from "./job-types";
import type { JobView } from "../chat/data/wire";

const DEFAULT_INTERVAL_MS = 5_000;
const ATTEMPT_PREFIX = "attempt:";
const FALLBACK_POLL_ERROR = "The job list could not be refreshed.";

/** Active pollers in this document; the one retry seam for job state cells. */
const activePollers = new Set<() => Promise<void>>();

/**
 * Retry seam for the shared job state cells: runs the already-mounted poller
 * once instead of constructing a second poller. No active poller is a no-op.
 */
export async function refreshActiveJobs(): Promise<void> {
  const pollers = [...activePollers];
  await Promise.all(pollers.map((poll) => poll().catch(() => undefined)));
}

function transportErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  if (typeof error === "string" && error.trim() !== "") return error;
  return FALLBACK_POLL_ERROR;
}

function readNavigatorOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export interface JobPollingOptions {
  chatId: number | null;
  jobs?: JobStore;
  intervalMs?: number;
  isPanelOpen?: () => boolean;
  onError?: (error: unknown) => void;
}

export interface JobPollingHandle {
  pollNow(): Promise<void>;
  stop(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function documentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function parseJobs(body: unknown): JobView[] {
  if (!isRecord(body) || !Array.isArray(body.jobs)) return [];
  return body.jobs.filter(isJobView);
}

function liveForChat(jobs: JobStore, chatId: number): JobRecord[] {
  const state = jobs.getState();
  const live: JobRecord[] = [];
  for (const id of state.order) {
    const record = state.byId[id];
    if (!record || record.chatId !== chatId) continue;
    if (record.phase !== "queued" && record.phase !== "running") continue;
    if (record.id.startsWith(ATTEMPT_PREFIX)) continue;
    live.push(record);
  }
  return live;
}

export function startJobPolling(options: JobPollingOptions): JobPollingHandle {
  const { chatId } = options;
  const jobs = options.jobs ?? jobStore;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  if (chatId === null || chatId <= 0) {
    return { pollNow: () => Promise.resolve(), stop: () => {} };
  }
  let stopped = false;
  let inFlight: Promise<void> | null = null;

  const pollOnce = async (): Promise<void> => {
    jobs.setLoading(true);
    try {
      let views: JobView[];
      try {
        const body = await apiJSON<unknown>(`/chats/${chatId}/jobs?state=active`);
        views = parseJobs(body);
      } catch (error) {
        jobs.reportTransportError(transportErrorMessage(error));
        options.onError?.(error);
        return;
      }
      jobs.mergeSnapshot(views);
      jobs.clearTransportError();
      const active = new Set(views.map((view) => view.id));
      for (const record of liveForChat(jobs, chatId)) {
        if (active.has(record.id)) continue;
        try {
          const body = await apiJSON<unknown>(`/jobs/${encodeURIComponent(record.id)}`);
          const view = isRecord(body) ? body.job : undefined;
          // Only `list()` recomputes a position; a single view is never authoritative.
          if (isJobView(view)) jobs.mergeSnapshot([{ ...view, queue_position: undefined }]);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) jobs.resolveMissing(record.id);
          else {
            jobs.reportTransportError(transportErrorMessage(error));
            options.onError?.(error);
          }
        }
      }
    } finally {
      jobs.setLoading(false);
    }
  };

  const pollNow = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight) return inFlight;
    if (documentHidden()) return Promise.resolve();
    inFlight = pollOnce().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const shouldPoll = (): boolean => {
    if (documentHidden()) return false;
    if (options.isPanelOpen?.() === true) return true;
    return liveForChat(jobs, chatId).length > 0;
  };

  const timer = setInterval(() => {
    if (!stopped && shouldPoll()) void pollNow();
  }, intervalMs);

  const onFocus = (): void => {
    void pollNow();
  };
  const onVisibility = (): void => {
    if (!documentHidden()) void pollNow();
  };
  if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }

  activePollers.add(pollNow);

  return {
    pollNow,
    stop(): void {
      if (stopped) return;
      stopped = true;
      activePollers.delete(pollNow);
      clearInterval(timer);
      if (typeof window !== "undefined") window.removeEventListener("focus", onFocus);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    },
  };
}

/** One poller per shell mount, keyed by the open chat. */
export function useJobPolling(
  chatId: number | null,
  options: Omit<JobPollingOptions, "chatId"> = {},
): void {
  const { jobs, intervalMs, isPanelOpen, onError } = options;
  useEffect(() => {
    const target = jobs ?? jobStore;
    const syncOnline = (): void => {
      target.setOnline(readNavigatorOnline());
    };
    syncOnline();
    if (typeof window !== "undefined") {
      window.addEventListener("online", syncOnline);
      window.addEventListener("offline", syncOnline);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", syncOnline);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("online", syncOnline);
        window.removeEventListener("offline", syncOnline);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", syncOnline);
      }
    };
  }, [jobs]);
  useEffect(() => {
    const handle = startJobPolling({ chatId, jobs, intervalMs, isPanelOpen, onError });
    return () => {
      handle.stop();
    };
  }, [chatId, jobs, intervalMs, isPanelOpen, onError]);
}
