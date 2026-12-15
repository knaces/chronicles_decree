// Turn paging (ui-chat-stream.md 6.4): pages append to the infinite cache,
// the scan stops on the first page that holds the opener, an exhausted scan
// reports false, and concurrent requests share one scan. Image paging
// (ui-remaining-surfaces.md 13 P5.3b) reuses the shape: the cursor is only sent
// when defined, the flatten keeps one copy per id, and `has_more` ends the scan.

import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTurnPager,
  fetchImagePage,
  flattenImages,
  mergeTurnHistory,
  nextImagePageParam,
} from "./paging";
import type { ImagePages, TurnPages } from "./paging";
import { chatKeys } from "./keys";
import type { ChatImage, ImagesWindow, TurnWindowPage } from "./wire";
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

describe("mergeTurnHistory", () => {
  function seed(): TurnPages {
    const data: TurnPages = { pages: [PAGES.first, PAGES["700"]], pageParams: [undefined, 700] };
    queryClient.setQueryData<TurnPages>(chatKeys.turns(1), data);
    return data;
  }

  it("replaces a known row by id and keeps the cursor fields", () => {
    const data = seed();
    const edited = fakeSessionRow(8, 800, "edited t8");
    mergeTurnHistory(queryClient, 1, [edited]);

    const merged = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    // Structural sharing owns the stored copy, so the merged row is compared by
    // value: the snapshot row replaced the page's row of the same id.
    expect(merged?.pages[0].turns.find((row) => row.id === 8)).toEqual(edited);
    expect(merged?.pages[0].turns.map((row) => row.id)).toEqual([9, 8, 7]);
    expect(merged?.pages[0].has_more).toBe(data.pages[0].has_more);
    expect(merged?.pages[0].next_before).toBe(data.pages[0].next_before);
    expect(merged?.pageParams).toEqual([undefined, 700]);
    expect(merged?.pages[1]).toBe(data.pages[1]);
  });

  it("appends a row no page holds to page 0 and re-sorts newest first", () => {
    seed();
    const fresh = fakeSessionRow(10, 1000, "t10");
    mergeTurnHistory(queryClient, 1, [fresh]);

    const merged = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(merged?.pages[0].turns.map((row) => row.id)).toEqual([10, 9, 8, 7]);
    expect(merged?.pages[1].turns.map((row) => row.id)).toEqual([6, 5, 4]);
    expect(merged?.pages).toHaveLength(2);
  });

  it("dedupes a snapshot row repeated across pages", () => {
    const shared = fakeSessionRow(7, 700, "t7 shared");
    const data: TurnPages = {
      pages: [
        { turns: [fakeSessionRow(9, 900, "t9"), shared], has_more: true, next_before: 700 },
        { turns: [shared, fakeSessionRow(6, 600, "t6")], has_more: false, next_before: 0 },
      ],
      pageParams: [undefined, 700],
    };
    queryClient.setQueryData<TurnPages>(chatKeys.turns(1), data);
    const edited = fakeSessionRow(7, 700, "t7 edited");
    mergeTurnHistory(queryClient, 1, [edited]);

    const merged = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(merged?.pages[0].turns.map((row) => row.id)).toEqual([9, 7]);
    expect(merged?.pages[1].turns.map((row) => row.id)).toEqual([7, 6]);
    expect(merged?.pages[1].turns[0]).toEqual(edited);
  });

  it("returns the identical data when nothing changes or no pages exist", () => {
    const data = seed();
    mergeTurnHistory(queryClient, 1, [data.pages[0].turns[0]]);
    expect(queryClient.getQueryData<TurnPages>(chatKeys.turns(1))).toBe(data);

    queryClient.removeQueries({ queryKey: chatKeys.turns(1) });
    mergeTurnHistory(queryClient, 1, [fakeSessionRow(10, 1000, "t10")]);
    expect(queryClient.getQueryData<TurnPages>(chatKeys.turns(1))).toBeUndefined();
  });
});

function fakeImage(id: number, position: number): ChatImage {
  return {
    id,
    position,
    url: `/chats/1/images/${id}`,
    ts: 1,
    member: 0,
    status: "ready",
    origin: "manual",
    created_at: 1,
    updated_at: 1,
  };
}

const IMAGE_PAGES: Record<string, ImagesWindow> = {
  first: { images: [fakeImage(9, 900), fakeImage(8, 800)], has_more: true, next_before: 800 },
  "800": { images: [fakeImage(7, 800), fakeImage(6, 600)], has_more: false, next_before: 0 },
};

function imageRequests(): string[] {
  return server.requests
    .filter((request) => request.path === "/chats/1/images")
    .map((request) => request.search);
}

describe("image paging", () => {
  beforeEach(() => {
    server.route("/chats/1/images", (request) => {
      const before = new URLSearchParams(request.search).get("before");
      return { body: IMAGE_PAGES[before ?? "first"] };
    });
  });

  it("asks for the page size and only sends the cursor when it is defined", async () => {
    const newest = await fetchImagePage(1);
    expect(newest).toEqual(IMAGE_PAGES.first);
    await fetchImagePage(1, 800);

    // The server defaults to 100 and caps at 200: the client names it explicitly
    // and never appends `&before` for the first page.
    expect(imageRequests()).toEqual(["?limit=100", "?limit=100&before=800"]);
  });

  it("continues only while the page reports more", () => {
    expect(nextImagePageParam(IMAGE_PAGES.first)).toBe(800);
    expect(nextImagePageParam(IMAGE_PAGES["800"])).toBeUndefined();
  });

  it("flattens every page once per id, first page first", () => {
    const overlap = fakeImage(8, 800);
    const data: ImagePages = {
      pages: [
        IMAGE_PAGES.first,
        // A refetched window can repeat a boundary row; the first copy wins.
        { images: [overlap, fakeImage(5, 500)], has_more: false, next_before: 0 },
      ],
      pageParams: [undefined, 800],
    };

    expect(flattenImages(data).map((image) => image.id)).toEqual([9, 8, 5]);
    expect(flattenImages(data)[1]).toBe(IMAGE_PAGES.first.images[1]);
  });

  it("flattens no data to an empty list", () => {
    expect(flattenImages(undefined)).toEqual([]);
  });
});
