// job-store: one record per attempt, retention, and intents
// (ui-composer-jobs.md C-11, C-12, section 11 Phase 1 rows
// `reply-job-single-source`, `job-id-reconcile-no-duplicate`).

import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { createJobStore, MAX_RECORDS } from "./job-store";
import type { JobStore, JobStoreState } from "./job-store";
import { selectTransport } from "./job-selectors";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubServer() {
  const server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  return server;
}

function acceptedView(id: string, state: "queued" | "running" | "done" = "running") {
  return fakeJobView({ id, state, phase: state, chat_id: 1 });
}

describe("state shape (reply-job-single-source)", () => {
  it("stores only byId/order at runtime and at the type level", () => {
    type Forbidden = "generation" | "activeJobs" | "partyJobs" | "queue" | "attachedJobId";
    type ShapeGuard = Extract<keyof JobStoreState, Forbidden> extends never ? true : false;
    const shapeGuard: ShapeGuard = true;
    expect(shapeGuard).toBe(true);

    const jobs = createJobStore();
    expect(Object.keys(jobs.getState()).sort()).toEqual(["byId", "order"]);
  });
});

describe("transport signal", () => {
  it("defaults an absent transport field to online, no error, idle loading", () => {
    const jobs = createJobStore();
    expect(jobs.getState().transport).toBeUndefined();
    expect(selectTransport(jobs.getState())).toEqual({
      online: true,
      error: null,
      loading: false,
    });
  });

  it("does not add the optional field for default no-op updates", () => {
    const jobs = createJobStore();
    jobs.setOnline(true);
    jobs.clearTransportError();
    jobs.setLoading(false);
    expect(Object.keys(jobs.getState()).sort()).toEqual(["byId", "order"]);
  });

  it("records, clears, and preserves the signal across reducer commits", () => {
    const jobs = createJobStore();
    jobs.reportTransportError("link down");
    jobs.setOnline(false);
    jobs.setLoading(true);
    expect(selectTransport(jobs.getState())).toEqual({
      online: false,
      error: "link down",
      loading: true,
    });

    jobs.mergeSnapshot([acceptedView("job_a")]);
    expect(selectTransport(jobs.getState())).toEqual({
      online: false,
      error: "link down",
      loading: true,
    });

    jobs.applyFrame("delta", { job_id: "job_a", text: "streamed" });
    expect(selectTransport(jobs.getState()).error).toBe("link down");

    jobs.remove("job_a");
    expect(selectTransport(jobs.getState())).toEqual({
      online: false,
      error: "link down",
      loading: true,
    });

    jobs.clearTransportError();
    jobs.setLoading(false);
    jobs.setOnline(true);
    expect(selectTransport(jobs.getState())).toEqual({
      online: true,
      error: null,
      loading: false,
    });
  });

  it("uses the fallback message for an empty transport error", () => {
    const jobs = createJobStore();
    jobs.reportTransportError("   ");
    expect(selectTransport(jobs.getState()).error).toBe("The job list could not be refreshed.");
  });

  it("preserves the signal when retention caps records", () => {
    const jobs = createJobStore();
    const many = Array.from({ length: MAX_RECORDS + 1 }, (_, index) =>
      fakeJobView({
        id: `job_${index}`,
        state: "done",
        phase: "done",
        created_at: 2_000_000_000 - index,
      }),
    );
    jobs.reportTransportError("stale");
    jobs.mergeSnapshot(many);
    expect(jobs.getState().order).toHaveLength(MAX_RECORDS);
    expect(selectTransport(jobs.getState()).error).toBe("stale");
  });
});

describe("openAttempt", () => {
  it("prepends a queued attempt carrying requestId, kind, chat, and text", () => {
    const jobs = createJobStore();
    const id = jobs.openAttempt({
      requestId: "req-1",
      chatId: 7,
      kind: "reply",
      text: "Hello there\nsecond",
    });
    expect(id).toBe("attempt:req-1");
    const state = jobs.getState();
    expect(state.order).toEqual(["attempt:req-1"]);
    const record = state.byId["attempt:req-1"];
    expect(record?.phase).toBe("queued");
    expect(record?.phaseLabel).toBe("queued");
    expect(record?.requestId).toBe("req-1");
    expect(record?.chatId).toBe(7);
    expect(record?.title).toBe("Universe reply");
    expect(record?.subtitle).toBe("Hello there");
    expect(record?.text).toBe("Hello there\nsecond");
    expect(record?.dismissed).toBe(false);
  });

  it("supersedes the chat's previous error/cancelled text notice", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "one" });
    jobs.failAttempt("req-1", "provider lost", false);
    expect(jobs.getState().byId["attempt:req-1"]?.phase).toBe("error");

    jobs.openAttempt({ requestId: "req-2", chatId: 1, kind: "reply", text: "two" });
    expect(jobs.getState().order).toEqual(["attempt:req-2"]);

    jobs.acceptAttempt("req-2", acceptedView("job_a"));
    jobs.applyFrame("cancelled", { job_id: "job_a" });
    expect(jobs.getState().byId.job_a?.phase).toBe("cancelled");

    jobs.openAttempt({ requestId: "req-3", chatId: 1, kind: "reply", text: "three" });
    expect(jobs.getState().order).toEqual(["attempt:req-3"]);
  });

  it("does not remove another chat's notice", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 2, kind: "reply" });
    jobs.failAttempt("req-1", "boom", false);
    jobs.openAttempt({ requestId: "req-2", chatId: 1, kind: "reply" });
    expect(jobs.getState().order).toContain("attempt:req-1");
  });
});

describe("acceptAttempt", () => {
  it("replaces the provisional record in place", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "draft" });
    const before = jobs.getState().byId["attempt:req-1"];
    jobs.acceptAttempt("req-1", acceptedView("job_a"));
    const state = jobs.getState();
    expect(state.order).toEqual(["job_a"]);
    expect(state.byId["attempt:req-1"]).toBeUndefined();
    const record = state.byId.job_a;
    expect(record?.requestId).toBe("req-1");
    expect(record?.text).toBe("draft");
    expect(record?.createdAt).toBe(before?.createdAt);
  });

  it("upserts the view when the provisional is gone", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply" });
    jobs.remove("attempt:req-1");
    jobs.acceptAttempt("req-1", acceptedView("job_a"));
    expect(jobs.getState().order).toEqual(["job_a"]);
  });
});

describe("mergeSnapshot", () => {
  it("upserts every view newest first", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([acceptedView("job_new"), acceptedView("job_old")]);
    expect(jobs.getState().order).toEqual(["job_new", "job_old"]);
  });
});

describe("reconcileActive", () => {
  it("closes a live server record the snapshot no longer lists", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([
      fakeJobView({
        id: "job_gone",
        chat_id: 1,
        state: "running",
        phase: "streaming",
        queue_position: 2,
      }),
    ]);
    jobs.applyFrame("delta", { job_id: "job_gone", text: "partial" });
    expect(jobs.getState().byId.job_gone?.liveText).toBe("partial");

    jobs.reconcileActive(1, []);
    const record = jobs.getState().byId.job_gone;
    expect(record?.phase).toBe("done");
    expect(record?.phaseLabel).toBe("unconfirmed");
    expect(record?.liveText).toBeUndefined();
    expect(record?.queuePosition).toBeUndefined();
    expect(jobs.getState().order).toEqual(["job_gone"]);
  });

  it("keeps a listed live record, a terminal one, an attempt, and another chat", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([
      fakeJobView({ id: "job_listed", chat_id: 1, state: "running" }),
      fakeJobView({ id: "job_done", chat_id: 1, state: "done", phase: "done" }),
      fakeJobView({ id: "job_other", chat_id: 2, state: "running" }),
    ]);
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "hi" });
    const before = jobs.getState();

    jobs.reconcileActive(1, ["job_listed"]);
    const state = jobs.getState();
    expect(state.byId.job_listed?.phase).toBe("running");
    expect(state.byId.job_done?.phase).toBe("done");
    expect(state.byId.job_other?.phase).toBe("running");
    expect(state.byId["attempt:req-1"]?.phase).toBe("queued");
    // Nothing changed, so the store state keeps its identity.
    expect(state).toBe(before);
  });

  it("is a no-op when nothing changes", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([fakeJobView({ id: "job_a", chat_id: 1, state: "running" })]);
    const before = jobs.getState();
    jobs.reconcileActive(1, ["job_a"]);
    expect(jobs.getState()).toBe(before);
    jobs.reconcileActive(0, []);
    expect(jobs.getState()).toBe(before);
  });
});

describe("dismiss / clearCompleted / remove", () => {
  it("dismisses only terminal records", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply" });
    jobs.dismiss("attempt:req-1");
    expect(jobs.getState().byId["attempt:req-1"]?.dismissed).toBe(false);

    jobs.acceptAttempt("req-1", acceptedView("job_a"));
    jobs.applyFrame("job_done", { job_id: "job_a", job: fakeJobView({ id: "job_a", state: "done" }) });
    jobs.dismiss("job_a");
    expect(jobs.getState().byId.job_a?.dismissed).toBe(true);
  });

  it("dismisses every terminal record on clearCompleted", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([
      fakeJobView({ id: "job_done", state: "done", phase: "done" }),
      fakeJobView({ id: "job_run", state: "running", phase: "streaming" }),
      fakeJobView({ id: "job_fail", state: "error", phase: "error" }),
    ]);
    jobs.clearCompleted();
    const state = jobs.getState();
    expect(state.byId.job_done?.dismissed).toBe(true);
    expect(state.byId.job_fail?.dismissed).toBe(true);
    expect(state.byId.job_run?.dismissed).toBe(false);
  });

  it("removes a record", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([acceptedView("job_a")]);
    jobs.remove("job_a");
    expect(jobs.getState()).toEqual({ byId: {}, order: [] });
  });
});

describe("retention", () => {
  it("caps at 200 and drops the oldest dismissed terminal first", () => {
    const jobs = createJobStore();
    const many = Array.from({ length: MAX_RECORDS }, (_, index) =>
      fakeJobView({
        id: `job_${index}`,
        state: "done",
        phase: "done",
        created_at: 2_000_000_000 - index,
      }),
    );
    jobs.mergeSnapshot(many);
    expect(jobs.getState().order).toHaveLength(MAX_RECORDS);

    jobs.dismiss("job_199");
    jobs.mergeSnapshot([acceptedView("job_new")]);
    const state = jobs.getState();
    expect(state.order).toHaveLength(MAX_RECORDS);
    expect(state.byId.job_199).toBeUndefined();
    expect(state.byId.job_198).toBeDefined();
    expect(state.order[0]).toBe("job_new");
  });

  it("never drops a live record", () => {
    const jobs = createJobStore();
    const live = Array.from({ length: MAX_RECORDS }, (_, index) =>
      fakeJobView({ id: `job_${index}`, state: "running", phase: "streaming" }),
    );
    jobs.mergeSnapshot(live);
    jobs.mergeSnapshot([acceptedView("job_new")]);
    const state = jobs.getState();
    expect(state.order).toHaveLength(MAX_RECORDS + 1);
    expect(state.byId.job_0).toBeDefined();
  });
});

describe("sealAttempt / failAttempt / resolveMissing / attachImage", () => {
  it("marks the record carrying the requestId as sealed", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply" });
    jobs.sealAttempt("req-1");
    expect(jobs.getState().byId["attempt:req-1"]?.sealed).toBe(true);
    jobs.sealAttempt("req_missing");
    expect(jobs.getState().order).toHaveLength(1);
  });

  it("removes the attempt on a definitive failure and keeps an unconfirmed card otherwise", () => {
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "draft" });
    jobs.failAttempt("req-1", "400 bad", true);
    expect(jobs.getState().order).toEqual([]);

    jobs.openAttempt({ requestId: "req-2", chatId: 1, kind: "reply", text: "draft" });
    jobs.failAttempt("req-2", "network lost", false);
    const record = jobs.getState().byId["attempt:req-2"];
    expect(record?.phase).toBe("error");
    expect(record?.phaseLabel).toBe("unconfirmed");
    expect(record?.error).toBe("network lost");
    expect(record?.networkIssue).toBe(true);
    expect(record?.text).toBeUndefined();
  });

  it("resolves a vanished live job as done/unconfirmed", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([acceptedView("job_a")]);
    jobs.resolveMissing("job_a");
    const record = jobs.getState().byId.job_a;
    expect(record?.phase).toBe("done");
    expect(record?.phaseLabel).toBe("unconfirmed");
  });

  it("attaches an image thumbnail", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([fakeJobView({ id: "job_img", kind: "image" })]);
    jobs.attachImage("job_img", "/media/1.png");
    expect(jobs.getState().byId.job_img?.thumbnailUrl).toBe("/media/1.png");
  });
});

describe("cancel intents", () => {
  it("posts the cancel route and leaves the record untouched on 204", async () => {
    const server = stubServer();
    let calls = 0;
    server.route("/chats/1/jobs/job_a/cancel", () => {
      calls += 1;
      return { status: 204 };
    });
    const jobs: JobStore = createJobStore();
    jobs.mergeSnapshot([acceptedView("job_a")]);
    const before = jobs.getState();
    await jobs.cancel("job_a");
    expect(calls).toBe(1);
    expect(server.requests[0]?.method).toBe("POST");
    expect(jobs.getState()).toBe(before);
  });

  it("swallows a 404 (the event or snapshot moves the record)", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs/job_a/cancel", () => ({ status: 404, body: { error: "not found" } }));
    const jobs = createJobStore();
    jobs.mergeSnapshot([acceptedView("job_a")]);
    await expect(jobs.cancel("job_a")).resolves.toBeUndefined();
  });

  it("performs no request for an entity job with no chat id", async () => {
    const server = stubServer();
    const jobs = createJobStore();
    jobs.mergeSnapshot([
      fakeJobView({ id: "job_entity", chat_id: 0, kind: "entity_image", state: "running" }),
    ]);
    await jobs.cancel("job_entity");
    expect(server.requests).toHaveLength(0);
  });

  it("returns the count from clear/cancel-active", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs/clear", () => ({ body: { cancelled: 2 } }));
    server.route("/chats/1/jobs/cancel-active", () => ({ body: { cancelled: 3 } }));
    const jobs = createJobStore();
    await expect(jobs.cancelQueued(1)).resolves.toBe(2);
    await expect(jobs.cancelRunning(1)).resolves.toBe(3);
  });
});
