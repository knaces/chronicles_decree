// send-controller edges (ui-composer-jobs.md C-9, section 11 Phase 3 rows
// `send-force-seal-expiry`, `failure-before-seal-restores-draft`,
// `failure-after-seal-keeps-history`). The happy-path and retry matrices live
// in `send-controller.test.ts`; these rows are the 10 s seal and the two
// terminal outcomes either side of it.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "../data/wire";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeReply } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { createJobStore } from "../../jobs/job-store";
import { selectPendingBoundary } from "../state/reply-job";
import { createDraftStore } from "./draft-store";
import { SEAL_TIMEOUT_MS, createSendController } from "./send-controller";
import type { SendController, SendControllerOptions, SettleResult } from "./send-controller";

const controllers: SendController[] = [];

afterEach(() => {
  while (controllers.length > 0) controllers.pop()?.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function view(id: string, state: JobView["state"] = "queued"): JobView {
  return fakeJobView({ id, chat_id: 1, state, phase: state });
}

function setup(options: Partial<SendControllerOptions> = {}) {
  const server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  const jobs = createJobStore();
  const draft = createDraftStore({ storage: null, listen: false });
  const settlements: SettleResult[] = [];
  const sleep = vi.fn(async (_ms: number) => {});
  let counter = 0;
  const controller = createSendController({
    jobs,
    draft,
    sleep,
    newRequestId: () => `req-${++counter}`,
    onSettle: (result) => settlements.push(result),
    ...options,
  });
  controllers.push(controller);
  return { server, jobs, draft, controller, settlements, sleep };
}

function replyRoute(
  server: ReturnType<typeof createFakeChatServer>,
  handler: () => FakeReply | Promise<FakeReply>,
) {
  server.route("/chats/1/reply", handler);
}

function recordOf(jobs: ReturnType<typeof createJobStore>, id: string) {
  return jobs.getState().byId[id];
}

describe("forced seal", () => {
  it("send-force-seal-expiry: 10 s without evidence seals the attempt and drops the boundary", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, jobs, draft, controller, settlements } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a", "queued") } }));
    draft.getState().setText(1, "hello");

    await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    expect(SEAL_TIMEOUT_MS).toBe(10_000);
    expect(selectPendingBoundary(jobs.getState(), 1)).toEqual({
      requestId: "req-1",
      text: "hello",
    });

    await vi.advanceTimersByTimeAsync(SEAL_TIMEOUT_MS - 1);
    expect(selectPendingBoundary(jobs.getState(), 1)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(controller.attempt(1)?.dispatch).toBe("sealed");
    expect(jobs.getState().byId.job_a?.sealed).toBe(true);
    expect(selectPendingBoundary(jobs.getState(), 1)).toBeNull();
    expect(settlements.at(-1)?.outcome).toBe("sealed");
    expect(warn).toHaveBeenCalled();

    // The attempt still restores its text on a pre-seal terminal, but a later
    // send owns the boundary: no stale text survives.
    jobs.applyFrame("cancelled", { job_id: "job_a" });
    expect(draft.getState().byChat["1"]?.text).toBe("hello");
    replyRoute(server, () => ({ status: 202, body: { job: view("job_b", "queued") } }));
    await controller.commit({ chatId: 1, text: "fresh", connectionId: 4 });
    expect(selectPendingBoundary(jobs.getState(), 1)?.text).toBe("fresh");
  });
});

describe("terminal outcomes", () => {
  it("failure-before-seal-restores-draft: removes the record and restores the text", async () => {
    const { server, jobs, draft, controller, settlements } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a", "queued") } }));
    draft.getState().setText(1, "hello");

    await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    expect(recordOf(jobs, "job_a")?.phase).toBe("queued");
    expect(draft.getState().byChat["1"]).toBeUndefined();

    jobs.applyFrame("error", { job_id: "job_a", error: "provider down" });

    expect(recordOf(jobs, "job_a")).toBeUndefined();
    expect(draft.getState().byChat["1"]?.text).toBe("hello");
    expect(selectPendingBoundary(jobs.getState(), 1)).toBeNull();
    expect(settlements.at(-1)).toMatchObject({
      outcome: "error-pre-seal",
      notice: "text restored",
      error: "provider down",
    });
  });

  it("failure-after-seal-keeps-history: the record stays and no draft returns", async () => {
    const { server, jobs, draft, controller, settlements } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a", "running") } }));
    draft.getState().setText(1, "hello");

    await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    expect(controller.attempt(1)?.dispatch).toBe("sealed");

    jobs.applyFrame("error", { job_id: "job_a", error: "stream lost" });

    expect(recordOf(jobs, "job_a")?.phase).toBe("error");
    expect(draft.getState().byChat["1"]).toBeUndefined();
    expect(settlements.map((result) => result.outcome)).toEqual([
      "accepted",
      "sealed",
      "failed-post-seal",
    ]);
  });
});
