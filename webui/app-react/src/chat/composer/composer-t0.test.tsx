// @vitest-environment happy-dom
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createFakeChatServer } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { jobStore } from "../../jobs/job-store";
import { ChatComposer } from "./composer";
import { useDraftStore } from "./draft-store";
import { useComposerPrefs } from "./use-composer-data";

const HERE = join(process.cwd(), "app-react", "src", "chat", "composer");
const originalFetch = globalThis.fetch;

let server: ReturnType<typeof createFakeChatServer>;

function chatServer(): ReturnType<typeof createFakeChatServer> {
  const server = createFakeChatServer();
  server.route("/chats/1", () => ({
    body: {
      id: 1,
      universe: "Test",
      created_at: 1,
      last_activity: 1,
      connection_id: 7,
      turns: 0,
    },
  }));
  server.route("/chats/1/party", () => ({ body: { party: [] } }));
  server.route("/connections", () => ({
    body: {
      connections: [
        {
          id: 7,
          name: "Local",
          type: "chat",
          api_id: 1,
          config: { model: "test-model", params: { chat: { context_size: 8000 } } },
        },
      ],
    },
  }));
  server.route("/quickreplies", () => ({ body: { quick_replies: [] } }));
  server.route("/tokens", () => ({ body: { tokens: 4, encoding: "cl100k_base" } }));
  server.route("/user", (request) => ({
    body: {
      name: "Ann",
      config: { composer: { confirm_cancel: request.method !== "PATCH" } },
    },
  }));
  return server;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mountComposer(element: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={client}>{element}</QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>,
    );
  });
  await settle();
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

function resetComposerState(): void {
  jobStore.mergeSnapshot([
    fakeJobView({ id: "job_1", chat_id: 1, state: "done", phase: "done" }),
    fakeJobView({ id: "job_live", chat_id: 1, state: "done", phase: "done" }),
  ]);
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  useDraftStore.setState({ byChat: {}, activeChat: null });
  useComposerPrefs.setState({ sendImmediately: [] });
}

beforeEach(() => {
  resetComposerState();
  server = chatServer();
  globalThis.fetch = server.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetComposerState();
  document.body.innerHTML = "";
});

describe("composer T0 structure", () => {
  it("renders the required group with the meter, textarea, and send control", async () => {
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      const root = view.container.querySelector('[data-ui-surface="composer"]');
      expect(root).not.toBeNull();
      expect(root?.getAttribute("data-ui-state")).toBe("idle");
      expect(root?.getAttribute("data-ui-ready")).toBe("surface");

      const required = root?.querySelector('[data-toolbar-group="required"]');
      expect(required?.getAttribute("data-composer-row")).toBe("1");
      expect(required?.querySelector('[data-composer-control="token-meter"]')).not.toBeNull();
      expect(required?.querySelector("[data-composer-input]")).not.toBeNull();
      expect(required?.querySelector("[data-composer-send]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("is one named form whose editable target is the skip-link target", async () => {
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      const root = view.container.querySelector<HTMLElement>('[data-ui-surface="composer"]');
      expect(root?.getAttribute("role")).toBe("form");
      expect(root?.getAttribute("aria-label")).toBe("Composer");

      const input = view.container.querySelector<HTMLTextAreaElement>("[data-composer-input]");
      expect(input?.id).toBe("composer");
      // The existing editable label stays; only the root gained a role/name.
      expect(input?.getAttribute("aria-label")).toBe("Message");
      // The skip target is the textarea, never the wrapper.
      expect(root?.querySelector("#composer")).toBe(input);
    } finally {
      await view.unmount();
    }
  });

  it("declares all five row-2 controls and never overflows Send or Stop", async () => {
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      const row = view.container.querySelector('[data-composer-row="2"]');
      expect(row).not.toBeNull();
      for (const control of ["mode", "connection", "quick-actions", "starred", "overflow"]) {
        expect(row?.querySelector(`[data-composer-control="${control}"]`), control).not.toBeNull();
      }
      const overflow = view.container.querySelector('[data-toolbar-group="overflow"]');
      expect(overflow?.querySelector("[data-composer-send]") ?? null).toBeNull();
      expect(overflow?.querySelector("[data-composer-stop]") ?? null).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("reads the profile confirm default and patches it back from row 2", async () => {
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      const overflow = view.container.querySelector<HTMLElement>(
        '[data-composer-control="overflow"]',
      );
      await act(async () => {
        overflow?.click();
      });
      await settle();
      const toggle = document.body.querySelector<HTMLElement>("[data-confirm-cancel]");
      // The container reads the profile, not a constant.
      expect(toggle?.getAttribute("data-confirm-cancel")).toBe("true");
      await act(async () => {
        toggle?.click();
      });
      await settle();
      const patch = server.requests.find(
        (request) => request.method === "PATCH" && request.path === "/user",
      );
      expect(patch).toMatchObject({
        body: { config: { composer: { confirm_cancel: false } } },
      });
      expect(
        document.body.querySelector("[data-confirm-cancel]")?.getAttribute("data-confirm-cancel"),
      ).toBe("false");
    } finally {
      await view.unmount();
    }
  });

  it("has no vertical splitter and no stylesheet file", () => {
    const files = readdirSync(HERE).filter((file) => !file.includes(".test."));
    const splitter = new RegExp(["Split", "ter"].join(""));
    for (const file of files) {
      expect(file.endsWith(".css")).toBe(false);
      expect(readFileSync(join(HERE, file), "utf8")).not.toMatch(splitter);
    }
  });
});
