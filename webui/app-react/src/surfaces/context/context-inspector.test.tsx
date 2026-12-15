// @vitest-environment happy-dom
// Context inspector body (ui-remaining-surfaces.md 13 P5.4b row 7): the one
// payload read, the "as of" header, every read-only section, the state kit, a
// single Refresh, and no write method anywhere.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ScrollPayload } from "../../chat/data/wire";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import "../index"; // the surface table must be seeded before a window key resolves
import ContextInspector from "./context-inspector";
import { openSurface } from "../open";

// The footer link is the one opener; record its arguments and keep every other
// export real.
vi.mock("../open", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../open")>();
  return { ...actual, openSurface: vi.fn(async () => "opened" as const) };
});

vi.setConfig({ testTimeout: 20_000 });

const PAYLOAD: ScrollPayload = {
  kind: "scene",
  blocks: [
    {
      section: "instruct",
      source: "instruction",
      name: "style",
      role: "system",
      tokens: 120,
      scope: ["user"],
      text: "Style rules for the scene",
    },
    {
      section: "volatile",
      source: "chat-turn",
      role: "user",
      member: 0,
      turn_id: 12,
      tokens: 40,
      text: "Hello there",
    },
  ],
  main: [
    {
      section: "volatile",
      source: "chat-turn",
      role: "assistant",
      member: 1,
      turn_id: 13,
      tokens: 55,
      text: "The newest reply",
    },
  ],
  prefix_hash: "abc123",
  total_tokens: 215,
  max_window: 48_000,
  budget: {
    mode: "traditional",
    preset: "balanced",
    compression: "adaptive",
    mcw: 48_000,
    scale: 0.8,
    hard: { instruct: 120, current_turn: 40, recent: 200, lore: 700 },
    at: 4_096,
    targets: { reserved: 1_000, verbatim: 8_000, compression: 6_000, summary: 4_000 },
    used: { verbatim: 7_000, compression: 5_000, summary: 3_000, appends: 400, transient_lore: 120 },
    summary_on: true,
    warnings: ["near the window"],
  },
  warnings: ["near the window"],
  lore_baked_tokens: 700,
  lore_budget: 2_000,
  lore_dropped: ["dropped-entry"],
  lore_warning: "lore trimmed at rebuild",
  rebuild_turns: 8,
  turns_since_rebuild: 3,
  main_key: "main-13",
};

const EMPTY: ScrollPayload = {
  kind: "scene",
  blocks: [],
  total_tokens: 0,
  max_window: 48_000,
  rebuild_turns: 0,
  turns_since_rebuild: 0,
};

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

function tree(client: QueryClient, windowKey: string): ReactElement {
  return (
    <MantineProvider>
      <QueryClientProvider client={client}>
        <ContextInspector windowKey={windowKey} kind="context" />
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

function reads(server: FakeChatServer): number {
  return server.requests.filter((request) => request.path === "/chats/1/context").length;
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

describe("context inspector states", () => {
  it("paints the skeleton, then every section and the ready boundary", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/1/context", async () => {
      await gate;
      return { body: PAYLOAD };
    });

    const view = await mount(tree(client, "context@chat:1"));
    try {
      const skeleton = view.container.querySelector('[data-ui-state="loading"]');
      expect(skeleton).not.toBeNull();
      expect(skeleton?.getAttribute("aria-label")).toBe("Loading context");

      await act(async () => {
        release?.();
      });
      await waitUntil(() => view.container.querySelector("[data-ui-context-block]") !== null);

      expect(view.container.querySelector('[data-ui-surface="context"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-ready="surface"]')).not.toBeNull();
      for (const section of ["identity", "budget", "warnings", "lore", "blocks", "main"]) {
        expect(
          view.container.querySelector(`[data-ui-context-section="${section}"]`),
          `section ${section}`,
        ).not.toBeNull();
      }

      // Identity fields and the payload block order (`main` last).
      const identity = view.container.querySelector('[data-ui-context-section="identity"]');
      expect(identity?.textContent).toContain("scene");
      expect(identity?.textContent).toContain("abc123");
      expect(identity?.textContent).toContain("main-13");
      expect(identity?.textContent).toContain("8");
      expect(identity?.textContent).toContain("3");
      expect(view.container.querySelectorAll("[data-ui-context-block]")).toHaveLength(3);
      expect(
        view.container.querySelector('[data-ui-context-section="main"]')?.textContent,
      ).toBe("Main (1)");
      // `budget.at` is the AT token target, not a clock reading.
      expect(
        view.container
          .querySelector('[data-ui-context-budget-row="targets:at"] [data-ui-context-budget-value]')
          ?.getAttribute("data-ui-context-budget-value"),
      ).toBe("4096");
      // Lore and warning fields come from the payload, not a second read.
      expect(view.container.textContent).toContain("lore trimmed at rebuild");
      expect(view.container.textContent).toContain("dropped-entry");
      expect(view.container.textContent).toContain("near the window");
    } finally {
      await view.unmount();
    }
  });

  it("shows the empty copy when the payload has no blocks", async () => {
    server.route("/chats/1/context", () => ({ body: EMPTY }));
    const view = await mount(tree(client, "context@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(view.container.textContent).toContain(
        "No payload yet. Send a message or generate a reply.",
      );
    } finally {
      await view.unmount();
    }
  });

  it("reports a failed load and refetches through Retry", async () => {
    let failing = true;
    server.route("/chats/1/context", () =>
      failing
        ? { status: 500, body: { error: "context unavailable", code: "boom" } }
        : { body: PAYLOAD },
    );

    const view = await mount(tree(client, "context@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
      expect(view.container.textContent).toContain("Context could not be loaded");
      expect(reads(server)).toBe(1);

      failing = false;
      await click(button(view.container, "Retry"));
      await waitUntil(() => reads(server) === 2);
      await waitUntil(() => view.container.querySelector("[data-ui-context-block]") !== null);
    } finally {
      await view.unmount();
    }
  });

  it("renders the no-chat state without issuing a context request", async () => {
    const view = await mount(tree(client, "context@window"));
    try {
      expect(view.container.querySelector('[data-ui-surface="context"]')).not.toBeNull();
      expect(view.container.textContent).toContain("No chat selected.");
      expect(view.container.querySelector('[data-ui-ready="surface"]')).toBeNull();
      expect(reads(server)).toBe(0);
    } finally {
      await view.unmount();
    }
  });
});

describe("context inspector stamp", () => {
  it("stamps the successful read and never re-stamps on a re-render", async () => {
    const view = await mount(tree(client, "context@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector("[data-ui-context-block]") !== null);
      const stamp = view.container.querySelector("[data-ui-context-asof]")?.textContent ?? "";
      expect(stamp).toMatch(/^as of /);
      // `at` is 4096 tokens; treating it as a time would render 1970.
      expect(stamp).not.toContain("1970");

      await view.render(tree(client, "context@chat:1"));
      await flush();
      expect(
        view.container.querySelector("[data-ui-context-asof]")?.textContent,
      ).toBe(stamp);
      expect(reads(server)).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("falls back to the read stamp when the payload has no budget", async () => {
    server.route("/chats/1/context", () => ({
      body: { ...PAYLOAD, budget: undefined, warnings: undefined },
    }));
    const view = await mount(tree(client, "context@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector("[data-ui-context-block]") !== null);
      const stamp = view.container.querySelector("[data-ui-context-asof]")?.textContent ?? "";
      expect(stamp).toMatch(/^as of /);
      expect(view.container.textContent).toContain("No budget report");
    } finally {
      await view.unmount();
    }
  });
});

describe("context inspector entry point", () => {
  it("links the footer Compression action to this chat's compression tab", async () => {
    const view = await mount(tree(client, "context@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector("[data-ui-context-block]") !== null);
      vi.mocked(openSurface).mockClear();
      await click(view.container.querySelector("[data-ui-context-compression]"));
      expect(vi.mocked(openSurface)).toHaveBeenCalledWith(
        { kind: "chat-settings", chatId: 1, tab: "compression" },
        "window",
      );
    } finally {
      await view.unmount();
    }
  });
});

describe("context inspector refresh", () => {
  it("issues exactly one refetch and never a write", async () => {
    const view = await mount(tree(client, "context@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector("[data-ui-context-block]") !== null);
      expect(reads(server)).toBe(1);

      await click(view.container.querySelector("[data-ui-context-refresh]"));
      await waitUntil(() => reads(server) === 2);

      expect(server.requests.every((request) => request.method === "GET")).toBe(true);
      expect(server.requests.map((request) => request.path)).toEqual([
        "/chats/1/context",
        "/chats/1/context",
      ]);
    } finally {
      await view.unmount();
    }
  });
});
