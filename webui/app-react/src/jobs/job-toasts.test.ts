// Job toasts (ui-composer-jobs.md C-14, C-15, 4.11; section 11 Phase 2 rows
// `job-no-toast-when-dock-visible`, `job-toast-once-per-id`; Phase 3 rows
// `job-toast-focused-window-only`, `job-toast-dismissed-hidden`).

import { beforeEach, describe, expect, it, vi } from "vitest";
import { notifications } from "@mantine/notifications";
import { fakeJobView } from "../test/job-fixtures";
import { toJobRecord } from "./job-types";
import type { JobRecord } from "./job-types";
import type { JobStoreState } from "./job-reducer";
import { createJobStore } from "./job-store";
import { selectCounts, selectDock } from "./job-selectors";
import {
  jobToast,
  planJobToastHides,
  planJobToasts,
  shouldToast,
  syncJobToasts,
} from "./job-toasts";
import type { ToastContext } from "./job-toasts";

vi.mock("@mantine/notifications", () => ({
  notifications: { show: vi.fn(), hide: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const FOCUSED: ToastContext = {
  dockExpanded: false,
  inDock: false,
  documentVisible: true,
  windowFocused: true,
};

function rec(overrides: Partial<JobRecord> = {}): JobRecord {
  return { ...toJobRecord(fakeJobView({ state: "done", phase: "done" })), ...overrides };
}

function stateOf(records: JobRecord[]): JobStoreState {
  return {
    byId: Object.fromEntries(records.map((record) => [record.id, record])),
    order: records.map((record) => record.id),
  };
}

const OPTIONS = { dockExpanded: false, documentVisible: true, windowFocused: true };

describe("shouldToast", () => {
  it("never toasts a queued or running record", () => {
    expect(shouldToast(rec({ phase: "queued" }), FOCUSED)).toBe(false);
    expect(shouldToast(rec({ phase: "running" }), FOCUSED)).toBe(false);
  });

  it("never toasts a dismissed record", () => {
    expect(shouldToast(rec({ dismissed: true }), FOCUSED)).toBe(false);
  });

  it("suppresses the toast while the same card is visible in the expanded dock", () => {
    expect(shouldToast(rec(), { ...FOCUSED, dockExpanded: true, inDock: true })).toBe(false);
    // The +N overflow card is not visible: it still toasts.
    expect(shouldToast(rec(), { ...FOCUSED, dockExpanded: true, inDock: false })).toBe(true);
    // A collapsed dock shows no card: it toasts.
    expect(shouldToast(rec(), FOCUSED)).toBe(true);
  });

  it("is focused-window only", () => {
    expect(shouldToast(rec(), { ...FOCUSED, windowFocused: false })).toBe(false);
    expect(shouldToast(rec(), { ...FOCUSED, documentVisible: false })).toBe(false);
  });

  it("suppresses the success toast for a done/unconfirmed close", () => {
    expect(shouldToast(rec({ phase: "done", phaseLabel: "unconfirmed" }), FOCUSED)).toBe(false);
  });

  it("shows a cancellation only when the dock is collapsed", () => {
    const cancelled = rec({ phase: "cancelled", phaseLabel: "cancelled" });
    expect(shouldToast(cancelled, { ...FOCUSED, dockExpanded: true })).toBe(false);
    expect(shouldToast(cancelled, FOCUSED)).toBe(true);
  });

  it("toasts every failure", () => {
    expect(shouldToast(rec({ phase: "error", error: "provider lost" }), FOCUSED)).toBe(true);
  });
});

describe("planJobToasts", () => {
  it("toasts one record once across repeated terminal snapshots (job-toast-once-per-id)", () => {
    const toasted = new Set<string>();
    expect(planJobToasts(stateOf([rec({ phase: "running" })]), OPTIONS, toasted)).toHaveLength(0);

    expect(planJobToasts(stateOf([rec({ phase: "done" })]), OPTIONS, toasted)).toHaveLength(1);
    expect(planJobToasts(stateOf([rec({ phase: "done" })]), OPTIONS, toasted)).toHaveLength(0);
    // A later terminal event for the same id (done -> error) is not a new toast.
    expect(planJobToasts(stateOf([rec({ phase: "error" })]), OPTIONS, toasted)).toHaveLength(0);
  });

  it("returns one toast per distinct terminal id, newest first", () => {
    const toasted = new Set<string>();
    const planned = planJobToasts(
      stateOf([
        rec({ id: "job_new", phase: "done" }),
        rec({ id: "job_old", phase: "error" }),
      ]),
      OPTIONS,
      toasted,
    );
    expect(planned.map((toast) => toast.id)).toEqual(["job_new", "job_old"]);
  });

  it("marks an unfocused arrival as handled: returning focus does not toast it later", () => {
    const toasted = new Set<string>();
    const unfocused = { ...OPTIONS, windowFocused: false };
    expect(planJobToasts(stateOf([rec()]), unfocused, toasted)).toHaveLength(0);
    expect(planJobToasts(stateOf([rec()]), OPTIONS, toasted)).toHaveLength(0);
  });

  it("does not toast a record whose card the expanded dock already shows", () => {
    const toasted = new Set<string>();
    const expanded = { ...OPTIONS, dockExpanded: true };
    expect(planJobToasts(stateOf([rec()]), expanded, toasted)).toHaveLength(0);
  });
});

describe("syncJobToasts", () => {
  const show = vi.mocked(notifications.show);
  const hide = vi.mocked(notifications.hide);

  it("job-toast-dismissed-hidden", () => {
    const store = createJobStore();
    store.mergeSnapshot([
      fakeJobView({ id: "job_a", state: "done", phase: "done" }),
      fakeJobView({ id: "job_b", state: "done", phase: "done" }),
    ]);
    const toasted = new Set<string>();
    syncJobToasts(store.getState(), OPTIONS, toasted);
    expect(show).toHaveBeenCalledTimes(2);

    store.dismiss("job_a");
    syncJobToasts(store.getState(), OPTIONS, toasted);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(hide).toHaveBeenCalledWith("job_a");
    expect(toasted.has("job_a")).toBe(false);
    expect(toasted.has("job_b")).toBe(true);
    // Idempotent: the same dismissed state hides nothing more.
    syncJobToasts(store.getState(), OPTIONS, toasted);
    expect(hide).toHaveBeenCalledTimes(1);

    // `clearCompleted` hides every remaining affected toast in one pass.
    store.clearCompleted();
    syncJobToasts(store.getState(), OPTIONS, toasted);
    expect(hide).toHaveBeenCalledTimes(2);
    expect(hide).toHaveBeenLastCalledWith("job_b");
    expect(toasted.size).toBe(0);
    expect(planJobToastHides(store.getState(), toasted)).toEqual([]);

    // The dedupe entry is gone: a later record with the same id toasts again.
    store.remove("job_b");
    store.mergeSnapshot([fakeJobView({ id: "job_b", state: "done", phase: "done" })]);
    syncJobToasts(store.getState(), OPTIONS, toasted);
    expect(show).toHaveBeenCalledTimes(3);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ id: "job_b" }));
  });

  it("job-toast-focused-window-only", () => {
    const toasted = new Set<string>();
    const state = stateOf([rec({ id: "job_pop", phase: "done" })]);

    // An unfocused document or window never toasts, and the arrival is still
    // marked handled: returning focus does not toast it later.
    expect(planJobToasts(state, { ...OPTIONS, documentVisible: false }, toasted)).toHaveLength(0);
    toasted.clear();
    expect(planJobToasts(state, { ...OPTIONS, windowFocused: false }, toasted)).toHaveLength(0);
    expect(planJobToasts(state, OPTIONS, toasted)).toHaveLength(0);

    // The dock card and the rail count are the only signal.
    expect(selectDock(state, { chatId: 1 }).total).toBe(1);
    expect(selectCounts(state, { chatId: 1 }).completed).toBe(1);
  });
});

describe("jobToast", () => {
  it("keeps failures open and closes a success after 5 s", () => {
    expect(jobToast(rec({ phase: "error", error: "provider lost" })).autoClose).toBe(false);
    expect(jobToast(rec({ phase: "error", error: "provider lost" })).message).toBe("provider lost");
    expect(jobToast(rec({ phase: "done" })).autoClose).toBe(5_000);
    expect(jobToast(rec({ phase: "done" })).id).toBe("job_0a1b2c3d");
    expect(jobToast(rec({ phase: "cancelled" })).color).toBe("gray");
  });
});
