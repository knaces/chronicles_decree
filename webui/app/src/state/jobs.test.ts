import { describe, expect, it } from "vitest";
import { isCancellableJob, jobKindLabel, jobStateLabel } from "./jobs";
import type { JobView } from "../api/types";

function job(overrides: Partial<JobView> = {}): JobView {
  return {
    id: "job-1",
    chat_id: 1,
    member: 0,
    kind: "reply",
    operation: "reply",
    state: "running",
    phase: "",
    priority: 2,
    created_at: 0,
    ...overrides,
  };
}

describe("job display helpers", () => {
  it("labels kinds and image jobs", () => {
    expect(jobKindLabel(job())).toBe("reply");
    expect(jobKindLabel(job({ kind: "regenerate", operation: "regenerate:3" }))).toBe(
      "regenerate:3",
    );
    expect(jobKindLabel(job({ kind: "image", operation: "image" }))).toBe("image");
  });

  it("labels state, queue position, and member", () => {
    expect(jobStateLabel(job())).toBe("generating");
    expect(jobStateLabel(job({ state: "queued", queue_position: 2 }))).toBe("queued #2");
    expect(jobStateLabel(job({ member: 3 }))).toBe("generating member 3");
    expect(jobStateLabel(job({ state: "queued" }))).toBe("queued");
  });

  it("only queued and running jobs can be cancelled", () => {
    expect(isCancellableJob(job({ state: "queued" }))).toBe(true);
    expect(isCancellableJob(job({ state: "running" }))).toBe(true);
    expect(isCancellableJob(job({ state: "done" }))).toBe(false);
    expect(isCancellableJob(job({ state: "error" }))).toBe(false);
    expect(isCancellableJob(job({ state: "cancelled" }))).toBe(false);
  });
});
