// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseChatConnection, lastChatConnection, rememberChatConnection } from "./last-connection";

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

describe("new chat connection choice", () => {
  it("prefers an explicit pick, then the profile default, then the current value", () => {
    const available = [1, 2, 3];
    expect(
      chooseChatConnection({ available, current: 2, touched: true, profileDefault: 3 }),
    ).toBe(2);
    expect(chooseChatConnection({ available, current: 2, profileDefault: 3 })).toBe(3);
    expect(chooseChatConnection({ available, current: 2 })).toBe(2);
  });

  it("falls through deleted ids to a new, remembered, or first connection", () => {
    const available = [4, 5];
    expect(
      chooseChatConnection({ available, current: 9, profileDefault: 8, preferred: 5 }),
    ).toBe(5);
    expect(
      chooseChatConnection({ available, current: 9, remembered: 4 }),
    ).toBe(4);
    expect(chooseChatConnection({ available, current: 9 })).toBe(4);
    expect(chooseChatConnection({ available: [] })).toBe(0);
  });
});
