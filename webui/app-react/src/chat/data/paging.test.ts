// Turn paging (ui-chat-stream.md 6.4): pages append to the infinite cache,
// the scan stops on the first page that holds the opener, an exhausted scan
// reports false, and concurrent requests share one scan.

import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTurnPager } from "./paging";
import type { TurnPages } from "./paging";
import { chatKeys } from "./keys";
import type { TurnWindowPage } from "./wire";
import { createFakeChatServer, fakeSessionRow } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";

const PAGES: Record<string, TurnWindowPage> = {
  first: {
    turns: [9, 8, 7].map((id) => fakeSessionRow(id, id * 100, `t${id}`)),
    has_more: true,
    next_before: 700,
  },
  "700": {
    turns: [6, 5, 4].map((id) => fakeSessionRow(id, id * 100, `t${id}`)),
    has_more: true,
    next_before: 400,
  },
  "400": {
    turns: [3, 2, 1].map((id) => fakeSessionRow(id, id * 100, `t${id}`)),
    has_more: false,
    next_before: 0,
  },
};

let server: FakeChatServer;
let queryClient: QueryClient;

beforeEach(() => {
  server = createFakeChatServer();
  server.route("/chats/1/turns", (request) => {
    const before = new URLSearchParams(request.search).get("before");
    return { body: PAGES[before ?? "first"] };
  });
  vi.stubGlobal("fetch", server.fetch);
  queryClient = new QueryClient();
});

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

function turnRequests(): number {
  return server.requests.filter((request) => request.path === "/chats/1/turns").length;
}

describe("createTurnPager", () => {
  it("loads pages until the target opener is found", async () => {
    const pager = createTurnPager({ queryClient, chatId: 1 });
    await expect(pager.requestTurn("turn:6")).resolves.toBe(true);

    expect(turnRequests()).toBe(2);
    const data = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(data?.pages).toHaveLength(2);
    expect(data?.pages[0].turns.map((turn) => turn.id)).toEqual([9, 8, 7]);
    expect(data?.pages[1].turns.map((turn) => turn.id)).toEqual([6, 5, 4]);
  });

  it("returns false when every page is exhausted", async () => {
    const pager = createTurnPager({ queryClient, chatId: 1 });
    await expect(pager.requestTurn("turn:99")).resolves.toBe(false);
    expect(turnRequests()).toBe(3);
    const data = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(data?.pages).toHaveLength(3);
  });

  it("returns false for a key that is not a turn, without fetching", async () => {
    const pager = createTurnPager({ queryClient, chatId: 1 });
    await expect(pager.requestTurn("orphan")).resolves.toBe(false);
    await expect(pager.requestTurn("turn:not-a-number")).resolves.toBe(false);
    expect(turnRequests()).toBe(0);
  });

  it("answers from the cache when the opener is already loaded", async () => {
    queryClient.setQueryData<TurnPages>(chatKeys.turns(1), {
      pages: [PAGES.first],
      pageParams: [undefined],
    });
    const pager = createTurnPager({ queryClient, chatId: 1 });
    await expect(pager.requestTurn("turn:7")).resolves.toBe(true);
    expect(turnRequests()).toBe(0);
  });

  it("dedupes a concurrent request for the same turn", async () => {
    const pager = createTurnPager({ queryClient, chatId: 1 });
    const results = await Promise.all([
      pager.requestTurn("turn:6"),
      pager.requestTurn("turn:6"),
      pager.requestTurn("turn:6"),
    ]);
    expect(results).toEqual([true, true, true]);
    expect(turnRequests()).toBe(2);
  });

  it("appends without replacing when a later scan loads more pages", async () => {
    const pager = createTurnPager({ queryClient, chatId: 1 });
    await pager.requestTurn("turn:6");
    await pager.requestTurn("turn:2");
    const data = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(data?.pages.map((page) => page.turns[0].id)).toEqual([9, 6, 3]);
  });
});
