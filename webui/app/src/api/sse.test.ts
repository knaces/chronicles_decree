import { afterEach, describe, expect, it, vi } from "vitest";
import { parseFrame, streamReply } from "../api/sse";
import { captureJobs, clearCaptures } from "../state/capture";

afterEach(() => {
  clearCaptures();
  vi.unstubAllGlobals();
});

describe("parseFrame", () => {
  it("parses id/event/data", () => {
    const ev = parseFrame("id: 7\nevent: delta\ndata: {\"text\":\"hi\"}");
    expect(ev).toEqual({ id: 7, event: "delta", data: '{"text":"hi"}' });
  });

  it("joins multiple data lines", () => {
    const ev = parseFrame("event: delta\ndata: line1\ndata: line2");
    expect(ev?.data).toBe("line1\nline2");
  });

  it("ignores comments and empty frames", () => {
    expect(parseFrame(": keepalive")).toBeNull();
  });

  it("defaults event to message", () => {
    const ev = parseFrame("data: x");
    expect(ev?.event).toBe("message");
  });
});

describe("job capture", () => {
  it("records the request body and stream lifecycle", async () => {
    const frames = [
      'id: 1\nevent: queued\ndata: {"job":{"id":"job_1","state":"queued"}}\n\n',
      "id: 2\nevent: start\ndata: {}\n\n",
      'id: 3\nevent: delta\ndata: {"text":"Hi"}\n\n',
      'id: 4\nevent: done\ndata: {"text":"Hi"}\n\n',
      'id: 5\nevent: job_done\ndata: {"job":{"id":"job_1"}}\n\n',
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        controller.close();
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ job: { id: "job_1", state: "queued" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const handlers = {
      onQueued: vi.fn(),
      onStart: vi.fn(),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onJobDone: vi.fn(),
    };

    await streamReply(7, "reply", "hello", handlers);

    const job = captureJobs()[0];
    expect(job.kind).toBe("reply");
    expect(job.jobId).toBe("job_1");
    expect(job.request).toEqual({ text: "hello", request_id: expect.any(String) });
    expect(job.state).toBe("done");
    expect(job.streams[0].text).toBe("Hi");
    expect(job.events.map((event) => event.event)).toContain("start");
    expect(job.events.map((event) => event.event)).toContain("job_done");
    expect(handlers.onDelta).toHaveBeenCalledWith("Hi", 0);
  });
});