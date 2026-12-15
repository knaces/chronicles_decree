// job-selectors: pure projections over the store state (ui-composer-jobs.md
// C-12, C-14, 5.13.4; section 11 Phase 1 rows `job-feed-max-50`,
// `job-store-supports-n-jobs`).

import { describe, expect, it } from "vitest";
import { fakeJobView } from "../test/job-fixtures";
import {
  DOCK_SIZE,
  MAX_FEED,
  isInDock,
  jobStatusLabel,
  selectByRequestId,
  selectCounts,
  selectCoverage,
  selectDock,
  selectFeed,
  selectLive,
  selectQueued,
  selectReplyRecords,
  selectTransport,
  selectWorstStatus,
} from "./job-selectors";
import { toJobRecord } from "./job-types";
import type { JobRecord } from "./job-types";
import type { JobStoreState } from "./job-reducer";

function rec(overrides: Partial<JobRecord> = {}): JobRecord {
  return { ...toJobRecord(fakeJobView()), ...overrides };
}

function stateOf(records: JobRecord[]): JobStoreState {
  return {
    byId: Object.fromEntries(records.map((record) => [record.id, record])),
    order: records.map((record) => record.id),
  };
}

describe("selectTransport", () => {
  it("returns the defaults when the optional transport field is absent", () => {
    expect(selectTransport(stateOf([]))).toEqual({
      online: true,
      error: null,
      loading: false,
    });
  });

  it("reads the ephemeral transport signal when present", () => {
    const state: JobStoreState = {
      ...stateOf([]),
      transport: { online: false, error: "link down", loading: true },
    };
    expect(selectTransport(state)).toEqual({
      online: false,
      error: "link down",
      loading: true,
    });
  });
});

describe("selectFeed", () => {
  it("scopes to one chat plus entity images and excludes dismissed", () => {
    const state = stateOf([
      rec({ id: "e1", kind: "entity_image", chatId: null }),
      rec({ id: "r2", chatId: 2, phase: "done" }),
      rec({ id: "r1", chatId: 1 }),
      rec({ id: "d1", chatId: 1, phase: "done", dismissed: true }),
    ]);
    expect(selectFeed(state, { chatId: 1 }).map((record) => record.id)).toEqual(["e1", "r1"]);
    expect(selectFeed(state).map((record) => record.id)).toEqual(["e1", "r2", "r1"]);
    expect(selectFeed(state, { chatId: 2 }).map((record) => record.id)).toEqual(["e1", "r2"]);
  });

  it("caps the feed at 50 (job-feed-max-50)", () => {
    const records = Array.from({ length: 60 }, (_, index) => rec({ id: `job_${index}` }));
    expect(MAX_FEED).toBe(50);
    expect(selectFeed(stateOf(records))).toHaveLength(50);
  });
});

describe("selectLive", () => {
  it("returns queued/running records only", () => {
    const state = stateOf([
      rec({ id: "q", phase: "queued" }),
      rec({ id: "r", phase: "running" }),
      rec({ id: "d", phase: "done" }),
      rec({ id: "e", phase: "error" }),
    ]);
    expect(selectLive(state).map((record) => record.id)).toEqual(["q", "r"]);
  });
});

describe("selectQueued", () => {
  it("keeps queued and paused/offline records only, newest first", () => {
    const state = stateOf([
      rec({ id: "q1", chatId: 1, phase: "queued" }),
      rec({ id: "run", chatId: 1, phase: "running" }),
      rec({ id: "paused", chatId: 1, phase: "running", retryAfter: 8 }),
      rec({ id: "offline", chatId: 1, phase: "queued", networkIssue: true }),
      rec({ id: "done", chatId: 1, phase: "done" }),
      rec({ id: "other", chatId: 2, phase: "queued" }),
    ]);
    expect(selectQueued(state, { chatId: 1 }).map((record) => record.id)).toEqual([
      "q1",
      "paused",
      "offline",
    ]);
  });
});

describe("selectDock", () => {
  it("puts live records first, then the newest terminal records, capped at 3", () => {
    const state = stateOf([
      rec({ id: "term_new", phase: "done", createdAt: 900 }),
      rec({ id: "live_q", phase: "queued", createdAt: 800 }),
      rec({ id: "term_old", phase: "done", createdAt: 700 }),
      rec({ id: "live_r", phase: "running", createdAt: 600 }),
      rec({ id: "term_3", phase: "error", createdAt: 500 }),
    ]);
    const dock = selectDock(state);
    expect(DOCK_SIZE).toBe(3);
    expect(dock.items.map((record) => record.id)).toEqual(["live_q", "live_r", "term_new"]);
    expect(dock.total).toBe(5);
  });
});

describe("jobStatusLabel and selectWorstStatus", () => {
  it("derives paused from throttle/offline and failed from error", () => {
    expect(jobStatusLabel(rec({ phase: "queued" }))).toBe("queued");
    expect(jobStatusLabel(rec({ phase: "running" }))).toBe("running");
    expect(jobStatusLabel(rec({ phase: "done" }))).toBe("done");
    expect(jobStatusLabel(rec({ phase: "cancelled" }))).toBe("cancelled");
    expect(jobStatusLabel(rec({ phase: "error" }))).toBe("failed");
    expect(jobStatusLabel(rec({ phase: "running", retryAfter: 30 }))).toBe("paused");
    expect(jobStatusLabel(rec({ phase: "queued", networkIssue: true }))).toBe("paused");
  });

  it("ranks failed > running > paused > queued > cancelled > done", () => {
    expect(selectWorstStatus(stateOf([]))).toBe("done");
    expect(selectWorstStatus(stateOf([rec({ phase: "cancelled" })]))).toBe("done");
    expect(selectWorstStatus(stateOf([rec({ phase: "cancelled" }), rec({ phase: "queued" })]))).toBe(
      "queued",
    );
    expect(selectWorstStatus(stateOf([rec({ phase: "queued" }), rec({ phase: "running" })]))).toBe(
      "running",
    );
    expect(selectWorstStatus(stateOf([rec({ phase: "running", retryAfter: 5 })]))).toBe("running");
    expect(selectWorstStatus(stateOf([rec({ phase: "running" }), rec({ phase: "error" })]))).toBe(
      "failed",
    );
    expect(selectWorstStatus(stateOf([rec({ phase: "done", dismissed: true })]))).toBe("done");
  });
});

describe("selectCounts", () => {
  it("counts active/completed/total without dismissed records", () => {
    const state = stateOf([
      rec({ id: "a", phase: "queued" }),
      rec({ id: "b", phase: "running" }),
      rec({ id: "c", phase: "done" }),
      rec({ id: "d", phase: "error" }),
      rec({ id: "e", phase: "done", dismissed: true }),
    ]);
    expect(selectCounts(state)).toEqual({ active: 2, completed: 2, total: 4 });
  });
});

describe("selectCoverage", () => {
  it("derives live/targetIds/rangeStart from the jobs and the boundary", () => {
    const state = stateOf([
      rec({ id: "a", chatId: 1, phase: "running", targetTurnId: 5 }),
      rec({ id: "b", chatId: 1, phase: "queued", targetTurnId: 3 }),
      rec({ id: "c", chatId: 1, phase: "running", kind: "image" }),
      rec({ id: "d", chatId: 2, phase: "running", targetTurnId: 9 }),
    ]);
    const coverage = selectCoverage(state, 1, {
      boundaryPosition: 2,
      positionOf: (turnId) => (turnId === 3 ? 7 : turnId === 5 ? 9 : null),
    });
    expect(coverage.live).toBe(true);
    expect(coverage.targetIds).toEqual([3, 5]);
    expect(coverage.rangeStart).toBe(2);
  });

  it("returns null rangeStart when no position resolves", () => {
    const state = stateOf([rec({ id: "a", chatId: 1, phase: "running", targetTurnId: 4 })]);
    const coverage = selectCoverage(state, 1, {
      boundaryPosition: null,
      positionOf: () => null,
    });
    expect(coverage.live).toBe(true);
    expect(coverage.targetIds).toEqual([4]);
    expect(coverage.rangeStart).toBeNull();
  });

  it("is not live without a queued/running text job", () => {
    const state = stateOf([
      rec({ id: "a", chatId: 1, phase: "done" }),
      rec({ id: "b", chatId: 1, phase: "running", kind: "party", targetTurnId: 2 }),
    ]);
    expect(selectCoverage(state, 1)).toEqual({ live: true, rangeStart: null, targetIds: [2] });
    expect(selectCoverage(stateOf([rec({ id: "a", chatId: 1, phase: "done" })]), 1)).toEqual({
      live: false,
      rangeStart: null,
      targetIds: [],
    });
  });
});

describe("small selectors", () => {
  it("isInDock reads the same 3 cards", () => {
    const state = stateOf([
      rec({ id: "a", phase: "queued" }),
      rec({ id: "b", phase: "queued" }),
      rec({ id: "c", phase: "queued" }),
      rec({ id: "d", phase: "queued" }),
    ]);
    expect(isInDock(state, "a")).toBe(true);
    expect(isInDock(state, "d")).toBe(false);
  });

  it("selectByRequestId finds the record by client id", () => {
    const state = stateOf([
      rec({ id: "job_a", requestId: "req-1" }),
      rec({ id: "job_b", requestId: "req-2" }),
    ]);
    expect(selectByRequestId(state, "req-2")?.id).toBe("job_b");
    expect(selectByRequestId(state, "req_x")).toBeUndefined();
  });

  it("selectReplyRecords keeps text kinds and dismissed records", () => {
    const state = stateOf([
      rec({ id: "img", chatId: 1, kind: "image" }),
      rec({ id: "entity", chatId: null, kind: "entity_image" }),
      rec({ id: "party", chatId: 1, kind: "party" }),
      rec({ id: "reply", chatId: 1, kind: "reply", dismissed: true }),
      rec({ id: "other", chatId: 2, kind: "reply" }),
    ]);
    expect(selectReplyRecords(state, 1).map((record) => record.id)).toEqual(["party", "reply"]);
  });
});
