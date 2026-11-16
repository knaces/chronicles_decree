// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { getClientIPHint, setClientIPHint } from "./client-address";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  },
});

describe("client address hint", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("stores and clears a manual hint", () => {
    setClientIPHint(" 192.168.1.42 ");
    expect(getClientIPHint()).toBe("192.168.1.42");
    setClientIPHint("");
    expect(getClientIPHint()).toBe("");
  });
});
