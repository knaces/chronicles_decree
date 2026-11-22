import { afterEach, describe, expect, it, vi } from "vitest";
import { api, unwrapError } from "./client";

function errorResponse(body: string, status = 400): Response {
  return new Response(body, { status, headers: { "Content-Type": "application/json" } });
}

describe("unwrapError", () => {
  it("reads the server message and machine code", async () => {
    const res = errorResponse(JSON.stringify({ error: "bad turn", code: "validation" }));
    await expect(unwrapError(res, "fallback")).resolves.toEqual({
      message: "bad turn",
      code: "validation",
    });
  });

  it("keeps the fallback for non-JSON bodies", async () => {
    const res = new Response("<html>gateway</html>", { status: 502 });
    await expect(unwrapError(res, "request: 502")).resolves.toEqual({
      message: "request: 502",
      code: undefined,
    });
  });

  it("keeps the fallback when the body has no error field", async () => {
    const res = errorResponse(JSON.stringify({ code: "internal" }), 500);
    await expect(unwrapError(res, "request: 500")).resolves.toEqual({
      message: "request: 500",
      code: "internal",
    });
  });
});

describe("request refresh retry", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rotates the session once and retries the original request", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path === "/auth/refresh") return new Response(null, { status: 204 });
      const attempts = calls.filter((call) => call === "GET /user").length;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: "expired", code: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ name: "User" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.user.get()).resolves.toEqual({ name: "User" });
    expect(calls).toEqual(["GET /user", "POST /auth/refresh", "GET /user"]);
  });
});
