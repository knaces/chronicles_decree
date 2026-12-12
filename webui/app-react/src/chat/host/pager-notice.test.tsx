// @vitest-environment happy-dom
// The `Turn not loaded` notice has one owner (ui-chat-stream.md 6.2, 6.4): the
// host shows it when the pager cannot load the target, the scroll hook stays
// silent on an accepted request, and a later load clears it and centers the
// row. The real scroll hook runs; only its API is captured so the test can
// press the same `scrollToTurn` the cards will call.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { ChatStreamHost } from "./chat-stream-host";
import { chatKeys } from "../data/keys";
import type { StreamScroll } from "../stream/use-stream-scroll";
import type { ChatTurn, TurnWindowPage } from "../data/wire";
import {
  createFakeChatServer,
  fakeSessionRow,
  fakeSlot,
  fakeSnapshot,
  fakeTurn,
} from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";

const captured = vi.hoisted(() => ({ scroll: null as StreamScroll | null }));

vi.mock("../stream/use-stream-scroll", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stream/use-stream-scroll")>();
  return {
    ...actual,
    useStreamScroll: (options: Parameters<typeof actual.useStreamScroll>[0]) => {
      const api = actual.useStreamScroll(options);
      captured.scroll = api;
      return api;
    },
  };
});

const OLDER_PAGE: ChatTurn[] = [
  fakeSessionRow(10, 1000, "older prompt"),
  fakeTurn({ id: 11, position: 1500, text: "older reply", meta: { slot: "main" } }),
];

const NEWEST_PAGE: ChatTurn[] = [
  fakeSessionRow(20, 2000, "newer prompt"),
  fakeTurn({ id: 21, position: 3000, text: "newer reply", meta: { slot: "main" } }),
];

let server: FakeChatServer;
let queryClient: QueryClient;
let container: HTMLDivElement;
let root: Root | null;
let olderPageServed: boolean;
let geometry: { offsetTop?: PropertyDescriptor; offsetHeight?: PropertyDescriptor };
let clientHeight: PropertyDescriptor | undefined;

function page(turns: ChatTurn[], hasMore: boolean, nextBefore: number): TurnWindowPage {
  return { turns, has_more: hasMore, next_before: nextBefore };
}

function install(): void {
  server.route("/chats/1", () => ({
    body: {
      id: 1,
      universe: "test",
      created_at: 1,
      last_activity: 1,
      turns: NEWEST_PAGE.length,
      greetings: [],
    },
  }));
  server.route("/chats/1/party", () => ({ body: { party: [] } }));
  server.route("/characters", () => ({ body: { characters: [] } }));
  server.route("/chats/1/sync", () => ({
    body: fakeSnapshot({
      epoch: 1,
      seq: 1,
      history: [...NEWEST_PAGE].reverse(),
      current_turn: {
        anchor_id: 20,
        position: 2000,
        slots: [
          fakeSlot({ key: "user", committed: 20, position: 2000 }),
          fakeSlot({ key: "main", committed: 21, position: 3000 }),
        ],
      },
    }),
  }));
  server.route("/chats/1/turns", (request) => {
    if (request.search.includes("before=100")) {
      olderPageServed = true;
      return { body: page(OLDER_PAGE, false, 0) };
    }
    return { body: page(NEWEST_PAGE, true, 100) };
  });
  server.route("/chats/1/images", () => ({
    body: { images: [], has_more: false, next_before: 0 },
  }));
  server.sse("/chats/1/sync/events");
}

/**
 * happy-dom has no layout: stub the two metrics the centering math reads
 * (`offsetTop`/`offsetHeight` of `turn:10`, `clientHeight` of the viewport).
 */
function stubGeometry(): void {
  geometry = {
    offsetTop: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop"),
    offsetHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight"),
  };
  clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetTop", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("data-stream-turn") === "turn:10" ? 900 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("data-stream-turn") === "turn:10" ? 40 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-stream-viewport") ? 100 : 0;
    },
  });
}

function restoreGeometry(): void {
  for (const [name, descriptor] of [
    ["offsetTop", geometry.offsetTop],
    ["offsetHeight", geometry.offsetHeight],
    ["clientHeight", clientHeight],
  ] as const) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
}

async function tick(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(check);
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

function notices(): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-stream-notice]"));
}

function noticeCount(): number {
  return (container.textContent ?? "").split("Turn not loaded").length - 1;
}

function viewport(): HTMLElement {
  const element = container.querySelector<HTMLElement>("[data-stream-viewport]");
  if (!element) throw new Error("stream viewport missing");
  return element;
}

async function scrollToTurn(turnKey: string): Promise<void> {
  const scroll = captured.scroll;
  if (!scroll) throw new Error("scroll controller not mounted");
  await act(async () => {
    scroll.scrollToTurn(turnKey);
  });
  await tick();
}

beforeEach(() => {
  olderPageServed = false;
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } },
  });
  install();
  stubGeometry();
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  document.body.innerHTML = "";
  restoreGeometry();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("host owns the Turn not loaded notice", () => {
  it("renders one notice when the pager cannot load the target", async () => {
    await mountHost();
    await waitFor(() => expect(container.textContent).toContain("newer prompt"));

    // `turn:0` is not a loadable turn: the pager resolves false without a page
    // request, so the host's resolved boolean is the only notice writer (the
    // scroll hook saw an accepted request).
    await scrollToTurn("turn:0");
    await waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0].textContent).toContain("Turn not loaded");
    expect(noticeCount()).toBe(1);
    expect(olderPageServed).toBe(false);
  });

  it("clears the notice and centers the row the page fetch loaded", async () => {
    await mountHost();
    await waitFor(() => expect(container.textContent).toContain("newer prompt"));

    await scrollToTurn("turn:0");
    await waitFor(() => expect(notices()).toHaveLength(1));

    await scrollToTurn("turn:10");
    await waitFor(() =>
      expect(container.querySelector('[data-stream-turn="turn:10"]')).not.toBeNull(),
    );
    await waitFor(() => expect(olderPageServed).toBe(true));
    await waitFor(() => expect(notices()).toHaveLength(0));
    expect(noticeCount()).toBe(0);

    const scroll = captured.scroll as StreamScroll | null;
    expect(scroll?.isPinned).toBe(false);
    // Centers: 900 - (100 - 40) / 2 = 870 (the stubbed metrics above).
    expect(viewport().scrollTop).toBe(870);
    expect(queryClient.getQueryData(chatKeys.turns(1))).toBeDefined();
  });
});
