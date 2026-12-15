// Stop & Send ordering (ui-composer-jobs.md C-10, P2-15).
// A send during `running` is serial: cancel the live text job, wait for its
// terminal event (or the 5 s cap), then dispatch. Without the wait the new
// POST can hit `409 busy` right after the user confirmed.
//
// The phase read is `chat/state/reply-job.ts`; the job store is used only as
// the change notification channel (no second reply phase lives here).

import { jobStore } from "../../jobs/job-store";
import { readReplyJob } from "../state/reply-job";
import { cancelReply } from "../state/reply-job";
import type { ReplyPhase } from "../state/reply-job";

export const STOP_TERMINAL_TIMEOUT_MS = 5_000;

function isLivePhase(phase: ReplyPhase): boolean {
  return phase === "queued" || phase === "running";
}

export type WaitSubscribe = (listener: () => void) => () => void;

export interface WaitOptions {
  timeoutMs?: number;
  readPhase?: (chatId: number) => ReplyPhase;
  subscribe?: WaitSubscribe;
  setTimer?: (handler: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** Resolves `true` when the chat has no live text job, `false` on timeout. */
export function waitForReplyStop(chatId: number, options: WaitOptions = {}): Promise<boolean> {
  const readPhase = options.readPhase ?? ((id: number) => readReplyJob(id).phase);
  if (!isLivePhase(readPhase(chatId))) return Promise.resolve(true);

  const subscribe: WaitSubscribe =
    options.subscribe ?? ((listener) => jobStore.subscribe(() => listener()));
  const setTimer =
    options.setTimer ?? ((handler: () => void, ms: number) => setTimeout(handler, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const timeoutMs = options.timeoutMs ?? STOP_TERMINAL_TIMEOUT_MS;

  return new Promise((resolve) => {
    let done = false;
    let timer: unknown;
    let unsubscribe: (() => void) | undefined;

    const finish = (stopped: boolean): void => {
      if (done) return;
      done = true;
      unsubscribe?.();
      if (timer !== undefined) clearTimer(timer);
      resolve(stopped);
    };

    unsubscribe = subscribe(() => {
      if (!isLivePhase(readPhase(chatId))) finish(true);
    });
    timer = setTimer(() => finish(false), timeoutMs);
    if (done) clearTimer(timer);
  });
}

export interface DispatchOutcome {
  ok: boolean;
  reason?: string;
  error?: string;
}

export interface StopAndSendOptions {
  dispatch: () => Promise<DispatchOutcome>;
  cancel?: (chatId: number) => Promise<void>;
  /** Runs after a successful cancel, before waiting (query invalidation). */
  afterCancel?: (chatId: number) => void;
  wait?: (chatId: number, timeoutMs: number) => Promise<boolean>;
  timeoutMs?: number;
}

export type StopAndSendResult =
  | { ok: true; stopped: boolean }
  | { ok: false; reason: "cancel-failed" | "still-stopping" | "dispatch-failed"; error?: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Cancel -> wait -> dispatch. A `409 busy` after the wait is `still-stopping`
 * (the draft was never cleared, so the typed text stays); a timeout dispatches
 * anyway, because the server may have already finished.
 */
export async function stopAndSend(
  chatId: number,
  options: StopAndSendOptions,
): Promise<StopAndSendResult> {
  const cancel = options.cancel ?? cancelReply;
  const wait =
    options.wait ??
    ((id: number, timeoutMs: number) => waitForReplyStop(id, { timeoutMs }));
  const timeoutMs = options.timeoutMs ?? STOP_TERMINAL_TIMEOUT_MS;

  try {
    await cancel(chatId);
  } catch (error) {
    return { ok: false, reason: "cancel-failed", error: messageOf(error) };
  }
  options.afterCancel?.(chatId);

  const stopped = await wait(chatId, timeoutMs);
  const outcome = await options.dispatch();
  if (outcome.ok) return { ok: true, stopped };
  if (outcome.reason === "busy") {
    return {
      ok: false,
      reason: "still-stopping",
      error: outcome.error ?? "The current reply is still stopping.",
    };
  }
  return {
    ok: false,
    reason: "dispatch-failed",
    error: outcome.error ?? "The message could not be sent.",
  };
}
