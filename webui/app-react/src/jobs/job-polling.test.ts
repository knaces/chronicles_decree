// job-polling: shell-level 5 s poll, focus/visibility refresh, and the
// missed-terminal fallback (ui-composer-jobs.md C-12, 4.1; section 11
// Phase 1 rows `job-missed-terminal-404`).

import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { createJobStore } from "./job-store";
import { startJobPolling } from "./job-polling";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubServer() {
  const server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  return server;
}

interface ListenerMap {
  listeners: Map<string, () => void>;
  addEventListener: (name: string, handler: () => void) => void;
  removeEventListener: (name: string) => void;
}

function fakeTarget(visibilityState: "visible" | "hidden" = "visible"): ListenerMap & {
  visibilityState: string;
} {
  const listeners = new Map<string, () => void>();
  return {
    visibilityState,
    listeners,
    addEventListener: (name, handler) => {
      listeners.set(name, handler);
    },
    removeEventListener: (name) => {
      listeners.delete(name);
    },
  };
}

describe("startJobPolling", () => {
  it("merges the active list on pollNow", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs", () => ({
      body: { jobs: [fakeJobView({ id: "job_a", state: "running" })] },
    }));
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs });
    await handle.pollNow();
    expect(server.requests[0]?.path).toBe("/chats/1/jobs");
    expect(server.requests[0]?.search).toBe("?state=active");
    expect(jobs.getState().byId.job_a?.phase).toBe("running");
    handle.stop();
  });

  it("skips the fetch while the document is hidden", async () => {
    const server = stubServer();
    vi.stubGlobal("document", fakeTarget("hidden"));
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs });
    await handle.pollNow();
    expect(server.requests).toHaveLength(0);
    handle.stop();
  });

  it("polls immediately on focus and on visibilitychange to visible", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    const doc = fakeTarget("visible");
    const win = fakeTarget("visible");
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", win);
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs });
    expect(server.requests).toHaveLength(0);

    doc.listeners.get("visibilitychange")?.();
    await vi.waitFor(() => expect(server.requests).toHaveLength(1));
    // Let the poll's promise chain settle before the next trigger.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    win.listeners.get("focus")?.();
    await vi.waitFor(() => expect(server.requests).toHaveLength(2));

    handle.stop();
    expect(doc.listeners.has("visibilitychange")).toBe(false);
    expect(win.listeners.has("focus")).toBe(false);
  });

  it("fetches a live record missing from the active list (job-missed-terminal-404)", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    server.route("/jobs/job_live", () => ({
      body: { job: fakeJobView({ id: "job_live", state: "done", phase: "done" }) },
    }));
    const jobs = createJobStore();
    jobs.mergeSnapshot([fakeJobView({ id: "job_live", state: "running" })]);
    const handle = startJobPolling({ chatId: 1, jobs });
    await handle.pollNow();
    expect(jobs.getState().byId.job_live?.phase).toBe("done");
    expect(server.requests.map((request) => request.path)).toContain("/jobs/job_live");
    handle.stop();
  });

  it("does not write a queue position from a single-job fetch", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    server.route("/jobs/job_live", () => ({
      body: {
        job: fakeJobView({
          id: "job_live",
          state: "queued",
          phase: "queued",
          queue_position: 5,
        }),
      },
    }));
    const jobs = createJobStore();
    jobs.mergeSnapshot([fakeJobView({ id: "job_live", state: "running" })]);
    const handle = startJobPolling({ chatId: 1, jobs });
    await handle.pollNow();
    const record = jobs.getState().byId.job_live;
    expect(record?.phase).toBe("queued");
    expect(record?.queuePosition).toBeUndefined();
    handle.stop();
  });

  it("closes a 404 terminal as done/unconfirmed without onError", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    const onError = vi.fn();
    const jobs = createJobStore();
    jobs.mergeSnapshot([fakeJobView({ id: "job_gone", state: "running" })]);
    const handle = startJobPolling({ chatId: 1, jobs, onError });
    await handle.pollNow();
    const record = jobs.getState().byId.job_gone;
    expect(record?.phase).toBe("done");
    expect(record?.phaseLabel).toBe("unconfirmed");
    expect(onError).not.toHaveBeenCalled();
    expect(server.requests.map((request) => request.path)).toContain("/jobs/job_gone");
    handle.stop();
  });

  it("never fetches a client-only attempt record", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    const jobs = createJobStore();
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply" });
    const handle = startJobPolling({ chatId: 1, jobs });
    await handle.pollNow();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.path).toBe("/chats/1/jobs");
    handle.stop();
  });

  it("starts nothing for a null chat", async () => {
    const server = stubServer();
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: null, jobs });
    await handle.pollNow();
    expect(server.requests).toHaveLength(0);
    handle.stop();
  });

  it("clears the interval on stop", async () => {
    vi.useFakeTimers();
    const server = stubServer();
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs, isPanelOpen: () => true });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(server.requests).toHaveLength(1);

    handle.stop();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(server.requests).toHaveLength(1);
  });
});
