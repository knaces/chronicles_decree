// @vitest-environment happy-dom
// The C-1 chain (ui-remaining-surfaces.md 13 P5.4a row 18): a jump target that is
// not on the newest page is paged in by the host's one turn pager and mounted by
// the one scroll owner, and the "Turn not loaded" notice never fires. The chain is
// `requestTurnJump` -> `stream-ui.pendingScroll` -> `scroll.scrollToTurn` ->
// `ChatStreamHost.requestTurn` -> `createTurnPager.requestTurn` -> `appendTurnPage`
// -> `handleGrowth` -> `centerOnTurn` (`use-chat-stream.ts:161-169,328-343`,
// `use-stream-scroll.ts:187-211`, `paging.ts:165-234`).
//
// The turn count stays below `SEALED_VIRTUALIZE_THRESHOLD` (60) so the stream uses
// the DOM path: happy-dom has no layout for `scrollToIndex`, and the mounted row
// is the observable evidence that the page landed.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { chatKeys } from "../data/keys";
import type { TurnPages } from "../data/paging";
import type { ChatTurn, TurnWindowPage } from "../data/wire";
import { clearTurnJump, requestTurnJump } from "../state/turn-jump";
import { createFakeChatServer, fakeSlot, fakeSnapshot } from "../../test/chat-server";
import type { FakeChatServer, FakeRequest } from "../../test/chat-server";
import { ChatStreamHost } from "./chat-stream-host";

/** The cursor the newest page hands the pager; rows below it are the older page. */
const CURSOR = 1000;

function userRow(id: number, position: number, text: string): ChatTurn {
  return {
    id,
    ts: 1,
    role: "user",
    member: 0,
    text,
    position,
    compressed: false,
    meta: { owner_kind: "user" },
  };
}

function replyRow(id: number, position: number, text: string): ChatTurn {
  return {
    id,
    ts: 1,
    role: "assistant",
    member: null,
    text,
    position,
    compressed: false,
    meta: { slot: "main" },
  };
}

function newestFirst(rows: readonly ChatTurn[]): ChatTurn[] {
  return [...rows].sort((a, b) => b.position - a.position || b.id - a.id);
}

const NEWEST_PAGE: TurnWindowPage = {
  turns: newestFirst([userRow(10, 1000, "newest prompt"), replyRow(11, 1500, "newest reply")]),
  has_more: true,
  next_before: CURSOR,
};

const OLDER_PAGE: TurnWindowPage = {
  turns: newestFirst([userRow(20, 500, "older prompt"), replyRow(21, 900, "older reply")]),
  has_more: false,
  next_before: 0,
};

let server: FakeChatServer;
let queryClient: QueryClient;
let container: HTMLDivElement;
let root: Root | null;

function install(): void {
  server.route("/chats/1", () => ({
    body: {
      id: 1,
      universe: "test",
      created_at: 1,
      last_activity: 1,
      turns: 4,
      greetings: [],
      greeting_index: 0,
    },
  }));
  server.route("/chats/1/party", () => ({ body: { party: [] } }));
  server.route("/characters", () => ({ body: { characters: [] } }));
  server.route("/chats/1/sync", () => ({
    body: fakeSnapshot({
      seq: 1,
      history: NEWEST_PAGE.turns,
      current_turn: {
        anchor_id: 10,
        position: 1000,
        slots: [
          fakeSlot({ key: "user", committed: 10, position: 1000 }),
          fakeSlot({ key: "main", committed: 11, position: 1500 }),
        ],
      },
    }),
  }));
  // The target turn is only on the second page: the newest page reports more.
  server.route("/chats/1/turns", (request) =>
    request.search.includes(`before=${CURSOR}`)
      ? { body: OLDER_PAGE }
      : { body: NEWEST_PAGE },
  );
  server.route("/chats/1/images", () => ({
    body: { images: [], has_more: false, next_before: 0 },
  }));
  server.sse("/chats/1/sync/events");
}

async function waitFor(check: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(check, { timeout: 5000, interval: 20 });
  });
}

async function mountHost(): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const element: ReactElement = (
    <AppProviders>
      <QueryClientProvider client={queryClient}>
        <ChatStreamHost chatId={1} queryClient={queryClient} />
      </QueryClientProvider>
    </AppProviders>
  );
  await act(async () => {
    root?.render(element);
  });
  await waitFor(() =>
    expect(container.querySelector('[data-ui-surface="chat-stream"]')).not.toBeNull(),
  );
}

async function unmountHost(): Promise<void> {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
}

function messageRow(id: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `[data-role="message"][data-stream-row="${id}"]`,
  );
}

function boundary(id: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `[data-ui-surface="chat-boundary"][data-stream-row="${id}"]`,
  );
}

function cursorRequests(): FakeRequest[] {
  return server.requests.filter(
    (request) =>
      request.path === "/chats/1/turns" && request.search.includes(`before=${CURSOR}`),
  );
}

vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } },
  });
  clearTurnJump();
  install();
});

afterEach(async () => {
  await unmountHost();
  document.body.innerHTML = "";
  queryClient.clear();
  clearTurnJump();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("turn jump paging", () => {
  it("pages in an off-window target and centers it without a notice", async () => {
    await mountHost();
    // Only the newest page is loaded: the jump target is absent from the DOM.
    await waitFor(() => expect(messageRow(11)).not.toBeNull());
    expect(boundary(20)).toBeNull();
    expect(messageRow(21)).toBeNull();
    expect(cursorRequests()).toHaveLength(0);

    await act(async () => {
      requestTurnJump(1, "turn:20");
    });

    // The pager fetches exactly the page the cursor names, appends it to the one
    // infinite turn cache, and the older turn mounts.
    await waitFor(() => expect(boundary(20)).not.toBeNull());
    expect(messageRow(21)).not.toBeNull();
    expect(messageRow(21)?.textContent).toContain("older reply");
    expect(cursorRequests()).toHaveLength(1);

    const pages = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(pages?.pageParams).toEqual([undefined, CURSOR]);
    expect(pages?.pages.map((page) => page.turns.map((row) => row.id))).toEqual([
      [11, 10],
      [21, 20],
    ]);

    // Accepted target: the dense path never raises the miss notice.
    expect(container.querySelector("[data-stream-notice]")).toBeNull();
    expect(container.textContent).not.toContain("Turn not loaded");
  });

  it("keeps a target already on the newest page on the cache path", async () => {
    await mountHost();
    await waitFor(() => expect(messageRow(11)).not.toBeNull());

    await act(async () => {
      requestTurnJump(1, "turn:10");
    });

    await waitFor(() => expect(boundary(10)).not.toBeNull());
    // Already loaded: the pager answers from the cache and no page is fetched.
    expect(cursorRequests()).toHaveLength(0);
    expect(container.querySelector("[data-stream-notice]")).toBeNull();
  });
});
