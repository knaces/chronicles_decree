// @vitest-environment happy-dom
// History search mode helpers (ui-remaining-surfaces.md 13 P5.4a row 11): rune
// ranges into a snippet become marks (never UTF-16 slices), and the hit row
// shows owner, role, origin, time, and the highlighted excerpt.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AnnounceHost, announce, resetAnnouncer } from "../../a11y/announcer";
import type { SearchHit } from "../../chat/data/wire";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { waitUntil } from "../../test/wait-for";
import { SearchHitRow, snippetParts, useHistorySearch } from "./history-search";

function hit(overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    turn_id: 21,
    role: "assistant",
    position: 210,
    created_at: 1_700_000_000,
    score: 1,
    snippet: "a snippet",
    chat_id: 1,
    chat_name: "Chat",
    owner: "Mira",
    ...overrides,
  };
}

interface Mounted {
  container: HTMLDivElement;
  render(node: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = async (next: ReactElement): Promise<void> => {
    await act(async () => {
      root.render(next);
    });
  };
  await render(element);
  return {
    container,
    render,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("snippetParts", () => {
  it("returns one plain part without highlights", () => {
    expect(snippetParts("plain text")).toEqual([{ text: "plain text", highlight: false }]);
  });

  it("splits the snippet at every rune range", () => {
    expect(snippetParts("one two three", [{ start: 4, end: 7 }])).toEqual([
      { text: "one ", highlight: false },
      { text: "two", highlight: true },
      { text: " three", highlight: false },
    ]);
  });

  it("counts runes, not UTF-16 units", () => {
    expect(snippetParts("\u{1F600}abc", [{ start: 0, end: 1 }])).toEqual([
      { text: "\u{1F600}", highlight: true },
      { text: "abc", highlight: false },
    ]);
  });

  it("clamps out-of-range spans and merges overlaps", () => {
    expect(snippetParts("abcd", [{ start: -2, end: 2 }])).toEqual([
      { text: "ab", highlight: true },
      { text: "cd", highlight: false },
    ]);
    expect(snippetParts("abcd", [
      { start: 0, end: 2 },
      { start: 1, end: 3 },
    ])).toEqual([
      { text: "abc", highlight: true },
      { text: "d", highlight: false },
    ]);
    expect(snippetParts("abcd", [{ start: 3, end: 3 }])).toEqual([
      { text: "abcd", highlight: false },
    ]);
  });
});

describe("SearchHitRow", () => {
  it("shows owner, role, origin, time, and the highlighted snippet", async () => {
    const onOpen = vi.fn();
    const view = await mount(
      <SearchHitRow
        hit={hit({ origin: "party", snippet: "the beacon", highlights: [{ start: 4, end: 10 }] })}
        onOpen={onOpen}
      />,
    );
    try {
      const row = view.container.querySelector('[data-ui-history-hit="21"]');
      expect(row).not.toBeNull();
      expect(row?.querySelector('[data-ui-history-hit-owner="true"]')?.textContent).toBe("Mira");
      expect(row?.querySelector('[data-ui-history-hit-role="true"]')?.textContent).toBe("assistant");
      expect(row?.querySelector('[data-ui-history-hit-origin="true"]')?.textContent).toBe("party");
      expect(
        (row?.querySelector('[data-ui-history-hit-time="true"]')?.textContent ?? "").length,
      ).toBeGreaterThan(0);
      expect(row?.querySelector("mark")?.textContent).toBe("beacon");

      await act(async () => {
        (row as HTMLButtonElement).click();
      });
      expect(onOpen).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("names a nameless owner System and omits a missing origin", async () => {
    const view = await mount(
      <SearchHitRow hit={hit({ owner: "", origin: undefined })} onOpen={() => {}} />,
    );
    try {
      const row = view.container.querySelector('[data-ui-history-hit="21"]');
      expect(row?.querySelector('[data-ui-history-hit-owner="true"]')?.textContent).toBe("System");
      expect(row?.querySelector('[data-ui-history-hit-origin="true"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

function announced(container: HTMLElement): string {
  return (
    container.querySelector<HTMLElement>('[data-a11y-announcer="polite"]')
      ?.textContent ?? ""
  );
}

function SearchProbe({ query }: { query: string }): ReactElement {
  const search = useHistorySearch({
    chatId: 1,
    query,
    filters: {},
    turns: { rows: [], hasNextPage: false, fetchOlder: async () => null },
    refreshToken: 0,
  });
  return <span data-search-probe={search.pending ? "pending" : "settled"} />;
}

function searchTree(client: QueryClient, query: string): ReactElement {
  return (
    <>
      <AnnounceHost />
      <QueryClientProvider client={client}>
        <SearchProbe query={query} />
      </QueryClientProvider>
    </>
  );
}

describe("useHistorySearch announcements", () => {
  let server: FakeChatServer;
  let client: QueryClient;
  let hitsFor: (term: string) => SearchHit[];

  beforeEach(() => {
    resetAnnouncer();
    hitsFor = () => [hit()];
    server = createFakeChatServer();
    server.route("/search", (request) => {
      const term = new URLSearchParams(request.search).get("q") ?? "";
      return {
        body: { hits: hitsFor(term), chats_searched: 1, truncated: false },
      };
    });
    vi.stubGlobal("fetch", server.fetch);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
  });

  afterEach(() => {
    client.clear();
    vi.unstubAllGlobals();
    resetAnnouncer();
    document.body.innerHTML = "";
  });

  it("announces the completed count once per term, never while pending", async () => {
    const view = await mount(searchTree(client, ""));
    try {
      expect(announced(view.container)).toBe("");

      await view.render(searchTree(client, "dragon"));
      // The debounce has not fired: the query is still empty and pending.
      expect(announced(view.container)).toBe("");

      await waitUntil(() => announced(view.container).includes('for "dragon"'));
      expect(announced(view.container)).toBe('1 result for "dragon"');

      // Repeating the term never repeats the count, even past the dedupe
      // window: a sentinel stays in the region.
      vi.useFakeTimers({ toFake: ["Date"] });
      const now = Date.now();
      vi.setSystemTime(now);
      await act(async () => {
        announce("Sentinel", { key: "sentinel" });
      });
      vi.setSystemTime(now + 5_000);
      await view.render(searchTree(client, "dragon"));
      expect(announced(view.container)).toBe("Sentinel");
      vi.useRealTimers();

      hitsFor = () => [
        hit({ turn_id: 30, position: 300 }),
        hit({ turn_id: 31, position: 310 }),
        hit({ turn_id: 32, position: 320 }),
      ];
      await view.render(searchTree(client, "wyrm"));
      await waitUntil(() => announced(view.container).includes('for "wyrm"'));
      expect(announced(view.container)).toBe('3 results for "wyrm"');
    } finally {
      vi.useRealTimers();
      await view.unmount();
    }
  });

  it("announces nothing for an empty or cleared query", async () => {
    const view = await mount(searchTree(client, "   "));
    try {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(announced(view.container)).toBe("");
      expect(server.requests).toHaveLength(0);

      await view.render(searchTree(client, ""));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(announced(view.container)).toBe("");
    } finally {
      await view.unmount();
    }
  });
});
