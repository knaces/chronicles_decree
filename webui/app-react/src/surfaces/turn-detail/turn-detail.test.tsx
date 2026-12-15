// @vitest-environment happy-dom
// Turn-details body (ui-remaining-surfaces.md 13 P5.4a row 13): identity from the
// instance key, one row read, the state kit, the in-stream owner resolution, and
// the read-only guarantee. `surfaces/intents` is mocked so the assertion is the
// exact `openTurn` call, not the transport beneath it.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatTurn } from "../../chat/data/wire";
import { createFakeChatServer, fakeTurn } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import "../index"; // the shipped surface table must be seeded before a key parses
import { openTurn } from "../intents";
import TurnDetailSurface from "./turn-detail";

vi.setConfig({ testTimeout: 20_000 });

vi.mock("../intents", () => ({
  openTurn: vi.fn(),
  sendIntent: vi.fn(),
}));

const OPENER = fakeTurn({
  id: 7,
  position: 100,
  role: "user",
  member: 0,
  text: "The gate is open.",
  meta: { owner_kind: "user" },
});

const TAIL = fakeTurn({
  id: 8,
  position: 110,
  role: "assistant",
  member: null,
  text: "A dragon answers.",
  meta: { slot: "main" },
});

const STALE_ROW = fakeTurn({
  id: 9,
  position: 120,
  role: "assistant",
  member: null,
  text: "Edited after the fact.",
  meta: { slot: "main", prompt: { stale: true } },
});

function turnPage(turns: ChatTurn[]): unknown {
  return { turns, has_more: false, next_before: 0 };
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

function tree(client: QueryClient, windowKey: string): ReactElement {
  return (
    <MantineProvider>
      <QueryClientProvider client={client}>
        <TurnDetailSurface windowKey={windowKey} kind="turn-detail" />
      </QueryClientProvider>
    </MantineProvider>
  );
}

async function click(node: Element | null): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}

function reads(server: FakeChatServer, pathname: string): number {
  return server.requests.filter((request) => request.path === pathname).length;
}

let server: FakeChatServer;
let client: QueryClient;

beforeEach(() => {
  vi.mocked(openTurn).mockReset();
  server = createFakeChatServer();
  server.route("/chats/12/turns/7", () => ({ body: OPENER }));
  server.route("/chats/12/turns", () => ({ body: turnPage([TAIL, OPENER]) }));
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

describe("turn detail reading", () => {
  it("paints the panel skeleton first then the row named by the instance key", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/12/turns/7", async () => {
      await gate;
      return { body: OPENER };
    });

    const view = await mount(tree(client, "turn-detail@chat:12#turn:7"));
    try {
      const skeleton = view.container.querySelector('[data-ui-state="loading"]');
      expect(skeleton).not.toBeNull();
      expect(skeleton?.getAttribute("aria-label")).toBe("Loading turn");

      await act(async () => {
        release?.();
      });
      await waitUntil(() => view.container.querySelector("[data-ui-turn-content]") !== null);

      expect(view.container.querySelector('[data-ui-surface="turn-detail"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-ready="surface"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-turn-section="overview"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-turn-section="original"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-turn-meta]')?.textContent).toContain(
        "You - user",
      );
      for (const action of ["copy-id", "copy-raw", "open-stream", "refresh"]) {
        expect(
          view.container.querySelector(`[data-ui-turn-action="${action}"]`),
          action,
        ).not.toBeNull();
      }

      // One row read, by id; a boundary row opens no turns observer at all.
      expect(reads(server, "/chats/12/turns/7")).toBe(1);
      expect(reads(server, "/chats/12/turns")).toBe(0);
      expect(server.requests.every((request) => request.method === "GET")).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("shows the stale badge because prompt.stale is the only edit signal", async () => {
    server.route("/chats/12/turns/9", () => ({ body: STALE_ROW }));
    const view = await mount(tree(client, "turn-detail@chat:12#turn:9"));
    try {
      await waitUntil(() => view.container.querySelector("[data-ui-turn-content]") !== null);
      const stale = view.container.querySelector('[data-ui-turn-stale="true"]');
      expect(stale?.textContent).toContain("prompt stale");
    } finally {
      await view.unmount();
    }
  });

  it("asks for no turn when the key carries none", async () => {
    const view = await mount(tree(client, "turn-detail@chat:12"));
    try {
      expect(view.container.querySelector('[data-ui-state="empty"]')?.textContent).toContain(
        "No turn selected.",
      );
      expect(server.requests).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("refuses a non-numeric chat and a scope-less key with No chat selected.", async () => {
    for (const windowKey of ["turn-detail@chat:abc#turn:7", "turn-detail"]) {
      const view = await mount(tree(client, windowKey));
      try {
        const empty = view.container.querySelector('[data-ui-state="empty"]');
        expect(empty?.textContent, windowKey).toContain("No chat selected.");
        expect(view.container.querySelector('[data-ui-ready="surface"]')).toBeNull();
      } finally {
        await view.unmount();
      }
    }
    expect(server.requests).toHaveLength(0);
  });

  it("maps a 404 to the not-found empty state, not the error block", async () => {
    server.route("/chats/12/turns/7", () => ({
      status: 404,
      body: { error: "turn not found", code: "turn_missing" },
    }));
    const view = await mount(tree(client, "turn-detail@chat:12#turn:7"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.querySelector('[data-ui-state="empty"]')?.textContent).toContain(
        "Turn not found.",
      );
      expect(view.container.querySelector('[data-ui-state="error"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("reports another failure and refetches through Retry", async () => {
    let failing = true;
    server.route("/chats/12/turns/7", () =>
      failing
        ? { status: 500, body: { error: "row store unavailable", code: "boom" } }
        : { body: OPENER },
    );

    const view = await mount(tree(client, "turn-detail@chat:12#turn:7"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      expect(view.container.querySelector('[data-ui-state="error"]')?.textContent).toContain(
        "Turn could not be loaded",
      );
      expect(reads(server, "/chats/12/turns/7")).toBe(1);

      failing = false;
      await click(
        Array.from(view.container.querySelectorAll("button")).find(
          (node) => (node.textContent ?? "").trim() === "Retry",
        ) ?? null,
      );
      await waitUntil(() => view.container.querySelector("[data-ui-turn-content]") !== null);
      expect(reads(server, "/chats/12/turns/7")).toBe(2);
    } finally {
      await view.unmount();
    }
  });

  it("opens a boundary row in the stream with its own id and no pages read", async () => {
    const view = await mount(tree(client, "turn-detail@chat:12#turn:7"));
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-turn-action="open-stream"]') !== null,
      );
      await click(view.container.querySelector('[data-ui-turn-action="open-stream"]'));
      expect(openTurn).toHaveBeenCalledTimes(1);
      expect(vi.mocked(openTurn).mock.calls[0]).toEqual([12, 7]);
      expect(reads(server, "/chats/12/turns")).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it("resolves a tail row to its owning opener through the shared pages", async () => {
    server.route("/chats/12/turns/8", () => ({ body: TAIL }));
    const view = await mount(tree(client, "turn-detail@chat:12#turn:8"));
    try {
      const openButton = (): HTMLButtonElement | null =>
        view.container.querySelector<HTMLButtonElement>('[data-ui-turn-action="open-stream"]');
      await waitUntil(() => openButton() !== null && openButton()?.disabled === false);
      await click(openButton());
      expect(vi.mocked(openTurn).mock.calls[0]).toEqual([12, 7]);
      expect(reads(server, "/chats/12/turns")).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("disables the action with the reason when the owner is not loaded", async () => {
    server.route("/chats/12/turns/8", () => ({ body: TAIL }));
    server.route("/chats/12/turns", () => ({ body: turnPage([]) }));
    const view = await mount(tree(client, "turn-detail@chat:12#turn:8"));
    try {
      const openButton = (): HTMLButtonElement | null =>
        view.container.querySelector<HTMLButtonElement>('[data-ui-turn-action="open-stream"]');
      await waitUntil(() => reads(server, "/chats/12/turns") === 1);
      await flush();
      expect(openButton()?.disabled).toBe(true);
      expect(openButton()?.getAttribute("title")).toBe("Turn not loaded in the stream");
      await click(openButton());
      expect(openTurn).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("refetches only the one row through Refresh and issues no write", async () => {
    const view = await mount(tree(client, "turn-detail@chat:12#turn:7"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-turn-content]') !== null);
      await click(view.container.querySelector('[data-ui-turn-action="refresh"]'));
      await waitUntil(() => reads(server, "/chats/12/turns/7") === 2);
      expect(reads(server, "/chats/12/turns")).toBe(0);
      expect(server.requests.every((request) => request.method === "GET")).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});
