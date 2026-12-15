// job-polling: shell-level 5 s poll, focus/visibility refresh, and the
// missed-terminal fallback (ui-composer-jobs.md C-12, 4.1; section 11
// Phase 1 row `job-missed-terminal-404`; Phase 3 rows
// `job-missed-terminal-404` toast silence and `job-reload-terminal-id-reuse`).

import { afterEach, describe, expect, it, vi } from "vitest";
import { notifications } from "@mantine/notifications";
import { createFakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { createJobStore } from "./job-store";
import { refreshActiveJobs, startJobPolling } from "./job-polling";
import { selectTransport } from "./job-selectors";
import { syncJobToasts } from "./job-toasts";

vi.mock("@mantine/notifications", () => ({
  notifications: { show: vi.fn(), hide: vi.fn() },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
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

  it("fetches a live record missing from the active list", async () => {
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

  it("job-missed-terminal-404 closes as done/unconfirmed with no success toast", async () => {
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
    expect(selectTransport(jobs.getState()).error).toBeNull();
    expect(server.requests.map((request) => request.path)).toContain("/jobs/job_gone");

    // End-to-end: the toast pass over the same store stays silent.
    syncJobToasts(
      jobs.getState(),
      { dockExpanded: false, documentVisible: true, windowFocused: true },
      new Set(),
    );
    expect(notifications.show).not.toHaveBeenCalled();
    handle.stop();
  });

  it("job-reload-terminal-id-reuse", () => {
    // After a reload the document store knows no ids; the stream's snapshot
    // frame is the only evidence of a job that finished while the page was
    // gone. It must land as one record in that server terminal state.
    const jobs = createJobStore();
    const view = fakeJobView({ id: "job_reused", state: "done", phase: "done" });
    jobs.applyFrame("snapshot", { snapshot: { job: view } });
    let state = jobs.getState();
    expect(state.order).toEqual(["job_reused"]);
    expect(state.byId.job_reused?.phase).toBe("done");

    // A repeat frame for the same id merges in place: exactly one record.
    jobs.applyFrame("snapshot", { snapshot: { job: view } });
    state = jobs.getState();
    expect(state.order).toEqual(["job_reused"]);
    expect(Object.keys(state.byId)).toEqual(["job_reused"]);
    expect(state.byId.job_reused?.phase).toBe("done");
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

  it("records the error message on a failed poll and clears it on success", async () => {
    const server = stubServer();
    let fail = true;
    server.route("/chats/1/jobs", () =>
      fail
        ? { status: 500, body: { error: "engine down" } }
        : { body: { jobs: [] } },
    );
    const onError = vi.fn();
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs, onError });
    await handle.pollNow();
    expect(selectTransport(jobs.getState())).toEqual({
      online: true,
      error: "engine down",
      loading: false,
    });
    expect(onError).toHaveBeenCalledTimes(1);

    fail = false;
    await handle.pollNow();
    expect(selectTransport(jobs.getState())).toEqual({
      online: true,
      error: null,
      loading: false,
    });
    handle.stop();
  });

  it("records a thrown network error message", async () => {
    const server = stubServer();
    server.route("/chats/1/jobs", () => {
      throw new Error("socket closed");
    });
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs });
    await handle.pollNow();
    expect(selectTransport(jobs.getState()).error).toBe("socket closed");
    handle.stop();
  });

  it("marks loading true while the active list request is in flight", async () => {
    const server = stubServer();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/1/jobs", async () => {
      await gate;
      return { body: { jobs: [] } };
    });
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs });
    const poll = handle.pollNow();
    expect(selectTransport(jobs.getState()).loading).toBe(true);
    release();
    await poll;
    expect(selectTransport(jobs.getState()).loading).toBe(false);
    handle.stop();
  });

  it("retries through the active poller seam without creating a second poller", async () => {
    const server = stubServer();
    let fail = true;
    server.route("/chats/1/jobs", () =>
      fail ? { status: 503, body: { error: "busy" } } : { body: { jobs: [] } },
    );
    const jobs = createJobStore();
    const handle = startJobPolling({ chatId: 1, jobs });
    await handle.pollNow();
    expect(selectTransport(jobs.getState()).error).toBe("busy");
    const before = server.requests.length;

    fail = false;
    await refreshActiveJobs();
    expect(server.requests.length).toBe(before + 1);
    expect(selectTransport(jobs.getState()).error).toBeNull();

    handle.stop();
    await refreshActiveJobs();
    expect(server.requests.length).toBe(before + 1);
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
