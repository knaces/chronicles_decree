// @vitest-environment happy-dom
// History window/popout body (ui-remaining-surfaces.md 13 P5.4a rows 9-12): the
// sealed turn index, the search-first header, filters that only reach `/search`,
// "N of M", Load older, the 50-row virtualization boundary, and the two jump
// paths (master target, popout `APP_INTENT`) plus the turn-detail opener.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AppIntent } from "../../host/sync";
import type {
  ChatTurn,
  ImagesWindow,
  SearchHit,
  SearchResponse,
  TurnWindowPage,
} from "../../chat/data/wire";
import { clearTurnJump, takeTurnJump } from "../../chat/state/turn-jump";
import { createFakeChatServer, fakeSnapshot, fakeTurn } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import { installIntentHandler } from "../intents";
import type { IntentTransport } from "../intents";
import "../index"; // the surface table must be seeded before a window key resolves
import HistoryBrowser from "./history-browser";

const { openSurface } = vi.hoisted(() => ({ openSurface: vi.fn() }));
vi.mock("../open", () => ({ openSurface }));

vi.setConfig({ testTimeout: 20_000 });

const EMPTY_IMAGES: ImagesWindow = { images: [], has_more: false, next_before: 0 };
const EMPTY_SEARCH: SearchResponse = { hits: [], chats_searched: 1, truncated: false };

function turnPage(turns: ChatTurn[], hasMore = false, nextBefore = 0): TurnWindowPage {
  return { turns, has_more: hasMore, next_before: nextBefore };
}

function userRow(id: number, position: number, text: string): ChatTurn {
  return fakeTurn({
    id,
    position,
    role: "user",
    member: 0,
    text,
    meta: { owner_kind: "user" },
  });
}

function replyRow(id: number, position: number, text: string): ChatTurn {
  return fakeTurn({
    id,
    position,
    role: "assistant",
    member: 1,
    text,
    meta: { slot: "main" },
  });
}

function hit(overrides: Partial<SearchHit> & { turn_id: number; position: number }): SearchHit {
  return {
    role: "assistant",
    created_at: 1_700_000_000,
    score: 1,
    snippet: "a matching excerpt",
    chat_id: 1,
    chat_name: "Chat",
    owner: "Mira",
    ...overrides,
  };
}

function searchBody(hits: SearchHit[]): SearchResponse {
  return { hits, chats_searched: 1, truncated: false };
}

function at(pathname: string): void {
  window.history.replaceState(null, "", pathname);
}

interface Mounted {
  container: HTMLDivElement;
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
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function browserTree(client: QueryClient, windowKey: string): ReactElement {
  return (
    <MantineProvider>
      <QueryClientProvider client={client}>
        <HistoryBrowser windowKey={windowKey} kind="history" />
      </QueryClientProvider>
    </MantineProvider>
  );
}

function button(container: ParentNode, label: string): HTMLButtonElement | null {
  const matches = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).filter(
    (node) => (node.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

async function click(node: Element | null | undefined): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}

/** Types into a Mantine input so React's value tracker observes the change. */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function searchInput(container: ParentNode): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>("[data-ui-history-search]");
  if (input === null) throw new Error("search input missing");
  return input;
}

function turnReads(server: FakeChatServer): number {
  return server.requests.filter((request) => request.path.endsWith("/turns")).length;
}

function searchReads(server: FakeChatServer): number {
  return server.requests.filter((request) => request.path === "/search").length;
}

let server: FakeChatServer;
let client: QueryClient;

function routeChat(chatId: number, page: TurnWindowPage): void {
  server.route(`/chats/${chatId}/turns`, () => ({ body: page }));
  server.route(`/chats/${chatId}/sync`, () => ({ body: fakeSnapshot() }));
  server.route(`/chats/${chatId}/images`, () => ({ body: EMPTY_IMAGES }));
}

beforeEach(() => {
  clearTurnJump();
  at("/react/chat/1");
  server = createFakeChatServer();
  routeChat(1, turnPage([]));
  server.route("/search", () => ({ body: EMPTY_SEARCH }));
  vi.stubGlobal("fetch", server.fetch);
  openSurface.mockReset();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  at("/");
});

describe("history states", () => {
  it("paints the history skeleton, then the index and the ready boundary", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/1/turns", async () => {
      await gate;
      return { body: turnPage([userRow(10, 100, "opening"), replyRow(11, 110, "reply")]) };
    });

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      const skeleton = view.container.querySelector('[data-ui-state="loading"]');
      expect(skeleton).not.toBeNull();
      expect(skeleton?.getAttribute("aria-label")).toBe("Loading history");

      await act(async () => {
        release?.();
      });
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);

      expect(view.container.querySelector('[data-ui-surface="history"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-ready="surface"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-state="content"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-history-list="plain"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows the empty copy when the chat has no turns", async () => {
    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.textContent).toContain("No turns yet.");
    } finally {
      await view.unmount();
    }
  });

  it("reports a failed load and refetches through Retry", async () => {
    let failing = true;
    server.route("/chats/1/turns", () =>
      failing
        ? { status: 500, body: { error: "turns unavailable", code: "boom" } }
        : { body: turnPage([userRow(10, 100, "opening")]) },
    );

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      expect(view.container.textContent).toContain("History could not be loaded");
      expect(turnReads(server)).toBe(1);

      failing = false;
      await click(button(view.container, "Retry"));
      await waitUntil(() => turnReads(server) === 2);
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
    } finally {
      await view.unmount();
    }
  });

  it("renders the no-chat state without issuing a turns request", async () => {
    const view = await mount(browserTree(client, "history@window"));
    try {
      expect(view.container.querySelector('[data-ui-surface="history"]')).not.toBeNull();
      expect(view.container.textContent).toContain("No chat selected.");
      expect(view.container.querySelector('[data-ui-ready="surface"]')).toBeNull();
      expect(turnReads(server)).toBe(0);
    } finally {
      await view.unmount();
    }
  });
});

describe("history rows", () => {
  beforeEach(() => {
    routeChat(
      1,
      turnPage([
        userRow(10, 100, "first line\nsecond line"),
        replyRow(11, 110, "reply"),
        userRow(20, 200, "another opener"),
      ]),
    );
  });

  it("focuses the search field when the surface opens", async () => {
    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      expect(document.activeElement).toBe(searchInput(view.container));
    } finally {
      await view.unmount();
    }
  });

  it("reads ordinal, preview, chips, badges, time, and the 'N of M' count", async () => {
    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      const first = view.container.querySelector('[data-ui-history-turn="10"]');
      expect(first?.querySelector('[data-ui-history-ordinal="true"]')?.textContent).toBe("Turn 0");
      expect(first?.querySelector('[data-ui-history-preview="true"]')?.textContent).toBe(
        "first line",
      );
      expect(first?.querySelector('[data-ui-history-chip="Universe"]')?.textContent).toBe(
        "Universe",
      );
      expect(first?.querySelector('[data-ui-history-time="true"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-surface-meta]')?.textContent).toBe(
        "2 of 2 turns",
      );
    } finally {
      await view.unmount();
    }
  });

  it("jumps through openTurn with the opener id", async () => {
    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await click(
        view.container.querySelector('[data-ui-history-turn="10"] [data-ui-history-jump]'),
      );
      expect(takeTurnJump(1)).toBe("turn:10");
    } finally {
      await view.unmount();
    }
  });

  it("opens turn-detail for the same opener id", async () => {
    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-detail="10"]') !== null);
      await click(view.container.querySelector('[data-ui-history-detail="10"]'));
      expect(openSurface).toHaveBeenCalledTimes(1);
      expect(openSurface.mock.calls[0][0]).toEqual({
        kind: "turn-detail",
        chatId: 1,
        turnId: 10,
      });
      expect(openSurface.mock.calls[0][1]).toBe("window");
    } finally {
      await view.unmount();
    }
  });

  it("publishes APP_INTENT from a popout instead of jumping locally", async () => {
    at("/react/window/history?chat=1");
    const published: AppIntent[] = [];
    const transport: IntentTransport = {
      subscribe: () => () => {},
      publishIntent: (intent) => {
        published.push(intent);
      },
    };
    const dispose = installIntentHandler(transport);
    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await click(
        view.container.querySelector('[data-ui-history-turn="10"] [data-ui-history-jump]'),
      );
      expect(published).toEqual([{ intent: "jump", chatId: 1, turnKey: "turn:10" }]);
      expect(takeTurnJump(1)).toBeNull();
    } finally {
      dispose();
      await view.unmount();
    }
  });
});

describe("history paging", () => {
  it("appends exactly one page through Load older and disables while fetching", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/1/turns", async (request) => {
      if (request.search.includes("before=100")) {
        await gate;
        return { body: turnPage([userRow(2, 10, "older opener")]) };
      }
      return { body: turnPage([userRow(10, 100, "newest opener")], true, 100) };
    });

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-older]') !== null);
      await click(view.container.querySelector('[data-ui-history-older]'));
      await waitUntil(
        () =>
          view.container.querySelector<HTMLButtonElement>("[data-ui-history-older]")?.disabled ===
          true,
      );

      await act(async () => {
        release?.();
      });
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="2"]') !== null);
      expect(view.container.querySelector('[data-ui-history-older]')).toBeNull();
      expect(view.container.querySelector('[data-ui-history-turn="10"]')).not.toBeNull();

      const reads = server.requests.filter((request) => request.path === "/chats/1/turns");
      expect(reads).toHaveLength(2);
      expect(reads[1].search).toBe("?before=100");
    } finally {
      await view.unmount();
    }
  });

  it("stays a plain list at 50 turns and virtualizes at 51 with aria-setsize", async () => {
    const fifty = Array.from({ length: 50 }, (_, index) =>
      userRow(index + 1, (index + 1) * 10, `turn ${index}`),
    );
    routeChat(1, turnPage(fifty));
    routeChat(2, turnPage([...fifty, userRow(51, 510, "turn fifty")]));

    const plain = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => plain.container.querySelector('[data-ui-history-list="plain"]') !== null);
      expect(plain.container.querySelectorAll("[data-ui-history-turn]")).toHaveLength(50);
      expect(plain.container.querySelector("[aria-setsize]")).toBeNull();
    } finally {
      await plain.unmount();
    }

    // happy-dom reports a zero-height scroller, and the virtualizer treats that
    // as "no range"; a client-height stub gives it a viewport so the windowed
    // rows (and their aria-set attributes) actually render.
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    const offset = vi
      .spyOn(HTMLElement.prototype, "scrollTop", "get")
      .mockReturnValue(0);
    vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation(() => {});
    // happy-dom has no layout: every row would measure 0 and collapse the
    // virtual measurements, so the rows report the row estimate instead.
    const rowHeight = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(64);
    const virtual = await mount(browserTree(client, "history@chat:2"));
    try {
      await waitUntil(
        () => virtual.container.querySelector('[data-ui-history-list="virtual"]') !== null,
      );
      await waitUntil(() => virtual.container.querySelector('[aria-setsize="51"]') !== null);
      const posinsets = Array.from(
        virtual.container.querySelectorAll("[aria-posinset]"),
      ).map((node) => Number(node.getAttribute("aria-posinset")));
      expect(posinsets.length).toBeGreaterThan(0);
      expect(posinsets.length).toBeLessThan(51);
      expect(posinsets).toEqual(posinsets.map((_, index) => index + 1));
      expect(virtual.container.querySelectorAll("[data-ui-history-turn]").length).toBeLessThan(51);
    } finally {
      await virtual.unmount();
      rowHeight.mockRestore();
      offset.mockRestore();
      height.mockRestore();
    }
  });
});

describe("history search", () => {
  beforeEach(() => {
    routeChat(
      1,
      turnPage([
        userRow(10, 100, "alpha opening"),
        replyRow(11, 110, "alpha reply"),
        userRow(20, 200, "second opener"),
      ]),
    );
  });

  it("replaces the index with hits and restores it on clear", async () => {
    server.route("/search", () => ({
      body: searchBody([hit({ turn_id: 11, position: 110, snippet: "alpha reply" })]),
    }));

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await type(searchInput(view.container), "alpha");
      await waitUntil(() => view.container.querySelector('[data-ui-history-hit="11"]') !== null);
      expect(view.container.querySelector("[data-ui-history-turn]")).toBeNull();
      expect(searchReads(server)).toBe(1);

      await click(view.container.querySelector("[data-ui-history-search-clear]"));
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      expect(view.container.querySelector("[data-ui-history-hit]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("sends filters to /search only and counts hits over the loaded index", async () => {
    server.route("/search", () => ({
      body: searchBody([hit({ turn_id: 11, position: 110 })]),
    }));

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await type(searchInput(view.container), "alpha");
      await waitUntil(() => view.container.querySelector('[data-ui-history-hit="11"]') !== null);
      expect(view.container.querySelector('[data-ui-surface-meta]')?.textContent).toBe(
        "1 of 2 turns",
      );

      await click(view.container.querySelector("[data-ui-history-filters]"));
      await waitUntil(
        () => document.querySelector('[data-ui-history-filter-role="user"]') !== null,
      );
      await click(document.querySelector('[data-ui-history-filter-role="user"]'));

      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/search" && request.search.includes("role=user"),
        ),
      );
      // The turn index stays unfiltered: no turns request carries a filter param.
      const filteredTurns = server.requests.filter(
        (request) => request.path === "/chats/1/turns" && request.search.includes("role="),
      );
      expect(filteredTurns).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("advances the search offset through Load more", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) =>
      hit({ turn_id: 100 + index, position: 1_000 + index, role: "user" }),
    );
    server.route("/search", (request) =>
      request.search.includes("offset=20")
        ? {
            body: searchBody([
              hit({ turn_id: 999, position: 2_000, role: "user", snippet: "last match" }),
            ]),
          }
        : { body: searchBody(firstPage) },
    );

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await type(searchInput(view.container), "alpha");
      await waitUntil(() => view.container.querySelector("[data-ui-history-more]") !== null);
      await click(view.container.querySelector("[data-ui-history-more]"));
      await waitUntil(() => view.container.querySelector('[data-ui-history-hit="999"]') !== null);

      const searches = server.requests
        .filter((request) => request.path === "/search")
        .map((request) => request.search);
      expect(searches.some((search) => search.includes("offset=20"))).toBe(true);
      // The first page is still rendered: loading more appended, never replaced.
      expect(view.container.querySelector('[data-ui-history-hit="100"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows the search-empty copy and the Clear filters action", async () => {
    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await type(searchInput(view.container), "zzz");
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.textContent).toContain('No matches for "zzz".');
      expect(button(view.container, "Clear filters")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("pages the turn query before jumping to an unloaded owner", async () => {
    server.route("/chats/1/turns", (request) =>
      request.search.includes("before=100")
        ? { body: turnPage([userRow(2, 10, "old opener"), replyRow(3, 20, "old reply")]) }
        : {
            body: turnPage([userRow(10, 100, "alpha"), replyRow(11, 110, "alpha")], true, 100),
          },
    );
    server.route("/search", () => ({
      body: searchBody([hit({ turn_id: 3, position: 20 })]),
    }));

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await type(searchInput(view.container), "alpha");
      await waitUntil(() => view.container.querySelector('[data-ui-history-hit="3"]') !== null);
      await click(view.container.querySelector('[data-ui-history-hit="3"]'));

      await waitUntil(() => takeTurnJump(1) === "turn:2");
      expect(turnReads(server)).toBe(2);
    } finally {
      await view.unmount();
    }
  });

  it("reports Turn not loaded when the owner page is exhausted", async () => {
    server.route("/search", () => ({
      body: searchBody([hit({ turn_id: 3, position: 5 })]),
    }));

    const view = await mount(browserTree(client, "history@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-history-turn="10"]') !== null);
      await type(searchInput(view.container), "alpha");
      await waitUntil(() => view.container.querySelector('[data-ui-history-hit="3"]') !== null);
      await click(view.container.querySelector('[data-ui-history-hit="3"]'));

      await waitUntil(
        () => view.container.querySelector('[data-ui-history-notice]') !== null,
      );
      expect(view.container.querySelector('[data-ui-history-notice]')?.textContent).toBe(
        "Turn not loaded",
      );
      // The notice is the surface's own `role="status"` slot: exactly one local
      // region inside the rendered surface. The app-root announcer lives in
      // `AppProviders`, which this tree does not mount.
      expect(view.container.querySelectorAll('[role="status"]')).toHaveLength(1);
      expect(takeTurnJump(1)).toBeNull();
      // A refused jump never pages: the loaded page already reported no more.
      expect(turnReads(server)).toBe(1);
    } finally {
      await view.unmount();
    }
  });
});
