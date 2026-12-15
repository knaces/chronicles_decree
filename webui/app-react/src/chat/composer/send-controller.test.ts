// send-controller: dispatch bookkeeping (ui-composer-jobs.md C-9, 5.9.1,
// section 11 Phase 1 rows `draft-cleared-on-accept`,
// `send-request-id-retained`, `send-transport-retry-same-request-id`,
// `send-seal-on-first-delta`, `send-queued-no-seal`,
// `draft-restored-pre-seal-failure`, `draft-restored-on-precondition-failure`,
// `send-no-optimistic-row`).

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "../../chat/data/wire";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeReply } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { createJobStore } from "../../jobs/job-store";
import { selectPendingBoundary } from "../state/reply-job";
import { createDraftStore } from "./draft-store";
import {
  MAX_TRANSPORT_TRIES,
  TRANSPORT_BACKOFF_MS,
  createSendController,
} from "./send-controller";
import type { SendController, SendControllerOptions, SettleResult } from "./send-controller";

const controllers: SendController[] = [];

afterEach(() => {
  while (controllers.length > 0) controllers.pop()?.dispose();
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

describe("accept", () => {
  it("clears the draft once and posts only text + request_id (draft-cleared-on-accept)", async () => {
    const { server, jobs, draft, controller } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a") } }));
    draft.getState().setText(1, "hello");

    const result = await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });

    expect(result).toEqual({
      ok: true,
      requestId: "req-1",
      jobId: "job_a",
      dispatch: "accepted",
    });
    expect(draft.getState().byChat["1"]).toBeUndefined();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.path).toBe("/chats/1/reply");
    expect(Object.keys(server.requests[0]?.body as object).sort()).toEqual([
      "request_id",
      "text",
    ]);
    expect(server.requests[0]?.body).toEqual({ text: "hello", request_id: "req-1" });
    expect(jobs.getState().order).toEqual(["job_a"]);
  });

  it("keeps text typed during dispatch", async () => {
    const { server, draft, controller } = setup();
    let release: ((reply: FakeReply) => void) | undefined;
    replyRoute(server, () => new Promise<FakeReply>((resolve) => (release = resolve)));
    draft.getState().setText(1, "hello");

    const pending = controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    expect(server.requests).toHaveLength(1);

    draft.getState().setText(1, "hello, edited while sending");
    release?.({ status: 202, body: { job: view("job_a") } });
    await pending;

    expect(draft.getState().byChat["1"]?.text).toBe("hello, edited while sending");
  });

  it("retains the request id in the body, the record, and the error surface (send-request-id-retained)", async () => {
    const accepted = setup();
    replyRoute(accepted.server, () => ({ status: 202, body: { job: view("job_a") } }));
    const ok = await accepted.controller.commit({ chatId: 1, text: "hi", connectionId: 4 });
    expect(ok.ok && ok.requestId).toBe("req-1");
    expect(accepted.jobs.getState().byId.job_a?.requestId).toBe("req-1");
    expect((accepted.server.requests[0]?.body as { request_id: string }).request_id).toBe("req-1");

    vi.unstubAllGlobals();
    const rejected = setup();
    replyRoute(rejected.server, () => ({
      status: 400,
      body: { error: "bad input", code: "invalid" },
    }));
    const failure = await rejected.controller.commit({ chatId: 1, text: "hi", connectionId: 4 });
    expect(failure).toMatchObject({ ok: false, requestId: "req-1", reason: "rejected" });
    expect((rejected.server.requests[0]?.body as { request_id: string }).request_id).toBe("req-1");
    expect(rejected.settlements.at(-1)).toMatchObject({
      outcome: "failed-definitive",
      requestId: "req-1",
    });
  });

  it("attaches the accepted image and seals immediately", async () => {
    const { server, jobs, controller } = setup();
    server.route("/chats/1/images", () => ({
      status: 202,
      body: {
        image: { id: 9, url: "/media/9.png" },
        job: view("job_img"),
      },
    }));

    const result = await controller.commit({
      chatId: 1,
      text: "a cat",
      connectionId: 4,
      mode: "image",
    });

    expect(result).toMatchObject({ ok: true, jobId: "job_img", dispatch: "sealed" });
    expect(server.requests[0]?.body).toEqual({ prompt: "a cat", request_id: "req-1" });
    expect(jobs.getState().byId.job_img?.thumbnailUrl).toBe("/media/9.png");
  });
});

describe("transport", () => {
  it("retries a transport failure with the same request id (send-transport-retry-same-request-id)", async () => {
    const { server, jobs, controller, sleep } = setup();
    let attempts = 0;
    replyRoute(server, () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("network down");
      return { status: 202, body: { job: view("job_a") } };
    });

    const result = await controller.commit({ chatId: 1, text: "hi", connectionId: 4 });

    expect(result.ok).toBe(true);
    expect(server.requests).toHaveLength(2);
    expect(server.requests.map((request) => (request.body as { request_id: string }).request_id))
      .toEqual(["req-1", "req-1"]);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(TRANSPORT_BACKOFF_MS[0]);
    expect(jobs.getState().order).toEqual(["job_a"]);
  });

  it("exhausts 5xx with the same id and keeps an unconfirmed record plus the draft", async () => {
    const { server, jobs, draft, controller, sleep, settlements } = setup();
    replyRoute(server, () => ({ status: 503, body: { error: "upstream down" } }));
    draft.getState().setText(1, "hello");

    const result = await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });

    expect(server.requests).toHaveLength(MAX_TRANSPORT_TRIES);
    expect(server.requests.map((request) => (request.body as { request_id: string }).request_id))
      .toEqual(["req-1", "req-1", "req-1"]);
    expect(sleep.mock.calls).toEqual([
      [TRANSPORT_BACKOFF_MS[0]],
      [TRANSPORT_BACKOFF_MS[1]],
    ]);
    expect(result).toMatchObject({
      ok: false,
      reason: "unconfirmed",
      dispatch: "failed",
      unconfirmed: true,
      requestId: "req-1",
    });
    const record = jobs.getState().byId["attempt:req-1"];
    expect(record?.phase).toBe("error");
    expect(record?.phaseLabel).toBe("unconfirmed");
    expect(draft.getState().byChat["1"]?.text).toBe("hello");
    expect(settlements.at(-1)?.outcome).toBe("failed-unconfirmed");
  });

  it("does not retry an image transport failure and leaves an unconfirmed record", async () => {
    const { server, jobs, draft, controller, sleep } = setup();
    server.route("/chats/1/images", () => {
      throw new TypeError("network down");
    });
    draft.getState().setText(1, "a cat");

    const result = await controller.commit({
      chatId: 1,
      text: "a cat",
      connectionId: 4,
      mode: "image",
    });

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.path).toBe("/chats/1/images");
    expect(sleep).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, reason: "unconfirmed", unconfirmed: true });
    expect(jobs.getState().byId["attempt:req-1"]?.phaseLabel).toBe("unconfirmed");
    expect(draft.getState().byChat["1"]?.text).toBe("a cat");
  });
});

describe("settle", () => {
  it("restores the draft on a pre-seal error and cancel (draft-restored-pre-seal-failure)", async () => {
    const { server, jobs, draft, controller, settlements } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a") } }));
    draft.getState().setText(1, "hello");
    await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    expect(draft.getState().byChat["1"]).toBeUndefined();

    jobs.applyFrame("error", { job_id: "job_a", error: "provider down" });

    expect(jobs.getState().byId.job_a).toBeUndefined();
    expect(draft.getState().byChat["1"]?.text).toBe("hello");
    expect(settlements.at(-1)).toMatchObject({
      outcome: "error-pre-seal",
      notice: "text restored",
      error: "provider down",
    });

    replyRoute(server, () => ({ status: 202, body: { job: view("job_b") } }));
    await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    jobs.applyFrame("cancelled", { job_id: "job_b" });
    expect(jobs.getState().byId.job_b).toBeUndefined();
    expect(draft.getState().byChat["1"]?.text).toBe("hello");
    expect(settlements.at(-1)).toMatchObject({ outcome: "cancelled-pre-seal" });
  });

  it("restores the text after a forced seal when the job never ran (stop-before-seal-restores-text)", async () => {
    const { server, jobs, draft, controller, settlements } = setup({ sealTimeoutMs: 5 });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a", "queued") } }));
    draft.getState().setText(1, "hello");
    await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });

    expect(selectPendingBoundary(jobs.getState(), 1)).toEqual({
      requestId: "req-1",
      text: "hello",
    });
    await vi.waitFor(() =>
      expect(settlements.some((result) => result.outcome === "sealed")).toBe(true),
    );
    expect(controller.attempt(1)?.dispatch).toBe("sealed");
    expect(selectPendingBoundary(jobs.getState(), 1)).toBeNull();

    jobs.applyFrame("cancelled", { job_id: "job_a" });

    expect(jobs.getState().byId.job_a).toBeUndefined();
    expect(draft.getState().byChat["1"]?.text).toBe("hello");
    expect(settlements.at(-1)).toMatchObject({
      outcome: "cancelled-pre-seal",
      notice: "text restored",
    });
  });

  it("does not overwrite a newer draft, offering recovery instead", async () => {
    const { server, jobs, draft, controller, settlements } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a") } }));
    draft.getState().setText(1, "hello");
    await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    draft.getState().setText(1, "a new thought");

    jobs.applyFrame("error", { job_id: "job_a", error: "provider down" });

    expect(draft.getState().byChat["1"]?.text).toBe("a new thought");
    expect(settlements.at(-1)).toMatchObject({
      outcome: "error-pre-seal",
      notice: "text available",
      recovery: { text: "hello" },
    });
  });

  it("does not seal a queued attempt (send-queued-no-seal)", async () => {
    const { server, jobs, controller, settlements } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a", "queued") } }));

    await controller.commit({ chatId: 1, text: "hi", connectionId: 4 });

    expect(controller.attempt(1)?.dispatch).toBe("accepted");
    expect(jobs.getState().byId.job_a?.sealed).toBeUndefined();
    expect(settlements.map((result) => result.outcome)).toEqual(["accepted"]);
  });

  it("seals on the first delta (send-seal-on-first-delta)", async () => {
    const { server, jobs, controller, settlements } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a", "queued") } }));
    await controller.commit({ chatId: 1, text: "hi", connectionId: 4 });

    jobs.applyFrame("delta", { job_id: "job_a", text: "Hello" });

    expect(controller.attempt(1)?.dispatch).toBe("sealed");
    expect(jobs.getState().byId.job_a?.sealed).toBe(true);
    expect(settlements.map((result) => result.outcome)).toEqual(["accepted", "sealed"]);
  });
});

describe("preconditions", () => {
  it("makes no request and never clears the draft (draft-restored-on-precondition-failure)", async () => {
    const { server, jobs, draft, controller } = setup();
    replyRoute(server, () => new Promise<FakeReply>(() => {}));
    draft.getState().setText(1, "keep me");

    const empty = await controller.commit({ chatId: 1, text: "  \n", connectionId: 4 });
    expect(empty).toMatchObject({ ok: false, reason: "empty", dispatch: "idle" });

    const noConnection = await controller.commit({ chatId: 1, text: "keep me", connectionId: null });
    expect(noConnection).toMatchObject({ ok: false, reason: "no-connection", dispatch: "idle" });

    const offline = await controller.commit({
      chatId: 1,
      text: "keep me",
      connectionId: 4,
      transportUp: false,
    });
    expect(offline).toMatchObject({ ok: false, reason: "offline", dispatch: "idle" });
    expect(server.requests).toHaveLength(0);
    expect(draft.getState().byChat["1"]?.text).toBe("keep me");

    const pending = controller.commit({ chatId: 1, text: "keep me", connectionId: 4 });
    expect(server.requests).toHaveLength(1);
    const inFlight = await controller.commit({ chatId: 1, text: "keep me", connectionId: 4 });
    expect(inFlight).toMatchObject({ ok: false, reason: "dispatching", dispatch: "dispatching" });
    expect(server.requests).toHaveLength(1);
    expect(draft.getState().byChat["1"]?.text).toBe("keep me");
    // No optimistic row before 2xx: only the provisional attempt exists.
    expect(jobs.getState().order).toEqual(["attempt:req-1"]);
    void pending;
  });

  it("maps 409 to busy and removes the provisional record", async () => {
    const { server, jobs, draft, controller, settlements } = setup();
    replyRoute(server, () => ({
      status: 409,
      body: { error: "generation in progress", code: "busy" },
    }));
    draft.getState().setText(1, "hello");

    const result = await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });

    expect(result).toMatchObject({
      ok: false,
      requestId: "req-1",
      reason: "busy",
      dispatch: "failed",
      error: "generation in progress",
    });
    expect(jobs.getState().order).toEqual([]);
    expect(draft.getState().byChat["1"]?.text).toBe("hello");
    expect(settlements.at(-1)?.outcome).toBe("failed-definitive");
  });
});

describe("send-no-optimistic-row", () => {
  it("imports no stream/host module and never names a turn row", () => {
    const source = readFileSync(new URL("./send-controller.ts", import.meta.url), "utf8");
    expect(source).not.toContain("ChatTurn");
    const specifiers = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
    for (const specifier of specifiers) {
      expect(specifier).not.toContain("chat/stream");
      expect(specifier).not.toContain("chat/host");
    }
  });
});

describe("command mode (P2-5)", () => {
  it("posts the image command and clears only on accept", async () => {
    const { server, jobs, draft, controller } = setup();
    server.route("/chats/1/images", () => ({
      status: 202,
      body: {
        image: { id: 1, url: "/chats/1/images/1" },
        job: fakeJobView({ id: "job_i", chat_id: 1, kind: "image", state: "queued", phase: "queued" }),
      },
    }));
    draft.getState().setText(1, "/image a fox");
    const result = await controller.commit({
      chatId: 1,
      text: "/image a fox",
      connectionId: 4,
      mode: "command",
    });
    expect(result).toMatchObject({ ok: true, jobId: "job_i" });
    expect(server.requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/chats/1/images",
      body: { prompt: "a fox", request_id: "req-1" },
    });
    expect(draft.getState().byChat["1"]).toBeUndefined();
    expect(jobs.getState().byId["job_i"]?.kind).toBe("image");
    expect(jobs.getState().byId["job_i"]?.thumbnailUrl).toBe("/chats/1/images/1");
  });

  it("refuses /search with no request and keeps the text", async () => {
    const { server, draft, controller } = setup();
    draft.getState().setText(1, "/search foo");
    const result = await controller.commit({
      chatId: 1,
      text: "/search foo",
      connectionId: 4,
      mode: "command",
    });
    expect(result).toMatchObject({ ok: false, reason: "rejected" });
    expect(result.ok ? "" : result.error).toContain("not available yet");
    expect(server.requests).toHaveLength(0);
    expect(draft.getState().byChat["1"]?.text).toBe("/search foo");
  });
});

describe("onSettle listeners (P2-6)", () => {
  it("fires the options sink and every registered listener", async () => {
    const { server, jobs, settlements, controller } = setup();
    replyRoute(server, () => ({ status: 202, body: { job: view("job_a") } }));
    const seen: SettleResult[] = [];
    const unsubscribe = controller.onSettle((result) => seen.push(result));

    const result = await controller.commit({ chatId: 1, text: "hello", connectionId: 4 });
    expect(result.ok).toBe(true);
    jobs.mergeSnapshot([view("job_a", "done")]);

    expect(seen.map((entry) => entry.outcome)).toEqual(["accepted", "sealed"]);
    expect(settlements.map((entry) => entry.outcome)).toEqual(["accepted", "sealed"]);

    unsubscribe();
    const before = seen.length;
    jobs.mergeSnapshot([view("job_a", "done")]);
    expect(seen).toHaveLength(before);
    expect(settlements).toHaveLength(before);
  });
});
