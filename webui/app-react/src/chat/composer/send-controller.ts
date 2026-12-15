// Send controller: dispatch bookkeeping for the composer
// (ui-composer-jobs.md C-9, section 6 Phase 1). It owns one attempt per chat
// (text snapshot, request id, transport tries, seal marker), the idempotent
// re-send, seal detection, and the restore rules. It is never rendered:
// surfaces read the job store, not this module.
//
// Load-bearing rules:
// - `commit()` validates before any request, then opens one attempt record and
//   POSTs. The promise resolves at accept or definitive failure; seal/settle
//   report later through `onSettle`.
// - Transport retry re-sends with the attempt's `request_id` (chat/command
//   only); the server dedupes text jobs by that id. Image mode is attempted
//   once: a lost response may have created the row and job, so it takes the
//   unconfirmed path instead of duplicating them.
// - A 4xx is definitive: the provisional record is removed and the draft was
//   never cleared. A 409 maps to `busy`.
// - The draft clears once, at accept, and only while the entry still holds the
//   sent text ("clear at accept", unchanged-text guard).
// - Pre-seal error/cancel removes the record and restores the text; post-seal
//   keeps the record (the user row exists) and restores nothing. The branch is
//   observed boundary evidence (`sawRun`), not the seal marker: a forced seal
//   hides the provisional boundary but a job that never ran still restores.

import { ApiError, apiJSON } from "../../api/http";
import { isJobView } from "../../jobs/job-types";
import type { JobRecord } from "../../jobs/job-types";
import { selectByRequestId } from "../../jobs/job-selectors";
import { jobStore } from "../../jobs/job-store";
import type { JobStore, JobStoreState } from "../../jobs/job-store";
import { commandRequest, dispatchCommand, parseCommand } from "./command-dispatch";
import type { CommandOutcome } from "./command-dispatch";
import { useDraftStore } from "./draft-store";
import type { DraftStoreApi } from "./draft-store";

export type DispatchPhase = "idle" | "dispatching" | "accepted" | "sealed" | "failed";

export type SendMode = "chat" | "image" | "command";

export interface SendAttempt {
  requestId: string;
  chatId: number;
  mode: SendMode;
  text: string;
  connectionId: number;
  dispatch: DispatchPhase;
  jobId?: string;
  transportTries: number;
  /**
   * Boundary evidence observed (phase `running`, non-empty `liveText`, or a
   * terminal `done`). A forced seal never sets it: a job that never ran wrote
   * no user row, so its failure must still restore the draft (G-1).
   */
  sawRun: boolean;
  error?: { message: string; code?: string };
}

export interface CommitInput {
  chatId: number;
  text: string;
  connectionId: number | null;
  mode?: SendMode;
  transportUp?: boolean;
  requestId?: string;
}

export type CommitResult =
  | { ok: true; requestId: string; jobId: string; dispatch: DispatchPhase }
  | {
      ok: false;
      requestId?: string;
      reason:
        | "empty"
        | "no-connection"
        | "offline"
        | "dispatching"
        | "rejected"
        | "busy"
        | "unconfirmed";
      dispatch: DispatchPhase;
      error?: string;
      unconfirmed?: boolean;
    };

export type SettleOutcome =
  | "accepted"
  | "sealed"
  | "failed-definitive"
  | "failed-unconfirmed"
  | "cancelled-pre-seal"
  | "error-pre-seal"
  | "failed-post-seal";

export interface SettleResult {
  chatId: number;
  requestId: string;
  outcome: SettleOutcome;
  jobId?: string;
  error?: string;
  notice?: string;
  recovery?: { text: string };
}

export interface SendControllerOptions {
  jobs?: JobStore;
  draft?: DraftStoreApi;
  sleep?: (ms: number) => Promise<void>;
  newRequestId?: () => string;
  sealTimeoutMs?: number;
  onSettle?: (result: SettleResult) => void;
}

export interface SendController {
  commit(input: CommitInput): Promise<CommitResult>;
  attempt(chatId: number): SendAttempt | undefined;
  /**
   * Registers a settle sink (P2-6). `options.onSettle` and every listener fire
   * for the same result; the returned function removes only this listener.
   */
  onSettle(listener: (result: SettleResult) => void): () => void;
  dispose(): void;
}

export const MAX_TRANSPORT_TRIES = 3;
export const TRANSPORT_BACKOFF_MS: readonly number[] = [500, 1000, 2000];
export const SEAL_TIMEOUT_MS = 10_000;

let requestCounter = 0;

/** `crypto.randomUUID()` with a monotonic fallback for older runtimes. */
function defaultRequestId(): string {
  const cryptoObject = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  requestCounter += 1;
  return `req-${Date.now().toString(36)}-${requestCounter.toString(36)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type PostFailure =
  | { kind: "transport"; message: string }
  | { kind: "definitive"; status: number; message: string; code: string }
  | { kind: "unparsed"; message: string };

function classifyFailure(error: unknown): PostFailure {
  if (error instanceof ApiError) {
    if (error.status === 0 || error.status >= 500) {
      return { kind: "transport", message: error.message };
    }
    return { kind: "definitive", status: error.status, message: error.message, code: error.code };
  }
  // A 2xx body that could not be parsed: the server answered, so re-sending
  // would risk a duplicate. Any other throw is a transport failure.
  if (error instanceof SyntaxError) return { kind: "unparsed", message: error.message };
  return { kind: "transport", message: messageOf(error) };
}

/** `body.image.url` for the image accept envelope; "" when absent. */
function imageUrl(body: Record<string, unknown>): string {
  const image = body.image;
  if (!isRecord(image)) return "";
  return typeof image.url === "string" ? image.url : "";
}

export function createSendController(options: SendControllerOptions = {}): SendController {
  const jobs = options.jobs ?? jobStore;
  const draft = options.draft ?? useDraftStore;
  const sleep =
    options.sleep ??
    ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const newRequestId = options.newRequestId ?? defaultRequestId;
  const sealTimeoutMs = options.sealTimeoutMs ?? SEAL_TIMEOUT_MS;
  const onSettle = options.onSettle;

  const attempts = new Map<number, SendAttempt>();
  const sealTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const settleListeners = new Set<(result: SettleResult) => void>();
  let suspendSettle = false;
  let disposed = false;

  const emit = (result: SettleResult): void => {
    onSettle?.(result);
    for (const listener of [...settleListeners]) listener(result);
  };

  const clearSealTimer = (requestId: string): void => {
    const timer = sealTimers.get(requestId);
    if (timer === undefined) return;
    clearTimeout(timer);
    sealTimers.delete(requestId);
  };

  const sealedResult = (attempt: SendAttempt): SettleResult => {
    const result: SettleResult = {
      chatId: attempt.chatId,
      requestId: attempt.requestId,
      outcome: "sealed",
    };
    if (attempt.jobId !== undefined) result.jobId = attempt.jobId;
    return result;
  };

  const seal = (attempt: SendAttempt, forced: boolean): void => {
    if (attempt.dispatch !== "accepted") return;
    attempt.dispatch = "sealed";
    clearSealTimer(attempt.requestId);
    jobs.sealAttempt(attempt.requestId);
    if (forced && import.meta.env.DEV) {
      console.warn(
        `[send] forced seal for ${attempt.requestId}: no boundary evidence after ${sealTimeoutMs} ms`,
      );
    }
    emit(sealedResult(attempt));
  };

  /** Restores the attempt text unless the user typed again meanwhile. */
  const restoreDraft = (attempt: SendAttempt): Pick<SettleResult, "notice" | "recovery"> => {
    const current = draft.getState().byChat[String(attempt.chatId)]?.text ?? "";
    if (current.trim() === "") {
      draft.getState().setText(attempt.chatId, attempt.text);
      return { notice: "text restored" };
    }
    return { notice: "text available", recovery: { text: attempt.text } };
  };

  const settleTerminal = (attempt: SendAttempt, record: JobRecord): void => {
    const jobId = attempt.jobId ?? (record.id.startsWith("attempt:") ? undefined : record.id);
    attempts.delete(attempt.chatId);
    clearSealTimer(attempt.requestId);

    if (attempt.sawRun) {
      const result: SettleResult = {
        chatId: attempt.chatId,
        requestId: attempt.requestId,
        outcome: "failed-post-seal",
      };
      if (jobId !== undefined) result.jobId = jobId;
      if (record.error !== undefined) result.error = record.error;
      emit(result);
      return;
    }

    jobs.remove(record.id);
    const restored = restoreDraft(attempt);
    const result: SettleResult = {
      chatId: attempt.chatId,
      requestId: attempt.requestId,
      outcome: record.phase === "cancelled" ? "cancelled-pre-seal" : "error-pre-seal",
      ...restored,
    };
    if (jobId !== undefined) result.jobId = jobId;
    if (record.error !== undefined) result.error = record.error;
    emit(result);
  };

  const evaluate = (): void => {
    if (suspendSettle || disposed) return;
    const state: JobStoreState = jobs.getState();
    for (const attempt of [...attempts.values()]) {
      if (attempts.get(attempt.chatId) !== attempt) continue;
      const record = selectByRequestId(state, attempt.requestId);
      if (!record) continue;
      if (record.phase === "running" || (record.liveText ?? "") !== "" || record.phase === "done") {
        // Real boundary evidence: the user row exists (M-6), so a later
        // failure is post-seal. A forced seal alone is not evidence.
        attempt.sawRun = true;
        seal(attempt, false);
      }
      if (record.phase === "error" || record.phase === "cancelled") {
        settleTerminal(attempt, record);
      } else if (record.phase === "done") {
        attempts.delete(attempt.chatId);
        clearSealTimer(attempt.requestId);
      }
    }
  };

  const armSealTimer = (attempt: SendAttempt): void => {
    const timer = setTimeout(() => {
      sealTimers.delete(attempt.requestId);
      if (attempts.get(attempt.chatId) === attempt) seal(attempt, true);
    }, sealTimeoutMs);
    sealTimers.set(attempt.requestId, timer);
  };

  const unsubscribe = jobs.subscribe(() => evaluate());

  /** Clear at accept: only while the draft still holds exactly what was sent. */
  const clearDraft = (chatId: number, text: string): void => {
    const entry = draft.getState().byChat[String(chatId)];
    if (!entry || entry.text !== text) return;
    draft.getState().setText(chatId, "");
  };

  /**
   * Command dispatch (P2-5): a leading token wins the send. The mapping and the
   * refusal copy live in `command-dispatch.ts`; failure classification, the
   * attempt record, and the clear-at-accept rule stay here so there is one
   * owner. Command POSTs are attempted once: image POSTs are not deduped
   * (P1-3) and `/db` is a write, so a lost response is `unconfirmed`.
   */
  const commitCommand = async (args: {
    chatId: number;
    text: string;
    connectionId: number;
    requestId: string;
  }): Promise<CommitResult> => {
    const { chatId, text, connectionId, requestId } = args;
    const parsed = parseCommand(text);
    if (!parsed) {
      return { ok: false, requestId, reason: "rejected", dispatch: "idle", error: "Not a command." };
    }
    const plan = commandRequest(chatId, parsed, requestId);
    if (!plan) {
      return {
        ok: false,
        requestId,
        reason: "rejected",
        dispatch: "idle",
        error: `${parsed.token} is not available yet.`,
      };
    }

    const attempt: SendAttempt = {
      requestId,
      chatId,
      mode: "command",
      text,
      connectionId,
      dispatch: "dispatching",
      transportTries: 1,
      sawRun: true,
    };
    attempts.set(chatId, attempt);
    const provisionalId =
      plan.kind === null
        ? null
        : jobs.openAttempt({ requestId, chatId, kind: plan.kind });

    let outcome: CommandOutcome;
    try {
      outcome = await dispatchCommand(chatId, parsed, { requestId });
    } catch (error) {
      const failure = classifyFailure(error);
      attempts.delete(chatId);
      attempt.dispatch = "failed";
      if (failure.kind === "definitive") {
        attempt.error = { message: failure.message, code: failure.code };
        if (provisionalId !== null) jobs.remove(provisionalId);
        emit({ chatId, requestId, outcome: "failed-definitive", error: failure.message });
        return {
          ok: false,
          requestId,
          reason: failure.status === 409 ? "busy" : "rejected",
          dispatch: "failed",
          error: failure.message,
        };
      }
      attempt.error = { message: failure.message };
      // Keep the provisional record as `unconfirmed`: the server may have
      // accepted one attempt even though every response was lost.
      if (provisionalId !== null) jobs.failAttempt(requestId, failure.message, false);
      emit({ chatId, requestId, outcome: "failed-unconfirmed", error: failure.message });
      return {
        ok: false,
        requestId,
        reason: "unconfirmed",
        dispatch: "failed",
        error: failure.message,
        unconfirmed: true,
      };
    }

    if (plan.kind !== null && outcome.job === undefined) {
      attempts.delete(chatId);
      if (provisionalId !== null) jobs.failAttempt(requestId, "unconfirmed response", false);
      emit({ chatId, requestId, outcome: "failed-unconfirmed", error: "unconfirmed response" });
      return {
        ok: false,
        requestId,
        reason: "unconfirmed",
        dispatch: "failed",
        error: "unconfirmed response",
        unconfirmed: true,
      };
    }

    const jobId = outcome.job?.id ?? "";
    if (outcome.job && plan.kind !== null) {
      suspendSettle = true;
      try {
        jobs.acceptAttempt(requestId, outcome.job);
        if (plan.kind === "image" && outcome.imageUrl !== undefined) {
          jobs.attachImage(outcome.job.id, outcome.imageUrl);
        }
      } finally {
        suspendSettle = false;
      }
      jobs.sealAttempt(requestId);
    } else if (provisionalId !== null) {
      jobs.remove(provisionalId);
    }

    clearDraft(chatId, text);
    attempt.dispatch = "sealed";
    attempts.delete(chatId);
    const accepted: SettleResult = { chatId, requestId, outcome: "accepted" };
    if (jobId !== "") accepted.jobId = jobId;
    emit(accepted);
    const result: CommitResult = { ok: true, requestId, jobId, dispatch: "sealed" };
    return result;
  };

  const commit = async (input: CommitInput): Promise<CommitResult> => {
    const mode: SendMode = input.mode ?? "chat";

    if (disposed) {
      return { ok: false, reason: "rejected", dispatch: "idle", error: "send controller disposed" };
    }
    if (!(input.chatId > 0)) {
      return { ok: false, reason: "rejected", dispatch: "idle", error: "invalid chat" };
    }
    if (input.text.trim() === "") {
      return { ok: false, reason: "empty", dispatch: "idle" };
    }
    if (input.connectionId === null) {
      return { ok: false, reason: "no-connection", dispatch: "idle" };
    }
    if (input.transportUp === false) {
      return { ok: false, reason: "offline", dispatch: "idle" };
    }
    const inFlight = attempts.get(input.chatId);
    if (inFlight) {
      return {
        ok: false,
        requestId: inFlight.requestId,
        reason: "dispatching",
        dispatch: inFlight.dispatch,
      };
    }

    const { chatId, text, connectionId } = input;
    const requestId = input.requestId ?? newRequestId();
    if (mode === "command") {
      return commitCommand({ chatId, text, connectionId, requestId });
    }
    const attempt: SendAttempt = {
      requestId,
      chatId,
      mode,
      text,
      connectionId,
      dispatch: "dispatching",
      transportTries: 0,
      sawRun: false,
    };
    attempts.set(chatId, attempt);
    const provisionalId = jobs.openAttempt({
      requestId,
      chatId,
      kind: mode === "image" ? "image" : "reply",
      // Command attempts deliberately carry no boundary text.
      text: mode === "chat" ? text : undefined,
    });

    const isImage = mode === "image";
    const path = isImage ? `/chats/${chatId}/images` : `/chats/${chatId}/reply`;
    const body = isImage ? { prompt: text, request_id: requestId } : { text, request_id: requestId };

    const failDefinitive = (failure: PostFailure & { kind: "definitive" }): CommitResult => {
      attempt.error = { message: failure.message, code: failure.code };
      attempts.delete(chatId);
      jobs.remove(provisionalId);
      emit({
        chatId,
        requestId,
        outcome: "failed-definitive",
        error: failure.message,
      });
      return {
        ok: false,
        requestId,
        reason: failure.status === 409 ? "busy" : "rejected",
        dispatch: "failed",
        error: failure.message,
      };
    };

    const failUnconfirmed = (message: string): CommitResult => {
      attempt.error = { message };
      attempts.delete(chatId);
      jobs.failAttempt(requestId, message, false);
      emit({ chatId, requestId, outcome: "failed-unconfirmed", error: message });
      return {
        ok: false,
        requestId,
        reason: "unconfirmed",
        dispatch: "failed",
        error: message,
        unconfirmed: true,
      };
    };

    let response: unknown;
    for (;;) {
      attempt.transportTries += 1;
      try {
        response = await apiJSON<unknown>(path, { method: "POST", body });
        break;
      } catch (error) {
        const failure = classifyFailure(error);
        if (failure.kind === "definitive") return failDefinitive(failure);
        if (failure.kind === "unparsed") return failUnconfirmed(failure.message);
        const retryable = !isImage && attempt.transportTries < MAX_TRANSPORT_TRIES;
        if (!retryable) return failUnconfirmed(failure.message);
        const delay =
          TRANSPORT_BACKOFF_MS[attempt.transportTries - 1] ??
          TRANSPORT_BACKOFF_MS[TRANSPORT_BACKOFF_MS.length - 1] ??
          0;
        await sleep(delay);
      }
    }

    const envelope = isRecord(response) ? response : {};
    const view = envelope.job;
    if (!isJobView(view)) return failUnconfirmed("unconfirmed response");

    attempt.jobId = view.id;
    attempt.dispatch = "accepted";
    suspendSettle = true;
    try {
      jobs.acceptAttempt(requestId, view);
      if (isImage) jobs.attachImage(view.id, imageUrl(envelope));
    } finally {
      suspendSettle = false;
    }

    clearDraft(chatId, text);

    if (mode === "chat") {
      armSealTimer(attempt);
    } else {
      // Image and command modes write no boundary row: seal on 2xx.
      attempt.dispatch = "sealed";
      jobs.sealAttempt(requestId);
    }

    emit({ chatId, requestId, outcome: "accepted", jobId: view.id });
    evaluate();
    return { ok: true, requestId, jobId: view.id, dispatch: attempt.dispatch };
  };

  return {
    commit,
    attempt: (chatId) => attempts.get(chatId),
    onSettle(listener) {
      settleListeners.add(listener);
      return () => {
        settleListeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      for (const timer of sealTimers.values()) clearTimeout(timer);
      sealTimers.clear();
      attempts.clear();
      settleListeners.clear();
    },
  };
}

/** One controller per document, bound to the shared job and draft stores. */
export const sendController: SendController = createSendController();
