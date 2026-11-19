import { describe, expect, it } from "vitest";
import { unwrapError } from "./client";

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
