// Job store: one zustand/vanilla store per document (ui-composer-jobs.md
// C-11, C-12, section 6 Phase 1). Plane 2 presentation state derived from the
// server `JobView`; `JobRecord.phase` is the only stored job phase.
// Load-bearing rules:
// - One record per attempt: `openAttempt` then `queued` replaces by id in the
//   same order slot; the count never grows for one send.
// - A new attempt clears the chat's previous `error`/`cancelled` notice.
// - No optimistic cancel/dismiss of a live record; `cancel` never mutates.
// - Retention caps at 200, oldest dismissed terminal first, never a live one.

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";
import { ApiError, apiJSON } from "../api/http";
import { DEFAULT_JOB_TRANSPORT, reduceJobFrame, reduceJobSnapshot } from "./job-reducer";
import type { JobStoreState, JobTransportState } from "./job-reducer";
import {
  isTerminalPhase,
  isTextKind,
  jobSubtitle,
  jobTitle,
  mergeAttempt,
  toJobRecord,
} from "./job-types";
import type { JobKind, JobRecord } from "./job-types";
import type { JobView } from "../chat/data/wire";

export type { JobStoreState, JobTransportState } from "./job-reducer";

export const MAX_RECORDS = 200;

const ATTEMPT_PREFIX = "attempt:";
const FALLBACK_TRANSPORT_ERROR = "The job list could not be refreshed.";

export interface JobAttemptInput {
  requestId: string;
  chatId: number;
  kind: JobKind;
  text?: string;
}

export interface JobStore {
  getState(): JobStoreState;
  subscribe(listener: (state: JobStoreState) => void): () => void;
  setTransport(patch: Partial<JobTransportState>): void;
  reportTransportError(message: string): void;
  clearTransportError(): void;
  setOnline(online: boolean): void;
  setLoading(loading: boolean): void;
  openAttempt(input: JobAttemptInput): string;
  applyFrame(event: string, data: unknown): void;
  mergeSnapshot(views: readonly JobView[]): void;
  reconcileActive(chatId: number, activeIds: readonly string[]): void;
  acceptAttempt(requestId: string, view: JobView): void;
  sealAttempt(requestId: string): void;
  failAttempt(requestId: string, error: string, definitive: boolean): void;
  attachImage(jobId: string, url: string): void;
  resolveMissing(id: string): void;
  dismiss(id: string): void;
  clearCompleted(): void;
  remove(id: string): void;
  cancel(id: string): Promise<void>;
  cancelQueued(chatId: number): Promise<number>;
  cancelRunning(chatId: number): Promise<number>;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Client retention: 200 records, dropping the oldest dismissed terminal
 * first, then the oldest terminal; a live record is never dropped.
 */
function capRecords(state: JobStoreState): JobStoreState {
  if (state.order.length <= MAX_RECORDS) return state;
  const byId = { ...state.byId };
  const order = [...state.order];
  const original = order.length;
  let excess = order.length - MAX_RECORDS;
  const drop = (at: number): void => {
    const id = order[at];
    if (id === undefined) return;
    delete byId[id];
    order.splice(at, 1);
    excess -= 1;
  };
  for (let index = order.length - 1; index >= 0 && excess > 0; index -= 1) {
    const record = byId[order[index]];
    if (record && record.dismissed && isTerminalPhase(record.phase)) drop(index);
  }
  for (let index = order.length - 1; index >= 0 && excess > 0; index -= 1) {
    const record = byId[order[index]];
    if (record && isTerminalPhase(record.phase)) drop(index);
  }
  return order.length === original ? state : { ...state, byId, order };
}

export function createJobStore(): JobStore {
  const store: StoreApi<JobStoreState> = createStore<JobStoreState>()(() => ({
    byId: {},
    order: [],
  }));

  const commit = (state: JobStoreState): void => {
    const current = store.getState();
    // Reducers return only `{ byId, order }`; carry the ephemeral transport
    // signal across every commit so a poll error never clears on a snapshot.
    const preserved =
      current.transport === undefined || state.transport === current.transport
        ? state
        : state.transport === undefined
          ? { ...state, transport: current.transport }
          : state;
    const capped = capRecords(preserved);
    if (capped !== current) store.setState(capped);
  };

  const setTransport = (patch: Partial<JobTransportState>): void => {
    const current = store.getState();
    const prev = current.transport ?? DEFAULT_JOB_TRANSPORT;
    const next: JobTransportState = {
      online: patch.online ?? prev.online,
      error: patch.error === undefined ? prev.error : patch.error,
      loading: patch.loading ?? prev.loading,
    };
    if (
      prev.online === next.online &&
      prev.error === next.error &&
      prev.loading === next.loading
    ) {
      return;
    }
    store.setState({ ...current, transport: next });
  };

  const findRecordId = (match: (record: JobRecord) => boolean): string | null => {
    const state = store.getState();
    for (const id of state.order) {
      const record = state.byId[id];
      if (record && match(record)) return id;
    }
    return null;
  };

  const patch = (id: string, update: (record: JobRecord) => JobRecord): void => {
    const state = store.getState();
    const record = state.byId[id];
    if (!record) return;
    const next = update(record);
    if (next === record) return;
    commit({ byId: { ...state.byId, [id]: next }, order: state.order });
  };

  const removeRecord = (id: string): void => {
    const state = store.getState();
    if (!state.byId[id]) return;
    const byId = { ...state.byId };
    delete byId[id];
    commit({ byId, order: state.order.filter((item) => item !== id) });
  };

  const cancelAll = async (chatId: number, action: "clear" | "cancel-active"): Promise<number> => {
    if (!(chatId > 0)) return 0;
    const body = await apiJSON<unknown>(`/chats/${chatId}/jobs/${action}`, { method: "POST" });
    return isRecord(body) && typeof body.cancelled === "number" ? body.cancelled : 0;
  };

  return {
    getState: () => store.getState(),

    subscribe: (listener) => store.subscribe((state) => listener(state)),

    setTransport,

    reportTransportError(message) {
      setTransport({
        error: message.trim() === "" ? FALLBACK_TRANSPORT_ERROR : message,
      });
    },

    clearTransportError() {
      setTransport({ error: null });
    },

    setOnline(online) {
      setTransport({ online });
    },

    setLoading(loading) {
      setTransport({ loading });
    },

    openAttempt(input) {
      const state = store.getState();
      const id = `${ATTEMPT_PREFIX}${input.requestId}`;
      const byId: Record<string, JobRecord> = {};
      const order: string[] = [];
      for (const key of state.order) {
        const record = state.byId[key];
        if (!record || key === id) continue;
        const superseded =
          record.chatId === input.chatId &&
          isTextKind(record.kind) &&
          (record.phase === "error" || record.phase === "cancelled");
        if (superseded) continue;
        byId[key] = record;
        order.push(key);
      }
      const record: JobRecord = {
        id,
        requestId: input.requestId,
        kind: input.kind,
        chatId: input.chatId,
        phase: "queued",
        phaseLabel: "queued",
        title: jobTitle(input.kind),
        subtitle: jobSubtitle(input.text),
        createdAt: nowSeconds(),
        dismissed: false,
      };
      if (input.text !== undefined) record.text = input.text;
      byId[id] = record;
      order.unshift(id);
      commit({ byId, order });
      return id;
    },

    applyFrame(event, data) {
      commit(reduceJobFrame(store.getState(), event, data));
    },

    mergeSnapshot(views) {
      commit(reduceJobSnapshot(store.getState(), views));
    },

    /**
     * The server list is the live-set authority (ui-chat-stream.md 7): a
     * queued/running server-id record this chat reports but the snapshot no
     * longer lists never finishes, so it closes as done/unconfirmed.
     * `attempt:` records are client-only and terminal records already ended.
     */
    reconcileActive(chatId, activeIds) {
      if (!(chatId > 0)) return;
      const state = store.getState();
      const active = new Set(activeIds);
      const byId = { ...state.byId };
      let changed = false;
      for (const id of state.order) {
        const record = byId[id];
        if (!record) continue;
        if (record.chatId !== chatId) continue;
        if (!isTextKind(record.kind)) continue;
        if (record.phase !== "queued" && record.phase !== "running") continue;
        if (id.startsWith(ATTEMPT_PREFIX) || active.has(id)) continue;
        const next: JobRecord = { ...record, phase: "done", phaseLabel: "unconfirmed" };
        delete next.liveText;
        delete next.queuePosition;
        byId[id] = next;
        changed = true;
      }
      if (!changed) return;
      commit({ byId, order: state.order });
    },

    acceptAttempt(requestId, view) {
      const state = store.getState();
      const attemptId = `${ATTEMPT_PREFIX}${requestId}`;
      const record = state.byId[attemptId];
      if (!record) {
        commit(reduceJobSnapshot(state, [view]));
        return;
      }
      const merged = mergeAttempt(record, toJobRecord(view));
      const byId = { ...state.byId };
      delete byId[attemptId];
      byId[merged.id] = merged;
      commit({
        byId,
        order: state.order.map((id) => (id === attemptId ? merged.id : id)),
      });
    },

    sealAttempt(requestId) {
      const id = findRecordId((record) => record.requestId === requestId);
      if (id === null) return;
      patch(id, (record) => (record.sealed === true ? record : { ...record, sealed: true }));
    },

    failAttempt(requestId, error, definitive) {
      const id = findRecordId((record) => record.requestId === requestId);
      if (id === null) return;
      if (definitive) {
        removeRecord(id);
        return;
      }
      patch(id, (record) => {
        const next: JobRecord = {
          ...record,
          phase: "error",
          phaseLabel: "unconfirmed",
          error,
          networkIssue: true,
        };
        delete next.text;
        return next;
      });
    },

    attachImage(jobId, url) {
      if (url === "") return;
      patch(jobId, (record) =>
        record.thumbnailUrl === url ? record : { ...record, thumbnailUrl: url },
      );
    },

    resolveMissing(id) {
      patch(id, (record) => {
        if (isTerminalPhase(record.phase)) return record;
        const next: JobRecord = { ...record, phase: "done", phaseLabel: "unconfirmed" };
        delete next.liveText;
        delete next.queuePosition;
        return next;
      });
    },

    dismiss(id) {
      patch(id, (record) =>
        !isTerminalPhase(record.phase) || record.dismissed
          ? record
          : { ...record, dismissed: true },
      );
    },

    clearCompleted() {
      const state = store.getState();
      const byId = { ...state.byId };
      let changed = false;
      for (const id of state.order) {
        const record = byId[id];
        if (!record || !isTerminalPhase(record.phase) || record.dismissed) continue;
        byId[id] = { ...record, dismissed: true };
        changed = true;
      }
      if (changed) commit({ byId, order: state.order });
    },

    remove(id) {
      removeRecord(id);
    },

    async cancel(id) {
      const record = store.getState().byId[id];
      if (!record || record.chatId === null || record.chatId <= 0) return;
      try {
        await apiJSON<unknown>(
          `/chats/${record.chatId}/jobs/${encodeURIComponent(id)}/cancel`,
          { method: "POST" },
        );
      } catch (error) {
        // 404: the job already moved on; the SSE event or the snapshot is the
        // authority. Any other error rejects to the caller.
        if (error instanceof ApiError && error.status === 404) return;
        throw error;
      }
    },

    cancelQueued(chatId) {
      return cancelAll(chatId, "clear");
    },

    cancelRunning(chatId) {
      return cancelAll(chatId, "cancel-active");
    },
  };
}

/** One store per document (C-12); `createJobStore` exists for tests. */
export const jobStore: JobStore = createJobStore();
