// Server settings channel (ui-editor-shell.md 9.2.3): GET/PUT /system, the three
// editable leaves, string port normalized to a number, unconditional token.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createSystemChannel, readSystem } from "./system";

interface FetchCall {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(handler: (call: FetchCall) => unknown): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const call: FetchCall = {
      url,
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(init.body),
    };
    calls.push(call);
    const body = handler(call);
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readSystem", () => {
  it("normalizes a string port and ignores unknown fields", () => {
    expect(
      readSystem({ auth_mode: "multi", listen: "127.0.0.1", port: "8080", version: "x" }),
    ).toEqual({ auth_mode: "multi", listen: "127.0.0.1", port: 8080 });
    expect(readSystem(null)).toEqual({ auth_mode: "", listen: "", port: 0 });
  });
});

describe("createSystemChannel", () => {
  it("loads, PUTs the three leaves, and re-reads the echo", async () => {
    const calls = stubFetch((call) =>
      call.method === "PUT"
        ? { restart_required: true }
        : { auth_mode: "multi", listen: "0.0.0.0", port: "9000" },
    );
    const channel = createSystemChannel();

    const loaded = await channel.load();
    expect(loaded).toEqual({
      value: { auth_mode: "multi", listen: "0.0.0.0", port: 9000 },
      token: "",
    });

    const echo = await channel.writer(
      { auth_mode: "single", listen: "127.0.0.1", port: 9000 },
      "",
      { overwrite: false },
    );
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.url).toBe("/system");
    expect(put?.body).toEqual({
      auth_mode: "single",
      listen: "127.0.0.1",
      port: 9000,
    });
    expect(echo.value).toEqual({ auth_mode: "multi", listen: "0.0.0.0", port: 9000 });
    expect(echo.token).toBe("");
  });
});
