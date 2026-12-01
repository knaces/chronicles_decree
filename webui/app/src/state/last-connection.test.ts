// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lastChatConnection, rememberChatConnection } from "./last-connection";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    clear: () => values.clear(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("last chat connection", () => {
  it("returns 0 when unset", () => {
    expect(lastChatConnection()).toBe(0);
  });

  it("remembers a positive id and ignores invalid values", () => {
    rememberChatConnection("7");
    expect(lastChatConnection()).toBe(7);
    rememberChatConnection(0);
    rememberChatConnection("");
    expect(lastChatConnection()).toBe(7);
  });
});
