// reply-job: the single chat-scoped reply projection (ui-composer-jobs.md
// C-11, section 11 Phase 1 rows `reply-job-single-source`,
// `reply-job-done-is-idle`, `reply-job-error-cleared-next-attempt`,
// `reply-job-error-survives-dismiss`, `send-provisional-boundary-from-attempt`).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createJobStore, jobStore } from "../../jobs/job-store";
import type { JobStoreState } from "../../jobs/job-store";
import { toJobRecord } from "../../jobs/job-types";
import type { JobRecord } from "../../jobs/job-types";
import { fakeJobView } from "../../test/job-fixtures";
import {
  readPendingBoundary,
  readReplyJob,
  selectPendingBoundary,
  selectReplyJob,
} from "./reply-job";

function rec(overrides: Partial<JobRecord> = {}): JobRecord {
  return { ...toJobRecord(fakeJobView()), ...overrides };
}

function stateOf(records: JobRecord[]): JobStoreState {
  return {
    byId: Object.fromEntries(records.map((record) => [record.id, record])),
    order: records.map((record) => record.id),
  };
}

function view(id: string, state: "queued" | "running" | "done" = "queued") {
  return fakeJobView({ id, chat_id: 1, state, phase: state });
}

describe("reply-job-single-source", () => {
  it("imports only react and the jobs modules", () => {
    const source = readFileSync(new URL("./reply-job.ts", import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) {
      const allowed = specifier === "react" || /(^|\/)jobs\//.test(specifier);
      expect(allowed, specifier).toBe(true);
    }
    expect(specifiers.filter((specifier) => specifier === "react")).toHaveLength(1);
  });

  it("returns only the three derived fields", () => {
    const state = stateOf([rec({ id: "a", requestId: "req-a", phase: "running" })]);
    const value = selectReplyJob(state, 1);
    expect(Object.keys(value).sort()).toEqual(["phase", "requestId"]);
    expect(["idle", "queued", "running", "error", "cancelled"]).toContain(value.phase);
  });
});

describe("selectReplyJob phases", () => {
  it("maps idle with no record", () => {
    expect(selectReplyJob(stateOf([]), 1)).toEqual({ phase: "idle" });
    expect(selectReplyJob(stateOf([]), 0)).toEqual({ phase: "idle" });
  });

  it("maps all five phases against store intents", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "hi" });
    expect(selectReplyJob(jobs.getState(), 1)).toEqual({ phase: "queued", requestId: "req-1" });

    jobs.acceptAttempt("req-1", view("job_a", "running"));
    expect(selectReplyJob(jobs.getState(), 1)).toEqual({ phase: "running", requestId: "req-1" });

    jobs.applyFrame("error", { job_id: "job_a", error: "provider down" });
    expect(selectReplyJob(jobs.getState(), 1)).toEqual({
      phase: "error",
      error: "provider down",
      requestId: "req-1",
    });

    const cancelled = createJobStore();
    cancelled.openAttempt({ requestId: "req-c", chatId: 1, kind: "reply", text: "hi" });
    cancelled.acceptAttempt("req-c", view("job_c", "queued"));
    cancelled.applyFrame("cancelled", { job_id: "job_c" });
    expect(selectReplyJob(cancelled.getState(), 1)).toEqual({
      phase: "cancelled",
      requestId: "req-c",
    });
  });

  it("never exposes done as a phase (reply-job-done-is-idle)", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([fakeJobView({ id: "job_done", chat_id: 1, state: "done", phase: "done" })]);
    expect(selectReplyJob(jobs.getState(), 1)).toEqual({ phase: "idle" });
  });

  it("puts the newest terminal behind any live record", () => {
    const state = stateOf([
      rec({ id: "err", phase: "error", error: "old", createdAt: 10 }),
      rec({ id: "live", phase: "queued", requestId: "req-live", createdAt: 5 }),
    ]);
    expect(selectReplyJob(state, 1)).toEqual({ phase: "queued", requestId: "req-live" });
  });
});

describe("earliest requestId", () => {
  it("picks the earliest running record by createdAt then id", () => {
    const state = stateOf([
      rec({ id: "b", requestId: "req-b", phase: "running", createdAt: 30 }),
      rec({ id: "a", requestId: "req-a", phase: "running", createdAt: 20 }),
    ]);
    expect(selectReplyJob(state, 1)).toEqual({ phase: "running", requestId: "req-a" });

    const tie = stateOf([
      rec({ id: "z", requestId: "req-z", phase: "running", createdAt: 40 }),
      rec({ id: "y", requestId: "req-y", phase: "running", createdAt: 40 }),
    ]);
    expect(selectReplyJob(tie, 1)).toEqual({ phase: "running", requestId: "req-y" });
  });

  it("picks the earliest queued record", () => {
    const state = stateOf([
      rec({ id: "q2", requestId: "req-2", phase: "queued", createdAt: 9 }),
      rec({ id: "q1", requestId: "req-1", phase: "queued", createdAt: 8 }),
    ]);
    expect(selectReplyJob(state, 1)).toEqual({ phase: "queued", requestId: "req-1" });
  });

  it("uses the newest terminal record when nothing is live", () => {
    const state = stateOf([
      rec({ id: "old", phase: "error", error: "old", createdAt: 10 }),
      rec({ id: "new", phase: "cancelled", createdAt: 20 }),
    ]);
    expect(selectReplyJob(state, 1)).toEqual({ phase: "cancelled" });

    const doneWins = stateOf([
      rec({ id: "err", phase: "error", error: "old", createdAt: 10 }),
      rec({ id: "done", phase: "done", createdAt: 20 }),
    ]);
    expect(selectReplyJob(doneWins, 1)).toEqual({ phase: "idle" });
  });
});

describe("image jobs are ignored", () => {
  it("keeps a running image out of the reply phase", () => {
    const state = stateOf([
      rec({ id: "img", kind: "image", phase: "running", requestId: "req-img" }),
      rec({ id: "ent", kind: "entity_image", phase: "running", chatId: null }),
    ]);
    expect(selectReplyJob(state, 1)).toEqual({ phase: "idle" });
    expect(selectPendingBoundary(state, 1)).toBeNull();
  });
});

describe("error/cancelled lifecycle", () => {
  it("clears the notice on the next attempt (reply-job-error-cleared-next-attempt)", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "one" });
    jobs.failAttempt("req-1", "network lost", false);
    expect(selectReplyJob(jobs.getState(), 1)).toMatchObject({ phase: "error" });

    jobs.openAttempt({ requestId: "req-2", chatId: 1, kind: "reply", text: "two" });
    expect(selectReplyJob(jobs.getState(), 1)).toEqual({ phase: "queued", requestId: "req-2" });
  });

  it("keeps the notice after the card is dismissed (reply-job-error-survives-dismiss)", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "one" });
    jobs.acceptAttempt("req-1", view("job_a", "queued"));
    jobs.applyFrame("error", { job_id: "job_a", error: "provider down" });
    jobs.dismiss("job_a");
    expect(jobs.getState().byId.job_a?.dismissed).toBe(true);
    expect(selectReplyJob(jobs.getState(), 1)).toEqual({
      phase: "error",
      error: "provider down",
      requestId: "req-1",
    });
  });
});

describe("send-provisional-boundary-from-attempt", () => {
  it("is present while queued and gone after seal", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "hello" });
    expect(selectPendingBoundary(jobs.getState(), 1)).toEqual({
      requestId: "req-1",
      text: "hello",
    });

    jobs.acceptAttempt("req-1", view("job_a", "queued"));
    expect(selectPendingBoundary(jobs.getState(), 1)).toEqual({
      requestId: "req-1",
      text: "hello",
    });

    jobs.sealAttempt("req-1");
    expect(selectPendingBoundary(jobs.getState(), 1)).toBeNull();
  });

  it("is null for image and command attempts", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-img", chatId: 1, kind: "image" });
    expect(selectPendingBoundary(jobs.getState(), 1)).toBeNull();
    jobs.openAttempt({ requestId: "req-cmd", chatId: 1, kind: "reply" });
    expect(selectPendingBoundary(jobs.getState(), 1)).toBeNull();
  });

  it("is null once the record is terminal", () => {
    const state = stateOf([
      rec({ id: "err", phase: "error", requestId: "req-1", text: "hello" }),
    ]);
    expect(selectPendingBoundary(state, 1)).toBeNull();
  });
});

describe("stable snapshots", () => {
  it("reuses the snapshot until the store identity changes", () => {
    const idle = readReplyJob(99);
    expect(readReplyJob(99)).toBe(idle);

    jobStore.openAttempt({ requestId: "memo-1", chatId: 99, kind: "reply", text: "hi" });
    const queued = readReplyJob(99);
    expect(queued).not.toBe(idle);
    expect(queued).toEqual({ phase: "queued", requestId: "memo-1" });
    expect(readReplyJob(99)).toBe(queued);

    const boundary = readPendingBoundary(99);
    expect(boundary).toEqual({ requestId: "memo-1", text: "hi" });
    expect(readPendingBoundary(99)).toBe(boundary);

    jobStore.remove("attempt:memo-1");
    const idleAgain = readReplyJob(99);
    expect(idleAgain).toEqual({ phase: "idle" });
    // A different store state gets a different memo, not the queued value.
    expect(idleAgain).not.toBe(queued);
    expect(idleAgain).not.toBe(idle);
    expect(readReplyJob(99)).toBe(idleAgain);

    // The cached `null` boundary must come back from the memo, not a re-select.
    expect(readPendingBoundary(99)).toBeNull();
    expect(readPendingBoundary(99)).toBeNull();

    jobStore.openAttempt({ requestId: "memo-2", chatId: 99, kind: "reply", text: "again" });
    const second = readReplyJob(99);
    expect(second).toEqual({ phase: "queued", requestId: "memo-2" });
    expect(second).not.toBe(queued);
    expect(readReplyJob(99)).toBe(second);
    expect(readPendingBoundary(99)).not.toBe(boundary);
  });
});
