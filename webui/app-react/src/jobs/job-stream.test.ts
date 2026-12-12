// job-stream: per-job SSE subscribe/resume/backoff (ui-composer-jobs.md
// 5.9.1, 4.1; section 11 Phase 1 transport rows).

import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { createJobStore } from "./job-store";
import { connectJobStream, startJobStreams } from "./job-stream";
import type { JobStreamOptions, JobStreamStatus } from "./job-stream";

afterEach(() => {
  vi.unstubAllGlobals();
});

function recordingSleep(): { delays: number[]; sleep: (ms: number) => Promise<void> } {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

interface Frame {
  event: string;
  data: unknown;
  id: number | null;
}

describe("connectJobStream", () => {
  it("resumes by after, backs off 500/1000/2000, resets on a frame, and stops at job_done", async () => {
    const server = createFakeChatServer();
    server.sse("/chats/1/jobs/job_a/events");
    vi.stubGlobal("fetch", server.fetch);
    const frames: Frame[] = [];
    const statuses: JobStreamStatus[] = [];
    const { delays, sleep } = recordingSleep();
    const handle = connectJobStream({
      chatId: 1,
      jobId: "job_a",
      onFrame: (event, data, id) => {
        frames.push({ event, data, id });
      },
      onStatus: (status) => {
        statuses.push(status);
      },
      sleep,
    });

    await vi.waitFor(() => expect(server.requests).toHaveLength(1));
    expect(server.requests[0]?.search).toBe("?after=0");
    expect(server.requests[0]?.method).toBe("GET");
    expect(statuses[0]).toBe("connecting");

    server.emit("start", 1, { job_id: "job_a" });
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0]).toEqual({ event: "start", data: { job_id: "job_a" }, id: 1 });
    await vi.waitFor(() => expect(statuses).toContain("live"));

    server.failStream(new Error("drop"));
    await vi.waitFor(() => expect(server.requests).toHaveLength(2));
    expect(server.requests[1]?.search).toBe("?after=1");
    expect(delays).toEqual([500]);

    server.failStream(new Error("drop"));
    await vi.waitFor(() => expect(server.requests).toHaveLength(3));
    expect(delays).toEqual([500, 1000]);

    server.failStream(new Error("drop"));
    await vi.waitFor(() => expect(server.requests).toHaveLength(4));
    expect(delays).toEqual([500, 1000, 2000]);

    // A frame on the fourth connection resets the backoff.
    server.emit("delta", 2, { job_id: "job_a", text: "hi" });
    await vi.waitFor(() => expect(frames).toHaveLength(2));
    server.failStream(new Error("drop"));
    await vi.waitFor(() => expect(server.requests).toHaveLength(5));
    expect(server.requests[4]?.search).toBe("?after=2");
    expect(delays).toEqual([500, 1000, 2000, 500]);

    // job_done ends the stream: no reconnect, status closed.
    server.emit("job_done", 9, { job_id: "job_a", job: fakeJobView({ id: "job_a", state: "done" }) });
    await vi.waitFor(() => expect(frames.at(-1)?.event).toBe("job_done"));
    await vi.waitFor(() => expect(statuses.at(-1)).toBe("closed"));
    expect(server.requests).toHaveLength(5);

    handle.close();
  });

  it("close() aborts the connection and never reconnects", async () => {
    const server = createFakeChatServer();
    server.sse("/chats/1/jobs/job_b/events");
    vi.stubGlobal("fetch", server.fetch);
    const frames: Frame[] = [];
    const statuses: JobStreamStatus[] = [];
    const { sleep } = recordingSleep();
    const handle = connectJobStream({
      chatId: 1,
      jobId: "job_b",
      onFrame: (event, data, id) => {
        frames.push({ event, data, id });
      },
      onStatus: (status) => {
        statuses.push(status);
      },
      sleep,
    });

    await vi.waitFor(() => expect(server.requests).toHaveLength(1));
    server.emit("start", 1, { job_id: "job_b" });
    await vi.waitFor(() => expect(frames).toHaveLength(1));

    handle.close();
    expect(statuses.at(-1)).toBe("closed");
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(server.requests).toHaveLength(1);
    handle.close();
  });

  it("stops reconnecting on a 404 without backoff", async () => {
    const server = createFakeChatServer();
    vi.stubGlobal("fetch", server.fetch);
    const statuses: JobStreamStatus[] = [];
    const { delays, sleep } = recordingSleep();
    const handle = connectJobStream({
      chatId: 1,
      jobId: "job_gone",
      onFrame: () => {},
      onStatus: (status) => {
        statuses.push(status);
      },
      sleep,
    });

    await vi.waitFor(() => expect(statuses.at(-1)).toBe("closed"));
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.path).toBe("/chats/1/jobs/job_gone/events");
    expect(delays).toEqual([]);
    handle.close();
  });
});

describe("startJobStreams", () => {
  it("opens one stream per live server-id record, forwards frames, and closes on job_done", () => {
    const jobs = createJobStore();
    jobs.mergeSnapshot([
      fakeJobView({ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }),
    ]);
    jobs.openAttempt({ requestId: "req-1", chatId: 1, kind: "reply", text: "draft" });
    jobs.mergeSnapshot([
      fakeJobView({ id: "job_entity", chat_id: 0, kind: "entity_image", state: "running" }),
    ]);

    const opened: JobStreamOptions[] = [];
    const closedIds: string[] = [];
    const handle = startJobStreams({
      jobs,
      connect: (options) => {
        opened.push(options);
        return {
          close(): void {
            closedIds.push(options.jobId);
          },
        };
      },
    });

    expect(opened.map((options) => options.jobId)).toEqual(["job_live"]);
    expect(opened[0]?.chatId).toBe(1);

    opened[0]?.onFrame("delta", { job_id: "job_live", text: "Hello" }, 1);
    expect(jobs.getState().byId.job_live?.liveText).toBe("Hello");

    jobs.applyFrame("job_done", {
      job_id: "job_live",
      job: fakeJobView({ id: "job_live", state: "done", phase: "done" }),
    });
    expect(closedIds).toEqual(["job_live"]);
    expect(opened).toHaveLength(1);

    handle.close();
    handle.close();
    jobs.mergeSnapshot([fakeJobView({ id: "job_next", chat_id: 1, state: "running" })]);
    expect(opened).toHaveLength(1);
  });
});
