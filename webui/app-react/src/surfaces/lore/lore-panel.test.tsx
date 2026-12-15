// @vitest-environment happy-dom
// Lore rail panel (ui-remaining-surfaces.md 9.2, Phase 2 P5.2b): attached books
// read entry counts from the shared lorebook list query, attach/detach each send
// one full-array `PATCH { lorebook_refs }` through the reused attachment hook, the
// preview is bounded and read-only, and both open actions produce the `lorebook`
// window kind.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { LorebookBook, LorebookSpec } from "../../api/entities";
import { overlayStack } from "../../shell/overlay-stack";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { surfaceHarness } from "../../test/surfaces";
import type { SurfaceHarness } from "../../test/surfaces";
import { flush, waitUntil } from "../../test/wait-for";
import LorePanel from "./lore-panel";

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

function panelTree(client: QueryClient, windowKey = "lore@chat:1"): ReactElement {
  return (
    <MantineProvider>
      <ModalsProvider>
        <QueryClientProvider client={client}>
          <LorePanel windowKey={windowKey} kind="lore" />
        </QueryClientProvider>
      </ModalsProvider>
    </MantineProvider>
  );
}

function fieldInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(
    '[data-ui-lore-attach-input] input, input[data-ui-lore-attach-input]',
  );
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

function entries(prefix: string, count: number): Record<string, LorebookSpec> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `${prefix}${index + 1}`,
      { description: `${prefix} entry ${index + 1}` },
    ]),
  );
}

function userBook(name: string, entryCount: number): LorebookBook {
  return {
    type: "user",
    id: name,
    name,
    count: entryCount,
    entries: entries("Entry", entryCount),
  };
}

let server: FakeChatServer;
let client: QueryClient;
let refs: string[];
let harness: SurfaceHarness | null;

function patchCalls() {
  return server.requests.filter(
    (request) => request.path === "/chats/1" && request.method === "PATCH",
  );
}

beforeEach(() => {
  server = createFakeChatServer();
  refs = [];
  server.route("/lorebooks", () => ({ body: { books: [] } }));
  server.route("/chats/1", (request) => {
    if (request.method === "PATCH") {
      const body = (request.body ?? {}) as { lorebook_refs?: string[] };
      refs = body.lorebook_refs ?? [];
      return { body: { lorebook_refs: refs } };
    }
    return { body: { lorebook_refs: refs } };
  });
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  harness = null;
});

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  harness?.dispose();
  client.clear();
  vi.unstubAllGlobals();
  overlayStack.clear();
  document.body.innerHTML = "";
});

describe("lore panel attachment set", () => {
  it("reads attached-book counts from the shared books query and bounds the preview", async () => {
    server.route("/lorebooks", () => ({ body: { books: [userBook("UserBook", 7)] } }));
    refs = ["UserBook"];
    const view = await mount(panelTree(client));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-lore-row="UserBook"]') !== null);
      expect(
        view.container.querySelector('[data-ui-lore-row="UserBook"] [data-ui-lore-count]')
          ?.textContent,
      ).toContain("7 entries");

      await click(view.container.querySelector('[data-ui-lore-row="UserBook"]'));
      await waitUntil(() => view.container.querySelector('[data-ui-lore-preview="UserBook"]') !== null);
      const preview = view.container.querySelector('[data-ui-lore-preview="UserBook"]');
      expect(preview?.querySelectorAll("[data-ui-lore-entry]")).toHaveLength(5);
      expect(preview?.textContent).toContain("Showing the first 5 entries.");
      // The rail is a reader: no entry editor, no enable toggle.
      expect(preview?.querySelector("input, textarea, select")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("attaches through exactly one full-array PATCH and shows the new row", async () => {
    server.route("/lorebooks", () => ({ body: { books: [userBook("UserBook", 2)] } }));
    const view = await mount(panelTree(client));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      const input = fieldInput();
      if (input) {
        await act(async () => {
          input.focus();
          input.click();
        });
        await flush();
      }
      await waitUntil(() => document.querySelector('[data-ui-lore-option="UserBook"]') !== null);
      await click(document.querySelector('[data-ui-lore-option="UserBook"]'));

      await waitUntil(() => patchCalls().length === 1);
      expect(patchCalls()[0]?.body).toEqual({ lorebook_refs: ["UserBook"] });
      await waitUntil(() => view.container.querySelector('[data-ui-lore-row="UserBook"]') !== null);
    } finally {
      await view.unmount();
    }
  });

  it("detaches after a confirm when the book has authored entries", async () => {
    server.route("/lorebooks", () => ({ body: { books: [userBook("UserBook", 3)] } }));
    refs = ["UserBook"];
    const view = await mount(panelTree(client));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-lore-detach="UserBook"]') !== null);
      await click(view.container.querySelector('[data-ui-lore-detach="UserBook"]'));
      await waitUntil(() => (document.querySelector('[role="dialog"]')?.textContent ?? "").includes("UserBook"));
      await click(dialogButton("Detach"));

      await waitUntil(() => patchCalls().length === 1);
      expect(patchCalls()[0]?.body).toEqual({ lorebook_refs: [] });
      await waitUntil(() => view.container.querySelector('[data-ui-lore-row="UserBook"]') === null);
    } finally {
      await view.unmount();
    }
  });

  it("detaches an empty book without a confirm", async () => {
    server.route("/lorebooks", () => ({
      body: {
        books: [{ type: "user", id: "EmptyBook", name: "EmptyBook", count: 0, entries: {} }],
      },
    }));
    refs = ["EmptyBook"];
    const view = await mount(panelTree(client));
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-lore-detach="EmptyBook"]') !== null,
      );
      await click(view.container.querySelector('[data-ui-lore-detach="EmptyBook"]'));
      await waitUntil(() => patchCalls().length === 1);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(patchCalls()[0]?.body).toEqual({ lorebook_refs: [] });
    } finally {
      await view.unmount();
    }
  });

  it("opens the lorebook window kind from the footer and the preview", async () => {
    harness = surfaceHarness();
    server.route("/lorebooks", () => ({ body: { books: [userBook("UserBook", 1)] } }));
    refs = ["UserBook"];
    const view = await mount(panelTree(client));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-lore-open="true"]') !== null);
      await click(view.container.querySelector('[data-ui-lore-open="true"]'));
      await waitUntil(() => harness?.manager.snapshot().open.includes("lorebook@chat:1") === true);

      await click(view.container.querySelector('[data-ui-lore-row="UserBook"]'));
      await waitUntil(() => view.container.querySelector('[data-ui-lore-open-book]') !== null);
      await click(view.container.querySelector('[data-ui-lore-open-book]'));
      expect(harness.manager.snapshot().open).toEqual(["lorebook@chat:1"]);
    } finally {
      await view.unmount();
    }
  });
});

describe("lore panel states", () => {
  it("shows the exact empty copy with the attach action", async () => {
    const view = await mount(panelTree(client));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.querySelector('[data-ui-state="empty"]')?.textContent).toContain(
        "No lore attached to this chat.",
      );
      expect(view.container.querySelector('[data-ui-lore-attach-empty]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows a skeleton while either read is pending", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/lorebooks", async () => {
      await gate;
      return { body: { books: [] } };
    });
    const view = await mount(panelTree(client));
    try {
      expect(view.container.querySelector('[data-ui-state="loading"]')).not.toBeNull();
      await act(async () => {
        release?.();
      });
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
    } finally {
      await view.unmount();
    }
  });

  it("shows the full error block on an initial failure and retries to the empty state", async () => {
    let failing = true;
    server.route("/lorebooks", () =>
      failing
        ? { status: 500, body: { error: "lorebook unavailable", code: "boom" } }
        : { body: { books: [] } },
    );
    const view = await mount(panelTree(client));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      const error = view.container.querySelector('[data-ui-state="error"]');
      expect(error?.textContent).toContain("The lore list could not be loaded");
      // No cached data: neither the attach control nor the list is shown.
      expect(view.container.querySelector('[data-ui-lore-attach="true"]')).toBeNull();
      const reads = () => server.requests.filter((request) => request.path === "/lorebooks").length;
      expect(reads()).toBe(1);
      failing = false;
      await click(error?.querySelector("button") ?? null);
      await waitUntil(() => reads() === 2);
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.querySelector('[data-ui-state="error"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps cached rows and attach UI with a stale marker when a refresh fails", async () => {
    let failing = false;
    server.route("/lorebooks", () =>
      failing
        ? { status: 500, body: { error: "lorebook unavailable", code: "boom" } }
        : { body: { books: [userBook("UserBook", 2)] } },
    );
    refs = ["UserBook"];
    const view = await mount(panelTree(client));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-lore-row="UserBook"]') !== null);
      expect(view.container.querySelector('[data-ui-state="error"]')).toBeNull();
      const booksReads = () =>
        server.requests.filter((request) => request.path === "/lorebooks").length;
      const refsReads = () =>
        server.requests.filter(
          (request) => request.path === "/chats/1" && request.method === "GET",
        ).length;
      const booksBefore = booksReads();
      const refsBefore = refsReads();

      failing = true;
      await click(view.container.querySelector('button[aria-label="Refresh Lore"]'));
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      const stale = view.container.querySelector('[data-ui-state="error"]');
      expect(stale?.textContent).toContain("The lore list is out of date");
      expect(stale?.textContent).toContain("Showing the last known lore.");
      // The cached attachment list and attach control stay visible.
      expect(view.container.querySelector('[data-ui-lore-row="UserBook"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-lore-attach="true"]')).not.toBeNull();
      // One lorebook invalidation refetches both the books list and chat refs.
      await waitUntil(() => booksReads() === booksBefore + 1);
      await waitUntil(() => refsReads() === refsBefore + 1);

      failing = false;
      await click(stale?.querySelector("button") ?? null);
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') === null);
      expect(view.container.querySelector('[data-ui-lore-row="UserBook"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
