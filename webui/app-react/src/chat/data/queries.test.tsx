// @vitest-environment happy-dom
// Query hooks (ui-chat-stream.md 7): infinite page params come from
// `has_more`/`next_before`, the snapshot seeds the overlay once per epoch, and
// a sync gap invalidates the snapshot and the turn pages.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { peekChatOverlay, useChatOverlay, useChatTurnPages } from "./use-chat-queries";
import { chatKeys } from "./keys";
import type { TurnPages } from "./paging";
import type { TurnWindowPage } from "./wire";
import { createFakeChatServer, fakeSessionRow, fakeSnapshot } from "../../test/chat-server";
import type { FakeChatServer, FakeReply } from "../../test/chat-server";
import { TURNS_INVALIDATE_COALESCE_MS } from "./use-chat-sync";

const PAGES: Record<string, TurnWindowPage> = {
  first: {
    turns: [9, 8, 7].map((id) => fakeSessionRow(id, id * 100, `t${id}`)),
    has_more: true,
    next_before: 700,
  },
  "700": {
    turns: [6, 5, 4].map((id) => fakeSessionRow(id, id * 100, `t${id}`)),
    has_more: false,
    next_before: 0,
  },
};

let nextPage: (() => Promise<unknown>) | null = null;

function PagesProbe({ chatId }: { chatId: number }) {
  const pages = useChatTurnPages(chatId);
  nextPage = () => pages.fetchNextPage();
  return <span data-pages={pages.data?.pages.length ?? 0} />;
}

function OverlayProbe({ chatId }: { chatId: number }) {
  useChatOverlay(chatId);
  return <span data-overlay={chatId} />;
}

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    async render(next) {
      await act(async () => {
        root.render(next);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

/** Waits for a query-driven update inside `act`, so React flushes it. */
async function waitFor(check: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(check);
  });
}

let server: FakeChatServer;
let queryClient: QueryClient;

beforeEach(() => {
  nextPage = null;
  server = createFakeChatServer();
  server.route("/chats/1/turns", (request) => {
    const before = new URLSearchParams(request.search).get("before");
    return { body: PAGES[before ?? "first"] };
  });
  vi.stubGlobal("fetch", server.fetch);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("useChatTurnPages", () => {
  it("reads the next page param from has_more/next_before and appends", async () => {
    const mounted = await mount(
      <QueryClientProvider client={queryClient}>
        <PagesProbe chatId={1} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(mounted.container.querySelector("[data-pages]")?.getAttribute("data-pages")).toBe("1"),
    );

    await act(async () => {
      await nextPage?.();
    });
    await waitFor(() =>
      expect(mounted.container.querySelector("[data-pages]")?.getAttribute("data-pages")).toBe("2"),
    );

    const data = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(data?.pages[0].turns.map((turn) => turn.id)).toEqual([9, 8, 7]);
    expect(data?.pages[1].turns.map((turn) => turn.id)).toEqual([6, 5, 4]);
    expect(data?.pageParams).toEqual([undefined, 700]);
    expect(nextPage).not.toBeNull();
    await mounted.unmount();
  });
});

describe("useChatOverlay", () => {
  function routeSnapshot(): void {
    server.route("/chats/1/sync", () => ({
      body: fakeSnapshot({
        epoch: 7,
        seq: 3,
        current_turn: {
          anchor_id: 42,
          position: 2000,
          slots: [
            { key: "user", committed: 42, index: 0, pending: false, candidates: [] },
            {
              key: "main",
              committed: 0,
              index: 0,
              pending: true,
              position: 3000,
              candidates: [{ id: "main:0", text: "hello" }],
            },
          ],
        },
      }),
    }));
    server.sse("/chats/1/sync/events");
  }

  it("seeds once per epoch and never re-applies the same snapshot", async () => {
    routeSnapshot();
    const element = (
      <QueryClientProvider client={queryClient}>
        <OverlayProbe chatId={1} />
      </QueryClientProvider>
    );
    const mounted = await mount(element);
    await waitFor(() => expect(peekChatOverlay(1)?.getState().anchorId).toBe(42));

    const structureRev = peekChatOverlay(1)?.getState().structureRev;
    const syncReads = () => server.requests.filter((request) => request.path === "/chats/1/sync").length;
    expect(syncReads()).toBe(1);

    await mounted.render(element);
    await act(async () => {
      await Promise.resolve();
    });
    expect(peekChatOverlay(1)?.getState().structureRev).toBe(structureRev);
    expect(syncReads()).toBe(1);
    await mounted.unmount();
  });

  it("invalidates sync and turns on a seq hole", async () => {
    routeSnapshot();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const mounted = await mount(
      <QueryClientProvider client={queryClient}>
        <OverlayProbe chatId={1} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(peekChatOverlay(1)?.getState().health).toBe("live"));
    await waitFor(() => expect(server.stream()).toBeDefined());

    // Snapshot seq is 3; id 5 skips 4, so the replay ring can no longer cover
    // the cursor.
    await act(async () => {
      server.emit("stream_delta", 5, { slot: "main", text: "lost" });
    });

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.sync(1) }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.turns(1) });
    expect(peekChatOverlay(1)?.getState().anchorId).toBe(42);
    await mounted.unmount();
  });

  function keyCount(
    spy: { mock: { calls: readonly (readonly unknown[])[] } },
    key: readonly unknown[],
  ): number {
    return spy.mock.calls.filter((call) => {
      const filters = call[0] as { queryKey?: unknown } | undefined;
      return JSON.stringify(filters?.queryKey) === JSON.stringify(key);
    }).length;
  }

  async function settleCoalesce(): Promise<void> {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TURNS_INVALIDATE_COALESCE_MS + 20));
    });
  }

  it("invalidates turns once for a rapid turn_committed/slot_complete burst", async () => {
    routeSnapshot();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const mounted = await mount(
      <QueryClientProvider client={queryClient}>
        <OverlayProbe chatId={1} />
      </QueryClientProvider>,
    );
    try {
      await waitFor(() => expect(peekChatOverlay(1)?.getState().health).toBe("live"));
      await waitFor(() => expect(server.stream()).toBeDefined());

      await act(async () => {
        server.emit("turn_committed", 4, { slot: "main", committed_id: 11, position: 1500 });
        server.emit("slot_complete", 5, { slot: "main", committed_id: 11, position: 1500 });
        server.emit("turn_committed", 6, {
          slot: "party:2",
          member: 2,
          committed_id: 12,
          position: 4000,
        });
        server.emit("slot_complete", 7, {
          slot: "party:2",
          member: 2,
          committed_id: 12,
          position: 4000,
        });
        server.emit("turn_committed", 8, {
          slot: "universe:1",
          committed_id: 13,
          position: 5000,
        });
        server.emit("slot_complete", 9, {
          slot: "universe:1",
          committed_id: 13,
          position: 5000,
        });
      });

      await waitFor(() => expect(keyCount(invalidate, chatKeys.turns(1))).toBe(1));
      await settleCoalesce();
      expect(keyCount(invalidate, chatKeys.turns(1))).toBe(1);
      expect(keyCount(invalidate, chatKeys.sync(1))).toBe(0);

      // A late slot_complete only updates the overlay; no refetch is scheduled.
      await act(async () => {
        server.emit("slot_complete", 10, {
          slot: "universe:1",
          committed_id: 13,
          position: 5000,
        });
      });
      await settleCoalesce();
      expect(keyCount(invalidate, chatKeys.turns(1))).toBe(1);
      expect(keyCount(invalidate, chatKeys.sync(1))).toBe(0);
    } finally {
      await mounted.unmount();
    }
  });

  it("invalidates sync only on a boundary turn_committed", async () => {
    routeSnapshot();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const mounted = await mount(
      <QueryClientProvider client={queryClient}>
        <OverlayProbe chatId={1} />
      </QueryClientProvider>,
    );
    try {
      await waitFor(() => expect(peekChatOverlay(1)?.getState().health).toBe("live"));
      await waitFor(() => expect(server.stream()).toBeDefined());

      await act(async () => {
        server.emit("turn_committed", 4, {
          slot: "user",
          committed_id: 50,
          position: 2500,
        });
      });
      await waitFor(() => expect(keyCount(invalidate, chatKeys.sync(1))).toBe(1));
      await settleCoalesce();
      expect(keyCount(invalidate, chatKeys.turns(1))).toBe(0);
    } finally {
      await mounted.unmount();
    }
  });

  it("drops a pending turns invalidation on teardown", async () => {
    routeSnapshot();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const mounted = await mount(
      <QueryClientProvider client={queryClient}>
        <OverlayProbe chatId={1} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(peekChatOverlay(1)?.getState().health).toBe("live"));
    await waitFor(() => expect(server.stream()).toBeDefined());

    await act(async () => {
      server.emit("history_delete", 4, { ids: [8] });
    });
    await waitFor(() => expect(peekChatOverlay(1)?.getState().seq).toBe(4));
    await mounted.unmount();
    await settleCoalesce();
    expect(keyCount(invalidate, chatKeys.turns(1))).toBe(0);
  });

  it("lets a later commit invalidation supersede an in-flight history_delete refetch", async () => {
    routeSnapshot();
    let calls = 0;
    const releaseFirst: Array<() => void> = [];
    let current: TurnWindowPage = {
      turns: [fakeSessionRow(9, 900, "old")],
      has_more: false,
      next_before: 0,
    };
    server.route("/chats/1/turns", () => {
      calls += 1;
      if (calls === 2) {
        const stale = current;
        return new Promise<FakeReply>((resolve) => {
          releaseFirst.push(() => resolve({ body: stale }));
        });
      }
      return { body: current };
    });

    const mounted = await mount(
      <QueryClientProvider client={queryClient}>
        <OverlayProbe chatId={1} />
        <PagesProbe chatId={1} />
      </QueryClientProvider>,
    );
    try {
      await waitFor(() =>
        expect(
          mounted.container.querySelector("[data-pages]")?.getAttribute("data-pages"),
        ).toBe("1"),
      );
      await waitFor(() => expect(calls).toBe(1));
      await waitFor(() => expect(peekChatOverlay(1)?.getState().health).toBe("live"));
      await waitFor(() => expect(server.stream()).toBeDefined());

      await act(async () => {
        server.emit("history_delete", 4, { ids: [8] });
      });
      await waitFor(() => expect(calls).toBe(2));

      current = {
        turns: [fakeSessionRow(11, 1500, "committed")],
        has_more: false,
        next_before: 0,
      };
      await act(async () => {
        server.emit("turn_committed", 5, {
          slot: "main",
          committed_id: 11,
          position: 1500,
        });
      });
      await waitFor(() => expect(calls).toBe(3));

      // Releasing the superseded fetch must not overwrite the newer commit.
      releaseFirst[0]?.();
      await waitFor(() => {
        const data = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
        expect(data?.pages[0]?.turns.map((turn) => turn.id)).toEqual([11]);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const data = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
      expect(data?.pages[0]?.turns.map((turn) => turn.id)).toEqual([11]);
      expect(calls).toBe(3);
    } finally {
      releaseFirst[0]?.();
      await mounted.unmount();
    }
  });
});
