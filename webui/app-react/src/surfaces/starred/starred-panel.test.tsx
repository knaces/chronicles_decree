// @vitest-environment happy-dom
// Starred panel (ui-remaining-surfaces.md 13 P5.4b rows 11-12): one favorites
// read over `SurfaceFrame`, the "n / 24" cap state, insert through the one
// composer seam (master applies, popout publishes), up/down over the full order,
// remove behind `confirm`, the missing-row shape, and the inline mutation error.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FavoriteView } from "../../chat/data/wire";
import { useDraftStore } from "../../chat/composer/draft-store";
import { overlayStack } from "../../shell/overlay-stack";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import { installIntentHandler } from "../intents";
import type { IntentTransport } from "../intents";
import "../index"; // the surface table must be seeded before a window key resolves
import StarredPanel from "./starred-panel";

vi.setConfig({ testTimeout: 20_000 });

function favorite(
  overrides: Partial<FavoriteView> & { id: number; name: string; position: number },
): FavoriteView {
  return {
    scope: "chat",
    book: "1",
    spec: {
      description: `Note body for ${overrides.name}`,
      enabled: true,
      transient: false,
      ignore_budget: true,
      on_turn_count: 1,
      priority: 10000,
    },
    ...overrides,
  };
}

function rows(container: ParentNode): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-ui-starred-row]"));
}

function rowIds(container: ParentNode): string[] {
  return rows(container).map((row) => row.getAttribute("data-ui-starred-row") ?? "");
}

function action(row: Element, name: string): HTMLElement | null {
  return row.querySelector<HTMLElement>(`[data-ui-starred-action="${name}"]`);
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
      <ModalsProvider>
        <QueryClientProvider client={client}>
          <StarredPanel windowKey={windowKey} kind="starred" />
        </QueryClientProvider>
      </ModalsProvider>
    </MantineProvider>
  );
}

let server: FakeChatServer;
let client: QueryClient;
let favorites: FavoriteView[];

function requestsFor(path: string): number {
  return server.requests.filter((request) => request.path === path).length;
}

beforeEach(() => {
  favorites = [
    favorite({ id: 1, name: "alpha", position: 10 }),
    favorite({ id: 2, name: "beta", position: 20, spec: { description: "Beta note", transient: true } }),
    favorite({ id: 3, name: "gamma", position: 30 }),
  ];
  server = createFakeChatServer();
  server.route("/chats/1/favorites", (request) => {
    if (request.method !== "GET") return { status: 201, body: favorites[0] };
    return { body: { favorites } };
  });
  server.route("/chats/1/favorites/reorder", (request) => {
    const ids = (request.body as { ids: number[] }).ids;
    favorites = ids
      .map((id) => favorites.find((row) => row.id === id))
      .filter((row): row is FavoriteView => row !== undefined)
      .map((row, index) => ({ ...row, position: (index + 1) * 10 }));
    return { status: 204 };
  });
  server.route("/chats/1/favorites/2", () => {
    favorites = favorites.filter((row) => row.id !== 2);
    return { status: 204 };
  });
  vi.stubGlobal("fetch", server.fetch);
  useDraftStore.setState({ byChat: {}, activeChat: null });
  window.history.replaceState(null, "", "/react/chat/1");
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  overlayStack.clear();
  document.body.innerHTML = "";
});

describe("starred panel list", () => {
  it("renders the count, names, note excerpts, and the ready boundary", async () => {
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 3);
      expect(
        view.container.querySelector('[data-ui-starred-count="true"]')?.textContent,
      ).toBe("3 / 24");
      expect(view.container.querySelector('[data-ui-ready="surface"]')).not.toBeNull();
      expect(view.container.textContent).toContain("alpha");
      expect(view.container.textContent).toContain("Note body for alpha");
      expect(view.container.textContent).toContain("Beta note");
      expect(rows(view.container)[1]?.textContent).toContain("transient");
      expect(requestsFor("/chats/1/favorites")).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("locks New entry at the cap and shows the reason", async () => {
    favorites = Array.from({ length: 24 }, (_, index) =>
      favorite({ id: index + 1, name: `note ${index + 1}`, position: (index + 1) * 10 }),
    );
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 24);
      expect(
        view.container.querySelector('[data-ui-starred-count="true"]')?.textContent,
      ).toBe("24 / 24");
      const add = view.container.querySelector<HTMLButtonElement>('[data-ui-starred-new="true"]');
      expect(add?.disabled).toBe(true);
      expect(view.container.querySelector('[data-ui-starred-cap="true"]')?.textContent).toContain(
        "At most 24 starred entries",
      );
    } finally {
      await view.unmount();
    }
  });

  it("shows the empty copy and the no-chat state", async () => {
    favorites = [];
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.textContent).toContain("No starred entries.");
    } finally {
      await view.unmount();
    }

    server.requests.length = 0;
    const bare = await mount(tree(client, "starred@window"));
    try {
      expect(bare.container.textContent).toContain("No chat selected.");
      expect(server.requests).toHaveLength(0);
    } finally {
      await bare.unmount();
    }
  });
});

describe("starred insert", () => {
  it("appends through the draft seam in the master without focusing", async () => {
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 3);
      await click(action(rows(view.container)[0], "insert"));
      await waitUntil(() => useDraftStore.getState().byChat["1"] !== undefined);
      expect(useDraftStore.getState().byChat["1"]?.text).toBe("Note body for alpha");
      expect(focus).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("publishes the insert from a popout", async () => {
    window.history.replaceState(null, "", "/react/window/starred?chat=1");
    const published: unknown[] = [];
    const transport: IntentTransport = {
      subscribe: () => () => {},
      publishIntent: (intent) => {
        published.push(intent);
      },
    };
    const dispose = installIntentHandler(transport);
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 3);
      await click(action(rows(view.container)[0], "insert"));
      expect(published).toEqual([
        { intent: "insert", chatId: 1, text: "Note body for alpha" },
      ]);
      expect(useDraftStore.getState().byChat["1"]).toBeUndefined();
    } finally {
      dispose();
      await view.unmount();
    }
  });
});

describe("starred reorder", () => {
  it("posts the full order for down then up and disables the bounds", async () => {
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 3);
      expect(rows(view.container)[0]?.querySelector<HTMLButtonElement>('[data-ui-starred-action="up"]')?.disabled).toBe(true);
      expect(rows(view.container)[2]?.querySelector<HTMLButtonElement>('[data-ui-starred-action="down"]')?.disabled).toBe(true);

      await click(action(rows(view.container)[0], "down"));
      await waitUntil(() => rowIds(view.container).join(",") === "2,1,3");
      expect(
        server.requests
          .filter((request) => request.path === "/chats/1/favorites/reorder")
          .at(-1),
      ).toMatchObject({
        method: "POST",
        path: "/chats/1/favorites/reorder",
        body: { ids: [2, 1, 3] },
      });

      await waitUntil(
        () =>
          rows(view.container)[2]?.querySelector<HTMLButtonElement>(
            '[data-ui-starred-action="up"]',
          )?.disabled === false,
      );
      await click(action(rows(view.container)[2], "up"));
      await waitUntil(() => rowIds(view.container).join(",") === "2,3,1");
      expect(
        server.requests
          .filter((request) => request.path === "/chats/1/favorites/reorder")
          .at(-1),
      ).toMatchObject({
        method: "POST",
        path: "/chats/1/favorites/reorder",
        body: { ids: [2, 3, 1] },
      });
      expect(rows(view.container)[2]?.querySelector<HTMLButtonElement>('[data-ui-starred-action="down"]')?.disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("keeps the list and shows the inline error when the write fails", async () => {
    server.route("/chats/1/favorites/reorder", () => ({
      status: 500,
      body: { error: "reorder failed", code: "boom" },
    }));
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 3);
      await click(action(rows(view.container)[0], "down"));
      await waitUntil(
        () => view.container.querySelector('[data-ui-starred-mutation-error="true"]') !== null,
      );
      expect(
        view.container.querySelector('[data-ui-starred-mutation-error="true"]')?.textContent,
      ).toContain("reorder failed");
      expect(rows(view.container)).toHaveLength(3);
    } finally {
      await view.unmount();
    }
  });
});

describe("starred remove", () => {
  it("confirms by naming the entry, then deletes and refetches", async () => {
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 3);
      await click(action(rows(view.container)[1], "remove"));
      await waitUntil(() => document.querySelector('[role="dialog"]') !== null);
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("beta");

      const confirmButton = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
      ).find((node) => (node.textContent ?? "").trim() === "Remove");
      await click(confirmButton);
      await waitUntil(() => rowIds(view.container).join(",") === "1,3");
      expect(
        server.requests.filter((request) => request.path === "/chats/1/favorites/2").at(-1),
      ).toMatchObject({
        method: "DELETE",
        path: "/chats/1/favorites/2",
      });
      expect(requestsFor("/chats/1/favorites")).toBe(2);
    } finally {
      await view.unmount();
    }
  });

  it("renders a missing entry as removable only", async () => {
    favorites = [
      favorite({ id: 1, name: "alpha", position: 10 }),
      { id: 4, scope: "chat", book: "1", name: "ghost", position: 20, missing: true },
    ];
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => rows(view.container).length === 2);
      const ghost = rows(view.container)[1];
      expect(ghost?.querySelector('[data-ui-starred-badge="missing"]')).not.toBeNull();
      expect(action(ghost as Element, "insert")).toBeNull();
      expect(action(ghost as Element, "up")).toBeNull();
      expect(action(ghost as Element, "down")).toBeNull();
      expect(action(ghost as Element, "remove")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("starred load failure", () => {
  it("shows the error block and refetches through Retry", async () => {
    let failing = true;
    server.route("/chats/1/favorites", () =>
      failing
        ? { status: 500, body: { error: "favorites unavailable", code: "boom" } }
        : { body: { favorites } },
    );
    const view = await mount(tree(client, "starred@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      expect(view.container.textContent).toContain("Starred could not be loaded");

      failing = false;
      await click(button(view.container, "Retry"));
      await waitUntil(() => requestsFor("/chats/1/favorites") === 2);
      await waitUntil(() => rows(view.container).length === 3);
    } finally {
      await view.unmount();
    }
  });
});
