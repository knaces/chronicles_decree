import { beforeEach, describe, expect, it } from "vitest";
import {
  CAPTURE_JOBS,
  beginCapture,
  bindCaptureJob,
  captureChars,
  captureJobs,
  clearCaptures,
  finishCapture,
  recordCapture,
} from "./capture";

beforeEach(() => {
  clearCaptures();
});

describe("generation capture", () => {
  it("keeps the request body and coalesces deltas into streams", () => {
    const key = beginCapture({
      chatId: 7,
      kind: "reply",
      path: "/chats/7/reply",
      request: { text: "hi", request_id: "r1" },
    });
    bindCaptureJob(key, "job_1");
    recordCapture(key, "queued", { job: { id: "job_1" } }, 0);
    recordCapture(key, "delta", { text: "Hel" }, 0);
    recordCapture(key, "delta", { text: "lo" }, 0);
    recordCapture(key, "reasoning", { text: "think" }, 0);
    recordCapture(key, "party_start", {}, 2);
    recordCapture(key, "party_delta", { text: "Mira" }, 2);
    recordCapture(key, "done", { text: "Hello" }, 0);

    const job = captureJobs()[0];
    expect(job.jobId).toBe("job_1");
    expect(job.request).toEqual({ text: "hi", request_id: "r1" });
    expect(job.state).toBe("running");
    expect(job.streams[0].text).toBe("Hello");
    expect(job.streams[0].chars).toBe(5);
    expect(job.streams[0].reasoningChars).toBe(5);
    expect(job.streams[0].state).toBe("done");
    expect(job.streams[2].text).toBe("Mira");
    expect(captureChars(job)).toBe(9);
    // Deltas and reasoning update counters instead of flooding the timeline.
    expect(job.events.map((event) => event.event)).toEqual(["queued", "party_start", "done"]);

    finishCapture(key, "done");
    expect(captureJobs()[0].state).toBe("done");
  });

  it("never downgrades an error to done", () => {
    const key = beginCapture({ chatId: 1, kind: "reply", path: "/chats/1/reply" });
    recordCapture(key, "error", { error: "boom" }, 0);
    finishCapture(key, "done");
    const job = captureJobs()[0];
    expect(job.state).toBe("error");
    expect(job.error).toBe("boom");
  });

  it("records attach failures and cancellation", () => {
    const first = beginCapture({ chatId: 1, kind: "attach", path: "/events", attached: true, jobId: "j1" });
    finishCapture(first, "cancelled");
    expect(captureJobs()[0].state).toBe("cancelled");

    const second = beginCapture({ chatId: 1, kind: "reply", path: "/chats/1/reply" });
    recordCapture(second, "party_error", { error: "member failed" }, 3);
    const job = captureJobs()[1];
    expect(job.streams[3].state).toBe("error");
    expect(job.streams[3].error).toBe("member failed");
    expect(job.events.at(-1)?.detail).toBe("member failed");
  });

  it("drops oversized request bodies instead of keeping them", () => {
    const key = beginCapture({
      chatId: 1,
      kind: "reply",
      path: "/x",
      request: { text: "x".repeat(200_000) },
    });
    const job = captureJobs()[0];
    expect(job.request).toBeUndefined();
    expect(job.requestTruncated).toBe(true);
    expect(job.requestBytes).toBeGreaterThan(0);
    finishCapture(key, "error");
  });

  it("caps retained jobs to the newest entries", () => {
    for (let i = 0; i < CAPTURE_JOBS + 3; i++) {
      beginCapture({ chatId: i, kind: "reply", path: "/x" });
    }
    expect(captureJobs()).toHaveLength(CAPTURE_JOBS);
    expect(captureJobs()[0].chatId).toBe(3);
  });

  it("clears every capture", () => {
    beginCapture({ chatId: 1, kind: "reply", path: "/x" });
    clearCaptures();
    expect(captureJobs()).toEqual([]);
  });
});
