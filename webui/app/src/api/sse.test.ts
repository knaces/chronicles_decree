import { describe, expect, it } from "vitest";
import { parseFrame } from "../api/sse";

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