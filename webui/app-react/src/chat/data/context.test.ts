// @vitest-environment happy-dom
// Context payload seam (ui-remaining-surfaces.md 13 P5.4b D-4b-3): one
// `/chats/{id}/context` read behind `chatKeys.context`, dormant without a
// positive chat id, and never refetched on window focus or an interval.
//
// No JSX here: `chat/data` tests stay plain `.ts` (this file builds its probe
// with `createElement`).

import { act, createElement } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import { fetchContext, useChatContext } from "./context";
import { chatKeys } from "./keys";
import type { ScrollPayload } from "./wire";

const PAYLOAD: ScrollPayload = {
  kind: "scene",
  blocks: [],
  total_tokens: 1234,
  max_window: 48_000,
  rebuild_turns: 8,
  turns_since_rebuild: 3,
};

function Probe({ chatId }: { chatId: number | null }): ReactElement {
  const query = useChatContext(chatId);
  return createElement(
    "div",
    { "data-ui-probe": query.status, "data-ui-total": query.data?.total_tokens },
    query.data === undefined ? "" : String(query.data.total_tokens),
  );
}

function tree(client: QueryClient, chatId: number | null): ReactElement {
  return createElement(QueryClientProvider, { client }, createElement(Probe, { chatId }));
}

interface Mounted {
  container: HTMLDivElement;
  render(element: ReactElement): Promise<void>;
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

function probe(view: Mounted): string {
  return view.container.querySelector("[data-ui-probe]")?.getAttribute("data-ui-probe") ?? "";
}

function reads(server: FakeChatServer, chatId = 1): number {
  return server.requests.filter((request) => request.path === `/chats/${chatId}/context`).length;
}

let server: FakeChatServer;
let client: QueryClient;

beforeEach(() => {
  server = createFakeChatServer();
  server.route("/chats/1/context", () => ({ body: PAYLOAD }));
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("fetchContext", () => {
  it("reads GET /chats/{id}/context and returns the bare payload", async () => {
    const body = await fetchContext(1);
    expect(body.total_tokens).toBe(1234);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].method).toBe("GET");
    expect(server.requests[0].path).toBe("/chats/1/context");
    expect(server.requests[0].search).toBe("");
  });
});

describe("useChatContext", () => {
  it("issues exactly one read for a positive chat and serves it from the cache", async () => {
    const view = await mount(tree(client, 1));
    try {
      await waitUntil(() => probe(view) === "success");
      expect(view.container.querySelector("[data-ui-probe]")?.textContent).toBe("1234");
      expect(reads(server)).toBe(1);

      await view.render(tree(client, 1));
      await flush();
      expect(reads(server)).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("stays dormant without a positive chat id", async () => {
    const view = await mount(tree(client, null));
    try {
      await flush();
      expect(probe(view)).toBe("pending");
      expect(reads(server)).toBe(0);

      await view.render(tree(client, 0));
      await flush();
      expect(probe(view)).toBe("pending");
      expect(reads(server)).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it("disables focus refetch and polling", async () => {
    const view = await mount(tree(client, 1));
    try {
      await waitUntil(() => probe(view) === "success");
      const cached = client.getQueryCache().find({ queryKey: chatKeys.context(1) });
      const observer = cached?.observers[0];
      expect(observer?.options.refetchOnWindowFocus).toBe(false);
      expect(observer?.options.refetchInterval ?? false).toBe(false);

      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      await flush();
      expect(reads(server)).toBe(1);
    } finally {
      await view.unmount();
    }
  });
});
