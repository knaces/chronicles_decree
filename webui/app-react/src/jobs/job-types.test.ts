// job-types: JobView -> JobRecord projection, attempt merge, and the wire
// guards (ui-composer-jobs.md 4.1, C-12, section 11 Phase 1 rows).

import { describe, expect, it } from "vitest";
import { fakeJobView } from "../test/job-fixtures";
import {
  TEXT_JOB_KINDS,
  isJobKind,
  isJobView,
  isTerminalPhase,
  isTextKind,
  jobSubtitle,
  jobTitle,
  mergeAttempt,
  overlayRecord,
  toJobRecord,
} from "./job-types";
import type {
  JobEventData,
  JobRecord,
  JobStreamEvent,
  JobStreamEventName,
} from "./job-types";

function record(overrides: Partial<JobRecord> = {}): JobRecord {
  return { ...toJobRecord(fakeJobView()), ...overrides };
}

describe("toJobRecord", () => {
  it("maps state to phase, phase to phaseLabel, and the display fields", () => {
    const view = fakeJobView({
      state: "queued",
      phase: "queued",
      chat_id: 12,
      member: 3,
      turn_id: 42,
      image_id: 9,
      queue_position: 2,
      attempt: 2,
      max_attempts: 4,
      retry_after: 9,
      network_issue: true,
      started_at: 1_700_000_010,
      finished_at: 0,
      prompt_text: "A first line\n a second line",
    });
    const result = toJobRecord(view);
    expect(result.phase).toBe("queued");
    expect(result.phaseLabel).toBe("queued");
    expect(result.kind).toBe("reply");
    expect(result.chatId).toBe(12);
    expect(result.member).toBe(3);
    expect(result.imageId).toBe(9);
    expect(result.targetTurnId).toBe(42);
    expect(result.queuePosition).toBe(2);
    expect(result.attempt).toBe(2);
    expect(result.maxAttempts).toBe(4);
    expect(result.retryAfter).toBe(9);
    expect(result.networkIssue).toBe(true);
    expect(result.startedAt).toBe(1_700_000_010);
    expect(result.finishedAt).toBeUndefined();
    expect(result.createdAt).toBe(1_700_000_000);
    expect(result.title).toBe("Universe reply");
    expect(result.subtitle).toBe("A first line");
    expect(result.dismissed).toBe(false);
    expect(result.liveText).toBeUndefined();
    expect(result.thumbnailUrl).toBeUndefined();
    expect(result.requestId).toBeUndefined();
    expect(result.text).toBeUndefined();
    expect(result.sealed).toBeUndefined();
  });

  it("omits zero/absent wire values", () => {
    const result = toJobRecord(
      fakeJobView({
        chat_id: 0,
        member: 0,
        image_id: 0,
        turn_id: 0,
        queue_position: 0,
        attempt: 0,
        max_attempts: 0,
        retry_after: 0,
        started_at: 0,
        finished_at: 0,
        state: "queued",
        phase: "",
        error: "",
      }),
    );
    expect(result.chatId).toBeNull();
    expect(result.member).toBeUndefined();
    expect(result.imageId).toBeUndefined();
    expect(result.targetTurnId).toBeUndefined();
    expect(result.queuePosition).toBeUndefined();
    expect(result.attempt).toBeUndefined();
    expect(result.maxAttempts).toBeUndefined();
    expect(result.retryAfter).toBeUndefined();
    expect(result.startedAt).toBeUndefined();
    expect(result.finishedAt).toBeUndefined();
    expect(result.error).toBeUndefined();
    expect(result.phaseLabel).toBe("queued");
  });

  it("keeps queue_position only while queued", () => {
    const running = toJobRecord(fakeJobView({ state: "running", queue_position: 4 }));
    expect(running.queuePosition).toBeUndefined();
  });

  it("caps the subtitle at 80 chars and collapses whitespace", () => {
    const long = "x".repeat(100);
    expect(jobSubtitle(long)).toBe(`${"x".repeat(80)}...`);
    expect(jobSubtitle("one   two\tthree\nfour")).toBe("one two three");
    expect(jobSubtitle(undefined)).toBe("");
    expect(jobSubtitle(42)).toBe("");
  });

  it("maps every kind to its card title", () => {
    expect(jobTitle("reply")).toBe("Universe reply");
    expect(jobTitle("regenerate")).toBe("Regenerate reply");
    expect(jobTitle("continue")).toBe("Continue");
    expect(jobTitle("party")).toBe("Party reply");
    expect(jobTitle("image")).toBe("Image generation");
    expect(jobTitle("entity_image")).toBe("Image generation");
  });
});

describe("guards", () => {
  it("knows the text kinds", () => {
    expect([...TEXT_JOB_KINDS]).toEqual(["reply", "regenerate", "continue", "party"]);
    expect(isTextKind("reply")).toBe(true);
    expect(isTextKind("party")).toBe(true);
    expect(isTextKind("image")).toBe(false);
    expect(isTextKind("entity_image")).toBe(false);
  });

  it("validates kinds and terminal phases", () => {
    expect(isJobKind("entity_image")).toBe(true);
    expect(isJobKind("draft")).toBe(false);
    expect(isTerminalPhase("done")).toBe(true);
    expect(isTerminalPhase("error")).toBe(true);
    expect(isTerminalPhase("cancelled")).toBe(true);
    expect(isTerminalPhase("queued")).toBe(false);
    expect(isTerminalPhase("running")).toBe(false);
  });

  it("accepts a realistic view and rejects junk", () => {
    expect(isJobView(fakeJobView())).toBe(true);
    expect(isJobView(null)).toBe(false);
    expect(isJobView({})).toBe(false);
    expect(isJobView({ id: "", chat_id: 1 })).toBe(false);
    expect(isJobView("job")).toBe(false);
  });
});

describe("overlayRecord", () => {
  it("lets defined fields win but keeps the earlier createdAt and ORs dismissed", () => {
    const existing = record({
      createdAt: 100,
      dismissed: true,
      phase: "queued",
      liveText: "partial",
    });
    const next = record({ id: "job_0a1b2c3d", createdAt: 150, dismissed: false });
    const merged = overlayRecord(existing, next);
    expect(merged.createdAt).toBe(100);
    expect(merged.dismissed).toBe(true);
    expect(merged.liveText).toBe("partial");

    const earlier = overlayRecord(existing, record({ createdAt: 5 }));
    expect(earlier.createdAt).toBe(5);
  });

  it("drops the live display fields on a terminal phase", () => {
    const existing = record({ queuePosition: 2, liveText: "stream" });
    const merged = overlayRecord(existing, record({ phase: "done", phaseLabel: "done" }));
    expect(merged.phase).toBe("done");
    expect(merged.liveText).toBeUndefined();
    expect(merged.queuePosition).toBeUndefined();
  });

  it("drops the queue position on a queued -> running merge but keeps live text", () => {
    const existing = record({ queuePosition: 3, liveText: "partial", phase: "queued" });
    const merged = overlayRecord(existing, record({ phase: "running", phaseLabel: "streaming" }));
    expect(merged.phase).toBe("running");
    expect(merged.queuePosition).toBeUndefined();
    expect(merged.liveText).toBe("partial");
  });
});

describe("mergeAttempt", () => {
  it("takes the server id, keeps requestId/createdAt, and drops the draft text", () => {
    const provisional = record({
      id: "attempt:req-1",
      requestId: "req-1",
      createdAt: 100,
      text: "hello",
      sealed: true,
      phase: "queued",
    });
    const incoming = record({ id: "job_0a1b2c3d", createdAt: 200, phase: "running" });
    const merged = mergeAttempt(provisional, incoming);
    expect(merged.id).toBe("job_0a1b2c3d");
    expect(merged.requestId).toBe("req-1");
    expect(merged.createdAt).toBe(100);
    expect(merged.sealed).toBe(true);
    expect(merged.phase).toBe("running");

    const terminal = mergeAttempt(provisional, record({ phase: "done", phaseLabel: "done" }));
    expect(terminal.text).toBeUndefined();
  });
});

describe("job stream wire", () => {
  const JOB_STREAM_EVENTS = [
    "queued",
    "start",
    "delta",
    "reasoning",
    "done",
    "party_start",
    "party_delta",
    "party_reasoning",
    "party_done",
    "party_error",
    "retract",
    "party_retract",
    "error",
    "cancelled",
    "job_done",
    "throttled",
    "snapshot",
    "image_start",
    "image_done",
    "image_error",
  ] as const satisfies readonly JobStreamEventName[];

  it("re-exports the exact 20 job stream event names", () => {
    // Widening the union without extending the route's names must fail here.
    type ExactNames = JobStreamEventName extends (typeof JOB_STREAM_EVENTS)[number]
      ? true
      : false;
    const exact: ExactNames = true;
    expect(exact).toBe(true);
    expect([...JOB_STREAM_EVENTS].sort()).toEqual([
      "cancelled",
      "delta",
      "done",
      "error",
      "image_done",
      "image_error",
      "image_start",
      "job_done",
      "party_delta",
      "party_done",
      "party_error",
      "party_reasoning",
      "party_retract",
      "party_start",
      "queued",
      "reasoning",
      "retract",
      "snapshot",
      "start",
      "throttled",
    ]);
  });

  it("types every job stream event with a data payload", () => {
    type CarriesData = JobStreamEvent extends {
      event: JobStreamEventName;
      data: JobEventData;
    }
      ? true
      : false;
    const carriesData: CarriesData = true;
    expect(carriesData).toBe(true);
  });
});
