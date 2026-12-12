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
import type { FakeChatServer } from "../../test/chat-server";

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
});
