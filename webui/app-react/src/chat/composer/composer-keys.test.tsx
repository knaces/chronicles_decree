// @vitest-environment happy-dom
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createFakeChatServer } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { jobStore } from "../../jobs/job-store";
import { ChatComposer } from "./composer";
import { useDraftStore } from "./draft-store";
import { useComposerPrefs } from "./use-composer-data";

const originalFetch = globalThis.fetch;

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
  server.route("/chats/1/reply", () => ({
    status: 202,
    body: { job: fakeJobView({ id: "job_1", chat_id: 1, state: "queued", phase: "queued" }) },
  }));
  return server;
}

function setPointer(coarse: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: coarse && query.includes("coarse"),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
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

async function typeDraft(text: string): Promise<void> {
  await act(async () => {
    useDraftStore.getState().setText(1, text);
  });
}

async function press(
  container: HTMLElement,
  init: KeyboardEventInit & { keyCode?: number },
): Promise<KeyboardEvent> {
  const input = container.querySelector<HTMLTextAreaElement>("[data-composer-input]");
  if (!input) throw new Error("missing textarea");
  const { keyCode, ...rest } = init;
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...rest,
  });
  if (keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: keyCode });
  }
  await act(async () => {
    input.dispatchEvent(event);
  });
  await settle();
  await settle();
  return event;
}

function count(server: ReturnType<typeof createFakeChatServer>, path: string): number {
  return server.requests.filter((request) => request.path === path).length;
}

function resetState(): void {
  jobStore.mergeSnapshot([
    fakeJobView({ id: "job_1", chat_id: 1, state: "done", phase: "done" }),
    fakeJobView({ id: "job_live", chat_id: 1, state: "done", phase: "done" }),
  ]);
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  useDraftStore.setState({ byChat: {}, activeChat: null });
  useComposerPrefs.setState({ sendImmediately: [] });
}

beforeEach(() => {
  resetState();
  setPointer(false);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  modals.closeAll();
  resetState();
  document.body.innerHTML = "";
});

describe("composer Enter matrix", () => {
  it("sends on Enter for a fine pointer", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      await typeDraft("hello there");
      const event = await press(view.container, { key: "Enter" });
      expect(event.defaultPrevented).toBe(true);
      expect(count(server, "/chats/1/reply")).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("inserts a newline on Shift+Enter", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      await typeDraft("hello there");
      const event = await press(view.container, { key: "Enter", shiftKey: true });
      expect(event.defaultPrevented).toBe(false);
      expect(count(server, "/chats/1/reply")).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it("never sends on Enter for a coarse pointer, but does on Ctrl+Enter", async () => {
    setPointer(true);
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      await typeDraft("hello there");
      const plain = await press(view.container, { key: "Enter" });
      expect(plain.defaultPrevented).toBe(false);
      expect(count(server, "/chats/1/reply")).toBe(0);

      const ctrl = await press(view.container, { key: "Enter", ctrlKey: true });
      expect(ctrl.defaultPrevented).toBe(true);
      expect(count(server, "/chats/1/reply")).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("never sends while the IME is composing", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      await typeDraft("hello there");
      await press(view.container, { key: "Enter", isComposing: true });
      expect(count(server, "/chats/1/reply")).toBe(0);

      const imeEvent = await press(view.container, { key: "Enter", keyCode: 229 });
      expect(imeEvent.defaultPrevented).toBe(false);
      expect(count(server, "/chats/1/reply")).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it("never stops a running reply with Enter", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    jobStore.mergeSnapshot([
      fakeJobView({ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }),
    ]);
    const view = await mountComposer(<ChatComposer chatId={1} />);
    try {
      const empty = await press(view.container, { key: "Enter" });
      expect(empty.defaultPrevented).toBe(false);
      expect(count(server, "/chats/1/jobs/job_live/cancel")).toBe(0);

      await typeDraft("stop and send this");
      const withText = await press(view.container, { key: "Enter" });
      expect(withText.defaultPrevented).toBe(true);
      // The confirm opens; the cancel is not sent until the user confirms.
      await settle();
      expect(document.body.textContent).toContain("Stop and send?");
      expect(count(server, "/chats/1/jobs/job_live/cancel")).toBe(0);
    } finally {
      await view.unmount();
    }
  });
});
