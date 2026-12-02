import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({ chats: { get: vi.fn() } }));

vi.mock("../api/client", () => ({ api: apiMock }));

import { mergeImages, mergeTurns, store } from "./store";
import type { ChatInfo, ChatTurn, ImageView } from "../api/types";

function turn(id: number, position: number): ChatTurn {
  return {
    id,
    ts: 0,
    role: "user",
    member: 0,
    text: `turn ${id}`,
    position,
    compressed: false,
  };
}

function image(id: number, position: number): ImageView {
  return {
    id,
    url: "",
    ts: 0,
    position,
    member: 0,
    status: "ready",
    origin: "manual",
    created_at: 0,
    updated_at: 0,
  };
}

describe("pull-window merge", () => {
  it("merges older turns by id without duplicates", () => {
    const merged = mergeTurns([turn(3, 3000), turn(4, 4000)], [turn(1, 1000), turn(2, 2000), turn(3, 3000)]);
    expect(merged.map((t) => t.id)).toEqual([1, 2, 3, 4]);
  });

  it("merges older images by id in display order", () => {
    const merged = mergeImages([image(3, 3000)], [image(1, 1000), image(2, 2000), image(3, 3000)]);
    expect(merged.map((i) => i.id)).toEqual([1, 2, 3]);
  });
});

describe("optimistic user post", () => {
  it("appends a local user turn after the current tail", () => {
    store.turns = [turn(1, 1000)];
    store.addOptimisticTurn("  hello  ");
    expect(store.turns).toHaveLength(2);
    const added = store.turns[1];
    expect(added.role).toBe("user");
    expect(added.text).toBe("hello");
    expect(added.position).toBe(2000);
    expect(added.id).toBeLessThan(0);
    store.turns = [];
  });

  it("ignores blank prompts", () => {
    store.turns = [];
    store.addOptimisticTurn("   ");
    expect(store.turns).toHaveLength(0);
  });
});

describe("party job attribution", () => {
  it("ignores the user row and keeps NPC jobs", () => {
    store.resetPartyJobs();
    store.setPartyJob({ member: 0, name: "You", state: "generating", text: "grouped" });
    expect(store.partyJobs[0]).toBeUndefined();
    expect(store.partyOrder).toEqual([]);
    store.setPartyJob({ member: 2, name: "Mira", state: "generating", text: "hi" });
    expect(store.partyJobs[2].name).toBe("Mira");
    expect(store.partyOrder).toEqual([2]);
    store.resetPartyJobs();
  });
});

function chatInfo(overrides: Partial<ChatInfo> = {}): ChatInfo {
  return {
    id: 7,
    universe: "Testverse",
    created_at: 0,
    last_activity: 0,
    turns: 0,
    ...overrides,
  };
}

describe("refreshChatSettings", () => {
  beforeEach(() => {
    apiMock.chats.get.mockReset();
    store.chatInfo = null;
    store.partySettings = null;
  });

  it("returns and caches the loaded session metadata", async () => {
    const info = chatInfo();
    apiMock.chats.get.mockResolvedValue(info);
    store.activeChatId = 7;

    const loaded = await store.refreshChatSettings();

    expect(apiMock.chats.get).toHaveBeenCalledWith(7);
    expect(loaded).toBe(info);
    expect(store.chatInfo).toBe(info);
    store.clearChat();
  });

  it("returns null without a request when no chat is active", async () => {
    store.activeChatId = null;

    await expect(store.refreshChatSettings()).resolves.toBeNull();
    expect(apiMock.chats.get).not.toHaveBeenCalled();
  });

  it("drops a stale response after the view moved on", async () => {
    let resolve!: (info: ChatInfo) => void;
    apiMock.chats.get.mockReturnValue(new Promise<ChatInfo>((done) => (resolve = done)));
    store.activeChatId = 7;
    const pending = store.refreshChatSettings();

    store.activeChatId = 8;
    resolve(chatInfo());

    await expect(pending).resolves.toBeNull();
    expect(store.chatInfo).toBeNull();
    store.clearChat();
  });
});
