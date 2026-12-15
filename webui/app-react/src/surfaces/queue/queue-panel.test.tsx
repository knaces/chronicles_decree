// @vitest-environment happy-dom
// Queue rail panel (ui-remaining-surfaces.md 9.3, Phase 2 P5.2b): only queued and
// paused/offline records render (a running job stays in the dock), each row is
// the compact P3B card, Stop dispatches the existing job intent, and Cancel all
// queued uses `cancelQueued`. No second store or toast path.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { jobStore } from "../../jobs/job-store";
import { startJobPolling } from "../../jobs/job-polling";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { flush, waitUntil } from "../../test/wait-for";
import QueuePanel from "./queue-panel";

vi.setConfig({ testTimeout: 20_000 });

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement, width?: number): Promise<Mounted> {
  const container = document.createElement("div");
  if (width !== undefined) container.style.width = `${width}px`;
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

function panelTree(): ReactElement {
  return (
    <MantineProvider>
      <QueuePanel windowKey="queue@chat:1" kind="queue" />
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
  await flush();
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-ui-queue-row]")).map(
    (node) => node.getAttribute("data-ui-queue-row") ?? "",
  );
}

/** The compact card's actions are kebab items, portalled into `document.body`. */
function menuAction(id: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(
    `[role="menuitem"][data-job-action="${id}"]`,
  );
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

describe("queue projection", () => {
  it("renders queued and paused/offline records only; a running job stays in the dock", async () => {
    await seed([
      { id: "q", chat_id: 1, state: "queued", phase: "queued" },
      { id: "paused", chat_id: 1, state: "running", phase: "streaming", retry_after: 5 },
      { id: "offline", chat_id: 1, state: "queued", phase: "queued", network_issue: true },
      { id: "running", chat_id: 1, state: "running", phase: "streaming" },
      { id: "done", chat_id: 1, state: "done", phase: "done" },
      { id: "other", chat_id: 2, state: "queued", phase: "queued" },
      { id: "entity", chat_id: 0, kind: "entity_image", state: "queued", phase: "queued" },
    ]);
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-queue-row="q"]') !== null);
      expect(rowIds(view.container)).toEqual(["q", "paused", "offline", "entity"]);
      expect(view.container.querySelector('[data-ui-queue-row="running"]')).toBeNull();
      expect(view.container.querySelector('[data-ui-queue-row="done"]')).toBeNull();
      expect(view.container.querySelector('[data-ui-queue-row="other"]')).toBeNull();
      // Every row is the one P3B card in its compact variant.
      const cards = view.container.querySelectorAll('[data-ui-surface="job-card"]');
      expect(cards).toHaveLength(4);
      for (const card of Array.from(cards)) {
        expect(card.getAttribute("data-ui-compact")).toBe("true");
      }
    } finally {
      await view.unmount();
    }
  });

  it("shows the queue empty copy", async () => {
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      const empty = view.container.querySelector('[data-ui-state="empty"]');
      expect(empty?.textContent).toContain("No queued generations.");
      expect(empty?.textContent).toContain("Long-running work appears in the dock.");
      expect(view.container.querySelector("[data-ui-queue-cancel-all]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("never offers Regenerate on a queued image card", async () => {
    await seed([
      {
        id: "q_img",
        chat_id: 1,
        kind: "image",
        image_id: 7,
        state: "queued",
        phase: "queued",
      },
    ]);
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-queue-row="q_img"]') !== null);
      await click(
        view.container.querySelector('[data-ui-queue-row="q_img"] [data-job-action="overflow"]'),
      );
      const ids = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"][data-job-action]'),
      ).map((node) => node.getAttribute("data-job-action"));
      expect(ids).toEqual(["stop", "open", "copy-id"]);
    } finally {
      await view.unmount();
    }
  });

  it("keeps one kebab and no inline action row at 220, 280, and 420 px", async () => {
    await seed([{ id: "q", chat_id: 1, state: "queued", phase: "queued" }]);
    for (const width of [220, 280, 420]) {
      const view = await mount(panelTree(), width);
      try {
        await waitUntil(() => view.container.querySelector('[data-ui-queue-row="q"]') !== null);
        const row = view.container.querySelector<HTMLElement>('[data-ui-queue-row="q"]');
        if (row === null) throw new Error("queue row missing");
        // Structural only: happy-dom drops `clamp()`, so no width is measured.
        // A wide compact host keeps the kebab rather than re-introducing the
        // inline row, so all three widths assert the same shape.
        expect(row.querySelector('[data-job-action="overflow"]')).not.toBeNull();
        expect(row.querySelectorAll('[data-ui-surface="job-card"] button')).toHaveLength(1);
        for (const id of ["stop", "regenerate", "open", "dismiss"]) {
          expect(row.querySelector(`[data-job-action="${id}"]`)).toBeNull();
        }
      } finally {
        await view.unmount();
      }
    }
  });
});

describe("queue state cells", () => {
  it("shows skeleton cards while a load is in flight with no rows", async () => {
    await act(async () => {
      jobStore.setLoading(true);
    });
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="loading"]') !== null);
      const loading = view.container.querySelector('[data-ui-state="loading"]');
      expect(loading?.getAttribute("aria-label")).toBe("Loading queue");
      expect(view.container.querySelector('[data-ui-state="empty"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows ErrorBlock with Retry and retries through the active poller", async () => {
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    const handle = startJobPolling({ chatId: 1, jobs: jobStore });
    await act(async () => {
      jobStore.reportTransportError("queue request failed");
    });
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      const error = view.container.querySelector('[data-ui-state="error"]');
      expect(error?.textContent).toContain("The queue could not be loaded");
      expect(error?.textContent).toContain("queue request failed");
      const retry = Array.from(error?.querySelectorAll("button") ?? []).find(
        (button) => (button.textContent ?? "").trim() === "Retry",
      );
      expect(retry).not.toBeUndefined();
      await click(retry ?? null);
      await waitUntil(() => server.requests.some((request) => request.path === "/chats/1/jobs"));
      await waitUntil(
        () => view.container.querySelector('[data-ui-state="empty"]') !== null,
      );
      expect(view.container.querySelector('[data-ui-state="error"]')).toBeNull();
    } finally {
      handle.stop();
      await view.unmount();
    }
  });

  it("keeps last known rows under the out-of-date ErrorBlock", async () => {
    await seed([{ id: "q", chat_id: 1, state: "queued", phase: "queued" }]);
    await act(async () => {
      jobStore.reportTransportError("queue request failed");
    });
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      const error = view.container.querySelector('[data-ui-state="error"]');
      expect(error?.textContent).toContain("The queue is out of date");
      expect(error?.textContent).toContain("queue request failed");
      expect(rowIds(view.container)).toEqual(["q"]);
    } finally {
      await view.unmount();
    }
  });

  it("offline keeps rows, disables Stop and Cancel all, and shows the reason", async () => {
    await seed([{ id: "q", chat_id: 1, state: "queued", phase: "queued" }]);
    await act(async () => {
      jobStore.setOnline(false);
    });
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-offline="true"]') !== null);
      expect(view.container.querySelector('[data-ui-offline="true"]')?.textContent).toContain(
        "You are offline",
      );
      expect(rowIds(view.container)).toEqual(["q"]);
      expect(
        view.container.querySelector('[data-ui-queue-row="q"] [data-job-cancel-reason]')
          ?.textContent,
      ).toContain("Offline");
      const cancelAll = view.container.querySelector<HTMLButtonElement>(
        "[data-ui-queue-cancel-all]",
      );
      expect(cancelAll?.disabled).toBe(true);
      expect(view.container.querySelector("[data-ui-queue-cancel-reason]")?.textContent).toContain(
        "Offline",
      );

      await click(
        view.container.querySelector(
          '[data-ui-queue-row="q"] [data-job-action="overflow"]',
        ),
      );
      await click(menuAction("stop"));
      expect(
        server.requests.some((request) => request.path === "/chats/1/jobs/q/cancel"),
      ).toBe(false);
    } finally {
      await view.unmount();
    }
  });
});

describe("queue intents", () => {
  it("dispatches the existing cancel intent from a row", async () => {
    server.route("/chats/1/jobs/q/cancel", () => ({ status: 204 }));
    await seed([{ id: "q", chat_id: 1, state: "queued", phase: "queued" }]);
    const view = await mount(panelTree());
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-queue-row="q"]') !== null);
      // The compact card has no inline row; Stop is the first kebab item.
      await click(
        view.container.querySelector(
          '[data-ui-queue-row="q"] [data-job-action="overflow"]',
        ),
      );
      await click(menuAction("stop"));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/chats/1/jobs/q/cancel" && request.method === "POST",
        ),
      );
    } finally {
      await view.unmount();
    }
  });

  it("cancels all queued records through cancelQueued", async () => {
    server.route("/chats/1/jobs/clear", () => ({ body: { cancelled: 2 } }));
    await seed([
      { id: "q1", chat_id: 1, state: "queued", phase: "queued" },
      { id: "q2", chat_id: 1, state: "queued", phase: "queued" },
    ]);
    const view = await mount(panelTree());
    try {
      await waitUntil(
        () => view.container.querySelector("[data-ui-queue-cancel-all]") !== null,
      );
      await click(view.container.querySelector("[data-ui-queue-cancel-all]"));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/chats/1/jobs/clear" && request.method === "POST",
        ),
      );
    } finally {
      await view.unmount();
    }
  });
});
