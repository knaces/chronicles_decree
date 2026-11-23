import { beforeEach, describe, expect, it, vi } from "vitest";

const syncMock = vi.hoisted(() => {
  const handlers = new Set<(message: unknown) => void>();
  return {
    handlers,
    post: vi.fn(),
    on: vi.fn((handler: (message: unknown) => void) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    }),
  };
});

vi.mock("./sync", () => ({
  sync: { post: syncMock.post, on: syncMock.on },
}));

import {
  changeVersion,
  isLocalChange,
  publishChange,
  subscribeChange,
  type DataChange,
} from "./changes";

function deliver(change: Partial<DataChange>): void {
  for (const handler of syncMock.handlers) {
    handler({ type: "DATA_CHANGED", payload: change });
  }
}

beforeEach(() => {
  syncMock.post.mockClear();
});

describe("data change bus", () => {
  it("notifies local subscribers and broadcasts the domain", () => {
    const seen: DataChange[] = [];
    const off = subscribeChange("lorebook", (change) => seen.push(change));
    const before = changeVersion("lorebook");

    publishChange("lorebook", { scope: "chat", target: 4 });

    expect(seen).toHaveLength(1);
    expect(seen[0].domain).toBe("lorebook");
    expect(seen[0].detail).toEqual({ scope: "chat", target: 4 });
    expect(isLocalChange(seen[0])).toBe(true);
    expect(changeVersion("lorebook")).toBe(before + 1);
    expect(syncMock.post).toHaveBeenCalledWith({
      type: "DATA_CHANGED",
      payload: expect.objectContaining({ domain: "lorebook" }),
    });
    off();
    publishChange("lorebook");
    expect(seen).toHaveLength(1);
  });

  it("skips local echoes for remote-only subscribers but accepts other windows", () => {
    const seen: DataChange[] = [];
    const off = subscribeChange("chat-settings", (change) => seen.push(change), {
      remoteOnly: true,
    });

    publishChange("chat-settings", { chatId: 2 });
    expect(seen).toHaveLength(0);

    deliver({ domain: "chat-settings", detail: { chatId: 2 }, source: "other-window" });
    expect(seen).toHaveLength(1);
    expect(seen[0].detail?.chatId).toBe(2);
    off();
  });

  it("delivers a channel message for any subscribed domain and ignores unknown domains", () => {
    const seen: string[] = [];
    const off = subscribeChange(["universes", "characters"], (change) => seen.push(change.domain));

    deliver({ domain: "universes", source: "other-window" });
    deliver({ domain: "characters", source: "other-window" });
    deliver({ domain: "quick-replies", source: "other-window" });
    deliver({ source: "other-window" });

    expect(seen).toEqual(["universes", "characters"]);
    off();
  });

  it("isolates a failing subscriber from the rest", () => {
    const seen: string[] = [];
    const offBad = subscribeChange("promptbook", () => {
      throw new Error("boom");
    });
    const offGood = subscribeChange("promptbook", (change) => seen.push(change.domain));

    expect(() => publishChange("promptbook")).not.toThrow();
    expect(seen).toEqual(["promptbook"]);
    offBad();
    offGood();
  });
});
