// @vitest-environment happy-dom
// Media rail panel (ui-remaining-surfaces.md 13 P5.3b row 7): one infinite images
// query, turn-grouped tiles, session-memory collapse, "Load older images", and the
// state kit. Tiles delegate to the P5.3a facade (mocked here, so the lightbox and
// inspector tests stay the only owners of viewer behavior) and the panel owns no
// second scroller, no mutation, and no local viewer.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatImage, ChatTurn, ImagesWindow } from "../../chat/data/wire";
import { chatKeys } from "../../chat/data/keys";
import { getChatQueryClient } from "../../chat/data/query-client";
import { overlayStack } from "../../shell/overlay-stack";
import { createFakeChatServer, fakeSessionRow } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import { openMediaInspector, openMediaLightbox } from "../../media/media-facade";
import { resetCollapsed } from "./media-collapse";
import { MEDIA_CSS, ensureMediaCss } from "./media-panel";
import MediaPanel from "./media-panel";

vi.setConfig({ testTimeout: 20_000 });

vi.mock("../../media/media-facade", () => ({
  openMediaLightbox: vi.fn(),
  openMediaInspector: vi.fn(),
}));

function image(overrides: Partial<ChatImage> & { id: number; position: number }): ChatImage {
  return {
    url: `/chats/1/images/${overrides.id}`,
    ts: 1,
    member: 0,
    status: "ready",
    origin: "manual",
    created_at: 1_000,
    updated_at: 1_000,
    ...overrides,
  };
}

const PAGE_ONE: ImagesWindow = {
  images: [
    image({ id: 5, position: 300, anchor_turn_id: 20 }),
    image({ id: 4, position: 250, anchor_turn_id: 12, status: "error", error: "provider lost" }),
  ],
  has_more: true,
  next_before: 200,
};

const PAGE_TWO: ImagesWindow = {
  images: [image({ id: 2, position: 100, anchor_turn_id: 12 })],
  has_more: false,
  next_before: 0,
};

const EMPTY_PAGE: ImagesWindow = { images: [], has_more: false, next_before: 0 };

/** Two turn openers: ordinal 0 names turn 12, ordinal 1 names turn 20. */
function turnPage(rows: ChatTurn[]): unknown {
  return { turns: rows, has_more: false, next_before: 0 };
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

function panelTree(client: QueryClient, windowKey: string): ReactElement {
  return (
    <MantineProvider>
      <ModalsProvider>
        <QueryClientProvider client={client}>
          <MediaPanel windowKey={windowKey} kind="media" />
        </QueryClientProvider>
      </ModalsProvider>
    </MantineProvider>
  );
}

function button(container: ParentNode, label: string): HTMLButtonElement | null {
  const matches = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).filter(
    (node) => (node.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

async function click(node: Element | null): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}

function dialogButton(label: string): HTMLButtonElement | null {
  const dialog = document.querySelector('[role="dialog"]');
  const matches = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).filter(
    (node) => (node.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

let server: FakeChatServer;
let client: QueryClient;

beforeEach(() => {
  resetCollapsed();
  vi.mocked(openMediaLightbox).mockReset();
  vi.mocked(openMediaInspector).mockReset();
  server = createFakeChatServer();
  server.route("/chats/1/turns", () => ({ body: turnPage([]) }));
  server.route("/chats/1/images", () => ({ body: EMPTY_PAGE }));
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  overlayStack.clear();
  client.clear();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("media panel states", () => {
  it("paints the media skeleton first, then the grouped grid and the ready boundary", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/1/images", async () => {
      await gate;
      return { body: PAGE_ONE };
    });

    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      const skeleton = view.container.querySelector('[data-ui-state="loading"]');
      expect(skeleton).not.toBeNull();
      expect(skeleton?.getAttribute("aria-label")).toBe("Loading media");

      await act(async () => {
        release?.();
      });
      await waitUntil(() => view.container.querySelector('[data-ui-media-tile="5"]') !== null);

      expect(view.container.querySelector('[data-ui-surface="media"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-ready="surface"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-media-list]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-media-group="20"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-media-group="12"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-state="content"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows the empty copy when the chat has no images", async () => {
    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      const empty = view.container.querySelector('[data-ui-state="empty"]');
      expect(empty?.textContent).toContain("Images generated in this chat will appear here.");
    } finally {
      await view.unmount();
    }
  });

  it("reports a failed load and refetches through Retry", async () => {
    let failing = true;
    server.route("/chats/1/images", () =>
      failing
        ? { status: 500, body: { error: "images unavailable", code: "boom" } }
        : { body: PAGE_ONE },
    );

    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      expect(view.container.querySelector('[data-ui-state="error"]')?.textContent).toContain(
        "Media could not be loaded",
      );
      const reads = (): number =>
        server.requests.filter((request) => request.path === "/chats/1/images").length;
      expect(reads()).toBe(1);

      failing = false;
      await click(button(view.container, "Retry"));
      await waitUntil(() => reads() === 2);
      await waitUntil(() => view.container.querySelector('[data-ui-media-tile="5"]') !== null);
    } finally {
      await view.unmount();
    }
  });

  it("labels groups from turnOrdinals and falls back to Earlier turn", async () => {
    server.route("/chats/2/turns", () => ({
      body: turnPage([fakeSessionRow(12, 100, "first"), fakeSessionRow(20, 200, "second")]),
    }));
    server.route("/chats/2/images", () => ({
      body: {
        images: [
          image({ id: 1, position: 400, anchor_turn_id: 99 }),
          image({ id: 2, position: 300, anchor_turn_id: 20 }),
          image({ id: 3, position: 200, anchor_turn_id: 12 }),
        ],
        has_more: false,
        next_before: 0,
      } satisfies ImagesWindow,
    }));

    const view = await mount(panelTree(client, "media@chat:2"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-media-group="99"]') !== null);
      const label = (turnId: number): string =>
        (
          view.container.querySelector(`[data-ui-media-group-label="${turnId}"]`)?.textContent ?? ""
        ).trim();

      expect(label(12)).toBe("Turn 0");
      expect(label(20)).toBe("Turn 1");
      expect(label(99)).toBe("Earlier turn");
      expect(
        view.container.querySelector('[data-ui-media-group="99"] [data-ui-media-open-turn]'),
      ).not.toBeNull();
      // The newest turn (99) ranks first because its group holds the max position.
      const order = Array.from(
        view.container.querySelectorAll<HTMLElement>("[data-ui-media-group]"),
      ).map((node) => node.getAttribute("data-ui-media-group"));
      expect(order).toEqual(["99", "20", "12"]);
    } finally {
      await view.unmount();
    }
  });
});

describe("media panel paging", () => {
  it("appends exactly one page through Load older and disables while fetching", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/1/images", async (request) => {
      if (request.search.includes("before=200")) {
        await gate;
        return { body: PAGE_TWO };
      }
      return { body: PAGE_ONE };
    });

    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-media-older]') !== null);
      const older = (): HTMLButtonElement | null =>
        button(view.container, "Load older images");
      expect(older()).not.toBeNull();

      await click(older());
      await waitUntil(
        () => view.container.querySelector<HTMLButtonElement>("[data-ui-media-older]")?.disabled === true,
      );

      await act(async () => {
        release?.();
      });
      await waitUntil(() => view.container.querySelector('[data-ui-media-tile="2"]') !== null);
      expect(view.container.querySelector('[data-ui-media-older]')).toBeNull();

      const reads = server.requests.filter((request) => request.path === "/chats/1/images");
      expect(reads).toHaveLength(2);
      expect(reads[0].search).toBe("?limit=100");
      expect(reads[1].search).toBe("?limit=100&before=200");
      // The first page is still there: the second page appended beneath it.
      expect(view.container.querySelector('[data-ui-media-tile="5"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("media panel groups", () => {
  beforeEach(() => {
    server.route("/chats/1/images", () => ({ body: PAGE_ONE }));
  });

  it("keeps a collapsed group across an unmount and remount in the same document", async () => {
    const first = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => first.container.querySelector('[data-ui-media-collapse="20"]') !== null);
      await click(first.container.querySelector('[data-ui-media-collapse="20"]'));
      const toggle = first.container.querySelector('[data-ui-media-collapse="20"]');
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      expect(
        first.container.querySelector('[data-ui-media-group="20"] [data-ui-media-grid]')
          ?.getAttribute("data-ui-media-collapsed"),
      ).toBe("true");
    } finally {
      await first.unmount();
    }

    const second = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => second.container.querySelector('[data-ui-media-collapse="20"]') !== null);
      expect(
        second.container.querySelector('[data-ui-media-collapse="20"]')?.getAttribute("aria-expanded"),
      ).toBe("false");
      expect(
        second.container.querySelector('[data-ui-media-group="20"] [data-ui-media-grid]')
          ?.getAttribute("data-ui-media-collapsed"),
      ).toBe("true");
      // A group the operator never touched stays expanded.
      expect(
        second.container.querySelector('[data-ui-media-collapse="12"]')?.getAttribute("aria-expanded"),
      ).toBe("true");
    } finally {
      await second.unmount();
    }
  });

  it("opens the lightbox with the loaded rows and the inspector with the chat scope", async () => {
    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-media-open="5"]') !== null);
      await click(view.container.querySelector('[data-ui-media-open="5"]'));

      expect(openMediaLightbox).toHaveBeenCalledTimes(1);
      const [rows, imageId] = vi.mocked(openMediaLightbox).mock.calls[0];
      expect(imageId).toBe(5);
      expect(rows.map((row) => row.id)).toEqual([5, 4]);

      await click(view.container.querySelector('[data-ui-media-inspect="5"]'));
      expect(openMediaInspector).toHaveBeenCalledTimes(1);
      expect(vi.mocked(openMediaInspector).mock.calls[0][0]).toMatchObject({ id: 5 });
      expect(vi.mocked(openMediaInspector).mock.calls[0][1]).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("offers inspect but no viewer on an error tile", async () => {
    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-media-tile="4"]') !== null);
      const tile = view.container.querySelector('[data-ui-media-tile="4"]');
      expect(tile?.querySelector('[data-ui-media-status="error"]')).not.toBeNull();
      expect(tile?.querySelector('[data-ui-media-open="4"]')).toBeNull();

      await click(tile?.querySelector('[data-ui-media-inspect="4"]') ?? null);
      expect(openMediaLightbox).not.toHaveBeenCalled();
      expect(vi.mocked(openMediaInspector).mock.calls[0][0]).toMatchObject({ id: 4 });
    } finally {
      await view.unmount();
    }
  });

  it("keeps exactly one scroll owner", async () => {
    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-media-tile="5"]') !== null);
      const scrollers = Array.from(view.container.querySelectorAll<HTMLElement>("*")).filter(
        (node) => node.style.overflow === "auto" || node.style.overflow === "scroll",
      );
      expect(scrollers).toHaveLength(1);
      expect(scrollers[0].getAttribute("data-rail-body")).toBe("true");
    } finally {
      await view.unmount();
    }
  });
});

describe("media panel missing tiles", () => {
  it("shows the missing box for an empty URL, retries, then removes after confirm", async () => {
    server.route("/chats/1/images", () => ({
      body: {
        images: [image({ id: 7, position: 100, anchor_turn_id: 20, url: "" })],
        has_more: false,
        next_before: 0,
      } satisfies ImagesWindow,
    }));
    server.route("/chats/1/images/7", () => ({ status: 204 }));
    const invalidate = vi.spyOn(getChatQueryClient(), "invalidateQueries");
    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-media-missing="7"]') !== null);
      const tile = view.container.querySelector('[data-ui-media-tile="7"]');
      expect(tile?.textContent).toContain("Image missing");
      expect(tile?.querySelector('[data-ui-media-open="7"]')).toBeNull();
      expect(tile?.querySelector('[data-ui-media-inspect="7"]')).not.toBeNull();
      expect(tile?.querySelector('[data-ui-media-retry="7"]')).not.toBeNull();
      expect(tile?.querySelector('[data-ui-media-remove="7"]')).not.toBeNull();

      // Retry refreshes the gallery even while the URL is still empty.
      const reads = () =>
        server.requests.filter((request) => request.path === "/chats/1/images").length;
      const before = reads();
      await click(tile?.querySelector('[data-ui-media-retry="7"]') ?? null);
      await waitUntil(() => reads() === before + 1);
      expect(view.container.querySelector('[data-ui-media-missing="7"]')).not.toBeNull();

      await click(tile?.querySelector('[data-ui-media-remove="7"]') ?? null);
      await waitUntil(() =>
        (document.querySelector('[role="dialog"]')?.textContent ?? "").includes("image #7"),
      );
      expect(
        server.requests.some(
          (request) => request.method === "DELETE" && request.path === "/chats/1/images/7",
        ),
      ).toBe(false);
      await click(dialogButton("Remove"));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.method === "DELETE" && request.path === "/chats/1/images/7",
        ),
      );
      await waitUntil(() =>
        invalidate.mock.calls.some(
          ([arg]) =>
            JSON.stringify((arg as { queryKey?: unknown }).queryKey) ===
            JSON.stringify(chatKeys.images(1)),
        ),
      );
    } finally {
      invalidate.mockRestore();
      await view.unmount();
    }
  });

  it("turns an image load error into the missing box and Retry reloads the tile", async () => {
    server.route("/chats/1/images", () => ({ body: PAGE_ONE }));
    const view = await mount(panelTree(client, "media@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-media-tile="5"] img') !== null);
      const reads = () =>
        server.requests.filter((request) => request.path === "/chats/1/images").length;
      expect(reads()).toBe(1);

      const img = view.container.querySelector('[data-ui-media-tile="5"] img');
      await act(async () => {
        img?.dispatchEvent(new Event("error"));
      });
      await waitUntil(() => view.container.querySelector('[data-ui-media-missing="5"]') !== null);
      expect(view.container.querySelector('[data-ui-media-open="5"]')).toBeNull();

      await click(view.container.querySelector('[data-ui-media-retry="5"]'));
      await waitUntil(() => view.container.querySelector('[data-ui-media-missing="5"]') === null);
      await waitUntil(() => reads() === 2);
      const reloaded = view.container.querySelector<HTMLImageElement>(
        '[data-ui-media-tile="5"] img',
      );
      expect(reloaded).not.toBeNull();
      expect(reloaded?.getAttribute("src")).toContain("retry=1");
    } finally {
      await view.unmount();
    }
  });
});

describe("media panel scope and css", () => {
  it("renders the no-chat state without issuing an images request", async () => {
    const view = await mount(panelTree(client, "media@window"));
    try {
      expect(view.container.querySelector('[data-ui-surface="media"]')).not.toBeNull();
      expect(view.container.textContent).toContain("No chat selected");
      expect(view.container.textContent).toContain("Open a chat to see its media.");
      expect(view.container.querySelector('[data-ui-ready="surface"]')).toBeNull();
      expect(server.requests.filter((request) => request.path.endsWith("/images"))).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("declares the container query and injects its stylesheet once", () => {
    expect(MEDIA_CSS).toContain("container-type: inline-size");
    expect(MEDIA_CSS).toContain("minmax(140px, 1fr)");
    expect(MEDIA_CSS).toContain("@container media (width < 480px)");
    expect(MEDIA_CSS).toContain("minmax(110px, 1fr)");

    ensureMediaCss(document);
    ensureMediaCss(document);
    expect(document.querySelectorAll("#ui-media-css")).toHaveLength(1);
  });
});
