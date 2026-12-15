// job-reducer: total SSE/snapshot reduction (ui-composer-jobs.md 4.1, C-12,
// section 11 Phase 1 rows `job-id-reconcile-no-duplicate`, `job-store-
// supports-n-jobs`).

import { describe, expect, it } from "vitest";
import { fakeJobView } from "../test/job-fixtures";
import { reduceJobFrame, reduceJobSnapshot } from "./job-reducer";
import type { JobStoreState } from "./job-reducer";
import { toJobRecord } from "./job-types";
import type { JobRecord } from "./job-types";

const EMPTY: JobStoreState = { byId: {}, order: [] };

function stateOf(records: JobRecord[]): JobStoreState {
  return {
    byId: Object.fromEntries(records.map((record) => [record.id, record])),
    order: records.map((record) => record.id),
  };
}

function accepted(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    ...toJobRecord(fakeJobView()),
    ...overrides,
  };
}

function attempt(overrides: Partial<JobRecord> = {}): JobRecord {
  return accepted({
    id: "attempt:req-1",
    requestId: "req-1",
    phase: "queued",
    phaseLabel: "queued",
    createdAt: 100,
    text: "draft text",
    ...overrides,
  });
}

describe("reduceJobFrame totality", () => {
  it("returns the same reference for unknown, malformed, and unknown-job frames", () => {
    const state = stateOf([attempt()]);
    expect(reduceJobFrame(state, "mystery_event", { job_id: "attempt:req-1" })).toBe(state);
    expect(reduceJobFrame(state, "delta", null)).toBe(state);
    expect(reduceJobFrame(state, "delta", "junk")).toBe(state);
    expect(reduceJobFrame(state, "delta", {})).toBe(state);
    expect(reduceJobFrame(state, "snapshot", { snapshot: {} })).toBe(state);
    expect(reduceJobFrame(state, "snapshot", { snapshot: { job: { id: 1 } } })).toBe(state);
    expect(reduceJobFrame(state, "queued", { job_id: "x" })).toBe(state);
    expect(reduceJobFrame(state, "job_done", { job_id: "x" })).toBe(state);
    expect(reduceJobFrame(state, "delta", { job_id: "job_missing", text: "hi" })).toBe(state);
    expect(reduceJobFrame(state, "image_start", { job_id: "job_missing" })).toBe(state);
  });
});

describe("upsert frames", () => {
  it("creates a record from the queued frame", () => {
    const view = fakeJobView({ id: "job_a", state: "queued", phase: "queued", chat_id: 3 });
    const next = reduceJobFrame(EMPTY, "queued", { job_id: "job_a", job: view });
    expect(next.order).toEqual(["job_a"]);
    expect(next.byId.job_a?.phase).toBe("queued");
    expect(next.byId.job_a?.chatId).toBe(3);
    expect(next.byId.job_a?.title).toBe("Universe reply");
  });

  it("replaces the chat's attempt in place and keeps one record (job-id-reconcile-no-duplicate)", () => {
    const older = accepted({ id: "job_old", chatId: 1, createdAt: 50 });
    const state = stateOf([attempt(), older]);
    const view = fakeJobView({
      id: "job_a",
      chat_id: 1,
      kind: "reply",
      state: "queued",
      phase: "queued",
      created_at: 1_700_000_500,
    });
    const next = reduceJobFrame(state, "queued", { job_id: "job_a", job: view });
    expect(next.order).toEqual(["job_a", "job_old"]);
    expect(Object.keys(next.byId)).toHaveLength(2);
    expect(next.byId["attempt:req-1"]).toBeUndefined();
    const record = next.byId.job_a;
    expect(record?.requestId).toBe("req-1");
    expect(record?.createdAt).toBe(100);
    expect(record?.text).toBe("draft text");
  });

  it("merges a repeated id instead of adding a second record", () => {
    const view = fakeJobView({ id: "job_a", state: "queued", phase: "queued" });
    const once = reduceJobFrame(EMPTY, "queued", { job_id: "job_a", job: view });
    const twice = reduceJobFrame(once, "job_done", {
      job_id: "job_a",
      job: fakeJobView({ id: "job_a", state: "done", phase: "done" }),
    });
    expect(twice.order).toEqual(["job_a"]);
    expect(twice.byId.job_a?.phase).toBe("done");
  });

  it("merges a duplicate id without consuming a newer attempt record", () => {
    const newer = attempt({
      id: "attempt:req-2",
      requestId: "req-2",
      text: "newer draft",
      createdAt: 200,
    });
    const older = accepted({ id: "job_old", chatId: 1, createdAt: 50 });
    const state = stateOf([newer, older]);
    const next = reduceJobFrame(state, "queued", {
      job_id: "job_old",
      job: fakeJobView({
        id: "job_old",
        chat_id: 1,
        kind: "reply",
        state: "queued",
        phase: "queued",
      }),
    });
    expect(next.order).toEqual(["attempt:req-2", "job_old"]);
    expect(next.byId.job_old?.phase).toBe("queued");
    const kept = next.byId["attempt:req-2"];
    expect(kept).toBeDefined();
    expect(kept?.requestId).toBe("req-2");
    expect(kept?.text).toBe("newer draft");
    expect(kept?.createdAt).toBe(200);
  });

  it("keeps concurrent records of different kinds (job-store-supports-n-jobs)", () => {
    let state: JobStoreState = EMPTY;
    for (const kind of ["reply", "party", "image", "entity_image", "continue"] as const) {
      const id = `job_${kind}`;
      state = reduceJobFrame(state, "queued", {
        job_id: id,
        job: fakeJobView({ id, kind, chat_id: kind === "entity_image" ? 0 : 1 }),
      });
    }
    expect(state.order).toHaveLength(5);
  });
});

describe("stream events", () => {
  it("moves a queued job to running on start", () => {
    const state = stateOf([accepted({ id: "job_a", phase: "queued", phaseLabel: "queued" })]);
    const next = reduceJobFrame(state, "start", { job_id: "job_a" });
    expect(next.byId.job_a?.phase).toBe("running");
    expect(next.byId.job_a?.phaseLabel).toBe("starting");
  });

  it("keeps only the last line of streamed text", () => {
    const state = stateOf([accepted({ id: "job_a" })]);
    const first = reduceJobFrame(state, "delta", { job_id: "job_a", text: "Hello\nWor" });
    expect(first.byId.job_a?.liveText).toBe("Wor");
    const second = reduceJobFrame(first, "delta", { job_id: "job_a", text: "ld" });
    expect(second.byId.job_a?.liveText).toBe("World");
  });

  it("caps live text at 400 chars", () => {
    const state = stateOf([accepted({ id: "job_a" })]);
    const next = reduceJobFrame(state, "delta", { job_id: "job_a", text: "y".repeat(500) });
    expect(next.byId.job_a?.liveText).toHaveLength(400);
  });

  it("trims the tail on a defensive retract carrying chars", () => {
    const state = stateOf([accepted({ id: "job_a", liveText: "Hello" })]);
    const next = reduceJobFrame(state, "retract", { job_id: "job_a", chars: 2 });
    expect(next.byId.job_a?.liveText).toBe("Hel");
    expect(reduceJobFrame(next, "retract", { job_id: "job_a", chars: 0 })).toBe(next);
  });

  it("ignores a real-wire retract that carries no chars", () => {
    const state = stateOf([accepted({ id: "job_a", liveText: "Hello" })]);
    expect(reduceJobFrame(state, "retract", { job_id: "job_a" })).toBe(state);
    expect(reduceJobFrame(state, "party_retract", { job_id: "job_a" })).toBe(state);
  });

  it("updates the subtitle on done without ending the job", () => {
    const state = stateOf([accepted({ id: "job_a" })]);
    const next = reduceJobFrame(state, "done", {
      job_id: "job_a",
      text: "Line one\nfinal line",
    });
    expect(next.byId.job_a?.phase).toBe("running");
    expect(next.byId.job_a?.liveText).toBe("final line");
  });

  it("ends the job and clears live text on job_done", () => {
    const state = stateOf([accepted({ id: "job_a", liveText: "stream", queuePosition: 2 })]);
    const next = reduceJobFrame(state, "job_done", {
      job_id: "job_a",
      job: fakeJobView({ id: "job_a", state: "done", phase: "done" }),
    });
    expect(next.byId.job_a?.phase).toBe("done");
    expect(next.byId.job_a?.liveText).toBeUndefined();
    expect(next.byId.job_a?.queuePosition).toBeUndefined();
  });

  it("records throttled fields without changing the phase", () => {
    const state = stateOf([accepted({ id: "job_a" })]);
    const next = reduceJobFrame(state, "throttled", {
      job_id: "job_a",
      attempt: 2,
      max_attempts: 4,
      retry_after: 30,
      network_issue: true,
    });
    const record = next.byId.job_a;
    expect(record?.phase).toBe("running");
    expect(record?.attempt).toBe(2);
    expect(record?.maxAttempts).toBe(4);
    expect(record?.retryAfter).toBe(30);
    expect(record?.networkIssue).toBe(true);
  });

  it("sets the error phase and message", () => {
    const state = stateOf([accepted({ id: "job_a" })]);
    const next = reduceJobFrame(state, "error", { job_id: "job_a", error: "provider down" });
    expect(next.byId.job_a?.phase).toBe("error");
    expect(next.byId.job_a?.phaseLabel).toBe("error");
    expect(next.byId.job_a?.error).toBe("provider down");
  });

  it("keeps the job running on party_error and only stores the message", () => {
    const state = stateOf([accepted({ id: "job_party", kind: "party" })]);
    const next = reduceJobFrame(state, "party_error", { job_id: "job_party", error: "member failed" });
    expect(next.byId.job_party?.phase).toBe("running");
    expect(next.byId.job_party?.error).toBe("member failed");
  });

  it("sets the cancelled phase", () => {
    const state = stateOf([accepted({ id: "job_a" })]);
    const next = reduceJobFrame(state, "cancelled", { job_id: "job_a" });
    expect(next.byId.job_a?.phase).toBe("cancelled");
    expect(next.byId.job_a?.phaseLabel).toBe("cancelled");
  });

  it("clears stale error on cancelled and ignores late error/image_error frames", () => {
    const state = stateOf([
      accepted({ id: "job_img", kind: "image", error: "context canceled" }),
    ]);
    const cancelled = reduceJobFrame(state, "cancelled", { job_id: "job_img" });
    expect(cancelled.byId.job_img?.phase).toBe("cancelled");
    expect(cancelled.byId.job_img?.error).toBeUndefined();

    const lateError = reduceJobFrame(cancelled, "error", {
      job_id: "job_img",
      error: "context canceled",
    });
    expect(lateError).toBe(cancelled);
    expect(lateError.byId.job_img?.phase).toBe("cancelled");
    expect(lateError.byId.job_img?.error).toBeUndefined();

    const lateImageError = reduceJobFrame(cancelled, "image_error", {
      job_id: "job_img",
      image: { error: "context canceled" },
    });
    expect(lateImageError).toBe(cancelled);
    expect(lateImageError.byId.job_img?.phase).toBe("cancelled");
    expect(lateImageError.byId.job_img?.error).toBeUndefined();
  });

  it("does not regress a done record on late error or image_error", () => {
    const state = stateOf([accepted({ id: "job_a", phase: "done", phaseLabel: "done" })]);
    expect(
      reduceJobFrame(state, "error", { job_id: "job_a", error: "late failure" }),
    ).toBe(state);
    expect(
      reduceJobFrame(state, "image_error", {
        job_id: "job_a",
        image: { error: "late failure" },
      }),
    ).toBe(state);
  });
});

describe("image events", () => {
  function imageState(): JobStoreState {
    return stateOf([accepted({ id: "job_img", kind: "image" })]);
  }

  it("attaches the thumbnail and moves to running on image_start", () => {
    const next = reduceJobFrame(imageState(), "image_start", {
      job_id: "job_img",
      image: { url: "/media/1.png" },
    });
    expect(next.byId.job_img?.thumbnailUrl).toBe("/media/1.png");
    expect(next.byId.job_img?.phase).toBe("running");
  });

  it("finishes on image_done and fails on image_error", () => {
    const done = reduceJobFrame(imageState(), "image_done", {
      job_id: "job_img",
      image: { url: "/media/1.png" },
    });
    expect(done.byId.job_img?.phase).toBe("done");
    expect(done.byId.job_img?.thumbnailUrl).toBe("/media/1.png");

    const failed = reduceJobFrame(imageState(), "image_error", {
      job_id: "job_img",
      image: { url: "/media/2.png", error: "render failed" },
    });
    expect(failed.byId.job_img?.phase).toBe("error");
    expect(failed.byId.job_img?.phaseLabel).toBe("error");
    expect(failed.byId.job_img?.thumbnailUrl).toBe("/media/2.png");
    expect(failed.byId.job_img?.error).toBe("render failed");
  });
});

describe("snapshot frames", () => {
  it("rebuilds live text from buffers in ascending slot order", () => {
    const state = stateOf([accepted({ id: "job_a", liveText: "stale" })]);
    const next = reduceJobFrame(state, "snapshot", {
      job_id: "job_a",
      snapshot: {
        job: fakeJobView({ id: "job_a" }),
        buffers: { "10": "ten", "2": "two\nlast" },
      },
    });
    expect(next.byId.job_a?.liveText).toBe("lastten");
  });

  it("clears live text when the snapshot has no buffers", () => {
    const state = stateOf([accepted({ id: "job_a", liveText: "stale" })]);
    const next = reduceJobFrame(state, "snapshot", {
      job_id: "job_a",
      snapshot: { job: fakeJobView({ id: "job_a" }) },
    });
    expect(next.byId.job_a?.liveText).toBeUndefined();
  });
});

describe("reduceJobSnapshot", () => {
  it("upserts views newest first without reordering existing records", () => {
    const kept = accepted({ id: "job_keep", liveText: "live text", requestId: "req-keep" });
    const state = stateOf([kept]);
    const next = reduceJobSnapshot(state, [
      fakeJobView({ id: "job_new", created_at: 1_700_000_900 }),
      fakeJobView({ id: "job_keep", created_at: 1_700_000_000 }),
    ]);
    expect(next.order).toEqual(["job_new", "job_keep"]);
    expect(next.byId.job_keep?.liveText).toBe("live text");
    expect(next.byId.job_keep?.requestId).toBe("req-keep");
  });
});
