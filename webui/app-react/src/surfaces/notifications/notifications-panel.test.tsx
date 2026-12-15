// @vitest-environment happy-dom
// Notifications rail panel (ui-remaining-surfaces.md 9.4, Phase 2 P5.2b): the
// host frame wraps P3B's `JobFeed` unchanged (filters and groups intact), the
// panel starts no poller or stream lease of its own, and the header count is
// `selectCounts` for the chat.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { AppProviders } from "../../design/mantine-provider";
import { jobStore } from "../../jobs/job-store";
import { JobSurfaces } from "../../shell/job-surfaces";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { waitUntil } from "../../test/wait-for";
import NotificationsPanel from "./notifications-panel";

vi.setConfig({ testTimeout: 20_000 });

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

function panel(): ReactElement {
  return (
    <MantineProvider>
      <NotificationsPanel windowKey="notifications@chat:1" kind="notifications" />
    </MantineProvider>
  );
}

/** The panel inside a stand-in rail of the given container width. */
function panelAt(width: number): ReactElement {
  return (
    <MantineProvider>
      <div data-rail-width={width} style={{ width }}>
        <NotificationsPanel windowKey="notifications@chat:1" kind="notifications" />
      </div>
    </MantineProvider>
  );
}

async function seed(views: Parameters<typeof fakeJobView>[0][]): Promise<void> {
  await act(async () => {
    jobStore.mergeSnapshot(views.map((overrides) => fakeJobView(overrides)));
  });
}

function resetStore(): void {
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  jobStore.setOnline(true);
  jobStore.clearTransportError();
  jobStore.setLoading(false);
}

async function click(node: Element | null): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
}

function feed(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-ui-surface="job-feed"]');
}

function cards(scope: Element | null): HTMLElement[] {
  return Array.from(scope?.querySelectorAll<HTMLElement>('[data-ui-surface="job-card"]') ?? []);
}

let server: FakeChatServer;

beforeEach(() => {
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  resetStore();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("notifications state cells", () => {
  it("shows P3B's loading skeleton while the feed loads with no data", async () => {
    await act(async () => {
      jobStore.setLoading(true);
    });
    const view = await mount(panel());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="loading"]') !== null);
      expect(
        view.container.querySelector('[data-ui-state="loading"]')?.getAttribute("aria-label"),
      ).toBe("Loading jobs");
    } finally {
      await view.unmount();
    }
  });

  it("renders the P3B ErrorBlock with Retry on transport error", async () => {
    await act(async () => {
      jobStore.reportTransportError("jobs unavailable");
    });
    const view = await mount(panel());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      const error = view.container.querySelector('[data-ui-state="error"]');
      expect(error?.textContent).toContain("Jobs could not be loaded");
      expect(error?.textContent).toContain("jobs unavailable");
      expect(error?.textContent).toContain("Retry");
    } finally {
      await view.unmount();
    }
  });

  it("renders the P3B offline notice and disabled Stop reason without owning a poller", async () => {
    await seed([{ id: "q", chat_id: 1, state: "queued", phase: "queued" }]);
    await act(async () => {
      jobStore.setOnline(false);
    });
    const view = await mount(panel());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-offline="true"]') !== null);
      expect(view.container.querySelector("[data-job-cancel-reason]")?.textContent).toContain(
        "Offline",
      );
      expect(server.requests).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });
});

describe("notifications body", () => {
  it("renders P3B's feed with its filters and groups intact and no cards of its own", async () => {
    await seed([
      { id: "live", chat_id: 1, kind: "reply", state: "running", phase: "streaming" },
      { id: "img", chat_id: 1, kind: "image", state: "done", phase: "done" },
      { id: "done", chat_id: 1, kind: "reply", state: "done", phase: "done" },
    ]);
    const view = await mount(panel());
    try {
      await waitUntil(() => feed(view.container) !== null);
      const surface = feed(view.container);
      expect(surface?.getAttribute("data-ui-surface")).toBe("job-feed");
      // Every card belongs to the P3B feed; the panel renders none outside it.
      expect(view.container.querySelectorAll('[data-ui-surface="job-card"]')).toHaveLength(3);
      expect(cards(surface)).toHaveLength(3);
      const labels = surface?.textContent ?? "";
      expect(labels).toContain("Active");
      expect(labels).toContain("Completed");
      const filters = Array.from(surface?.querySelectorAll("button") ?? []).map((node) =>
        (node.textContent ?? "").trim(),
      );
      expect(filters).toContain("All");
      expect(filters).toContain("Chat");
      expect(filters).toContain("Images");

      const images = Array.from(surface?.querySelectorAll("button") ?? []).find(
        (node) => (node.textContent ?? "").trim() === "Images",
      );
      await click(images ?? null);
      expect(cards(surface)).toHaveLength(1);
      expect(cards(surface)[0]?.textContent).toContain("Image generation");
    } finally {
      await view.unmount();
    }
  });

  it("forwards Regenerate from a feed card to the image regenerate route", async () => {
    server.route("/chats/1/images/7/regenerate", () => ({
      status: 202,
      body: {
        image: { id: 8 },
        job: fakeJobView({
          id: "regenerated",
          chat_id: 1,
          kind: "image",
          image_id: 8,
          state: "queued",
          phase: "queued",
          created_at: 1_700_000_500,
        }),
      },
    }));
    await seed([
      {
        id: "img",
        chat_id: 1,
        kind: "image",
        image_id: 7,
        state: "error",
        phase: "error",
        error: "provider lost",
      },
    ]);
    const view = await mount(panel());
    try {
      await waitUntil(
        () =>
          view.container.querySelector(
            '[data-ui-surface="job-card"][data-job-id="img"] [data-job-action="regenerate"]',
          ) !== null,
      );
      await click(
        view.container.querySelector(
          '[data-ui-surface="job-card"][data-job-id="img"] [data-job-action="regenerate"]',
        ),
      );
      await waitUntil(() =>
        server.requests.some(
          (request) =>
            request.path === "/chats/1/images/7/regenerate" && request.method === "POST",
        ),
      );
      const post = server.requests.find(
        (request) => request.path === "/chats/1/images/7/regenerate",
      );
      expect(post?.body).toEqual({});
      await waitUntil(() => view.container.querySelector('[data-job-id="regenerated"]') !== null);
    } finally {
      await view.unmount();
    }
  });

  it("uses P3B's empty state without a second copy", async () => {
    const view = await mount(panel());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.querySelector('[data-ui-state="empty"]')?.textContent).toContain(
        "No active jobs",
      );
    } finally {
      await view.unmount();
    }
  });
});

describe("notifications rail width", () => {
  // Phase 2 exit (ui-remaining-surfaces.md 10/Phase 2): the right rail is usable
  // at 220, 280, and 420 px. The feed fills its host and declares no clamp; the
  // only feed width lives on the floating stage in shell/job-surfaces.tsx.
  for (const width of [220, 280, 420]) {
    it(`fills a ${width} px rail without a fixed width on the feed root`, async () => {
      await seed([{ id: "done", chat_id: 1, state: "done", phase: "done" }]);
      const view = await mount(panelAt(width));
      try {
        await waitUntil(() => feed(view.container) !== null);
        const frame = view.container.querySelector<HTMLElement>(`[data-rail-width="${width}"]`);
        expect(frame?.style.width).toBe(`${width}px`);

        const surface = feed(view.container);
        expect(surface?.style.width).toBe("100%");
        expect(surface?.style.minWidth).toBe("0");
        expect(surface?.style.width).not.toContain("clamp");
        expect(surface?.style.maxWidth).toBe("");

        // Nothing between the rail frame and the feed adds a px or clamp width:
        // the feed is exactly as wide as the body that hands it space.
        const chain: HTMLElement[] = [];
        for (let node = surface?.parentElement ?? null; node !== null; node = node.parentElement) {
          chain.push(node);
          if (node === frame) break;
        }
        expect(chain[chain.length - 1]).toBe(frame);
        expect(chain.filter((node) => node !== frame && node.style.width !== "")).toEqual([]);
        expect(view.container.querySelector<HTMLElement>("[data-rail-body]")?.style.width).toBe("");
      } finally {
        await view.unmount();
      }
    });
  }
});

describe("notifications polling ownership", () => {
  it("starts no poller or stream lease by itself", async () => {
    await seed([{ id: "q", chat_id: 1, state: "queued", phase: "queued" }]);
    const view = await mount(panel());
    try {
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(server.requests).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("leaves the single poller and stream lease to the shell job-surfaces mount", async () => {
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    server.sse("/chats/1/jobs/q/events");
    await seed([{ id: "q", chat_id: 1, state: "queued", phase: "queued" }]);
    const view = await mount(
      <AppProviders>
        <JobSurfaces chatId={1} />
        <NotificationsPanel windowKey="notifications@chat:1" kind="notifications" />
      </AppProviders>,
    );
    try {
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitUntil(
        () => server.requests.filter((request) => request.path === "/chats/1/jobs").length === 1,
      );
      await waitUntil(
        () =>
          server.requests.filter((request) => request.path === "/chats/1/jobs/q/events").length ===
          1,
      );
      const polls = server.requests.filter((request) => request.path === "/chats/1/jobs");
      const streams = server.requests.filter(
        (request) => request.path === "/chats/1/jobs/q/events",
      );
      expect(polls).toHaveLength(1);
      expect(streams).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});
