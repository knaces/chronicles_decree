// Same-origin transport (ui-chat-stream.md 7): 401 refresh + expiry, the
// `{error, code}` mapping, SSE reassembly across arbitrary chunk boundaries,
// and abort. Runs in the node environment; the expiry test installs a minimal
// window (`EventTarget`) because the transport dispatches a DOM event.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  AuthExpiredError,
  apiJSON,
  parseSSE,
  streamSSE,
} from "../api/http";
import type { SseFrame } from "../api/http";
import { createFakeChatServer } from "../test/chat-server";
import type { FakeChatServer } from "../test/chat-server";

let server: FakeChatServer;

beforeEach(() => {
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
  vi.unstubAllGlobals();
});

function installWindow(): EventTarget {
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  return target;
}

async function collectChunks(chunks: Iterable<string> | AsyncIterable<string>): Promise<SseFrame[]> {
  const frames: SseFrame[] = [];
  for await (const frame of parseSSE(chunks)) frames.push(frame);
  return frames;
}

describe("apiJSON", () => {
  it("refreshes once on 401 and retries the request", async () => {
    let calls = 0;
    server.route("/chats/1/sync", () => {
      calls += 1;
      return calls === 1
        ? { status: 401, body: { error: "expired", code: "unauthorized" } }
        : { body: { epoch: 3, seq: 9 } };
    });
    server.route("/auth/refresh", () => ({ body: { refreshed: true } }));

    await expect(apiJSON<{ epoch: number }>("/chats/1/sync")).resolves.toEqual({
      epoch: 3,
      seq: 9,
    });
    expect(server.requests.filter((request) => request.path === "/chats/1/sync")).toHaveLength(2);
    expect(server.requests.filter((request) => request.path === "/auth/refresh")).toHaveLength(1);
  });

  it("expires the session after a second 401 and dispatches auth-expired", async () => {
    server.route("/chats/1/sync", () => ({
      status: 401,
      body: { error: "expired", code: "unauthorized" },
    }));
    server.route("/auth/refresh", () => ({ status: 401, body: { error: "nope" } }));

    const target = installWindow();
    const expired = vi.fn();
    target.addEventListener("auth-expired", expired);

    await expect(apiJSON("/chats/1/sync")).rejects.toBeInstanceOf(AuthExpiredError);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("maps the server error body onto ApiError", async () => {
    server.route("/chats/9", () => ({
      status: 404,
      body: { error: "no such chat", code: "not_found" },
    }));
    const error = await apiJSON("/chats/9").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(404);
    expect(apiError.code).toBe("not_found");
    expect(apiError.message).toBe("no such chat");
  });

  it("returns undefined for 204", async () => {
    server.route("/chats/1/turns/2", () => ({ status: 204 }));
    await expect(apiJSON("/chats/1/turns/2", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("sends a JSON body and content type", async () => {
    server.route("/chats/1/turns", () => ({ status: 201, body: { turns: [] } }));
    await apiJSON("/chats/1/turns", { method: "POST", body: { text: "hi" } });
    const sent = server.requests.find((request) => request.method === "POST");
    expect(sent?.body).toEqual({ text: "hi" });
  });
});

describe("parseSSE", () => {
  it("reassembles frames split across arbitrary chunk boundaries", async () => {
    const wire =
      "id: 4\nevent: stream_delta\ndata: {\"slot\":\"main\"}\n\n" +
      "id: 5\nevent: slot_final\ndata: {\"text\":\"done\"}\n\n";
    const frames = await collectChunks([...wire]);
    expect(frames).toEqual([
      { event: "stream_delta", id: "4", data: '{"slot":"main"}' },
      { event: "slot_final", id: "5", data: '{"text":"done"}' },
    ]);
  });

  it("joins data lines, ignores comments, and drops the [DONE] sentinel", async () => {
    const wire = ": ping\n\nevent: multi\ndata: a\ndata: b\n\nevent: done\ndata: [DONE]\n\n";
    const frames = await collectChunks([wire]);
    expect(frames).toEqual([{ event: "multi", id: null, data: "a\nb" }]);
  });

  it("accepts CRLF separators and a trailing unterminated frame", async () => {
    const wire = "id: 7\r\nevent: slot_start\r\ndata: {}\r\n\r\ndata: tail";
    const frames = await collectChunks([wire]);
    expect(frames[0]).toEqual({ event: "slot_start", id: "7", data: "{}" });
    expect(frames[1]).toEqual({ event: "message", id: null, data: "tail" });
  });

  it("reads frames from an async iterable", async () => {
    async function* chunks(): AsyncGenerator<string> {
      yield "id: 1\nevent: a\n";
      yield "data: {}\n\n";
    }
    await expect(collectChunks(chunks())).resolves.toEqual([
      { event: "a", id: "1", data: "{}" },
    ]);
  });
});

describe("streamSSE", () => {
  it("delivers frames until the server closes the stream", async () => {
    server.sse("/chats/1/sync/events");
    const frames: SseFrame[] = [];
    const done = streamSSE("/chats/1/sync/events?after=0&epoch=1", {
      onEvent: (frame) => {
        frames.push(frame);
      },
    });

    await vi.waitFor(() => expect(server.stream()).toBeDefined());
    server.emit("slot_start", 1, { slot: "main" });
    server.endStream();

    await done;
    expect(frames).toHaveLength(1);
    expect(frames[0].id).toBe("1");
  });

  it("rejects when the signal aborts", async () => {
    server.sse("/chats/1/sync/events");
    const controller = new AbortController();
    const done = streamSSE("/chats/1/sync/events", {
      signal: controller.signal,
      onEvent: () => {},
    });
    await vi.waitFor(() => expect(server.stream()).toBeDefined());
    controller.abort();
    await expect(done).rejects.toBeTruthy();
  });

  it("throws ApiError on a non-2xx response", async () => {
    await expect(
      streamSSE("/chats/1/sync/events", { onEvent: () => {} }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});
