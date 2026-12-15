// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeReply } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { jobStore } from "../../jobs/job-store";
import { ChatComposer } from "./composer";
import { useDraftStore } from "./draft-store";
import {
  AUTOSIZE_MAX_HEIGHT_CSS,
  AUTOSIZE_MAX_ROWS,
  AUTOSIZE_MAX_VIEWPORT_RATIO,
  autosizeHeight,
} from "./use-autosize";
import { useComposerPrefs } from "./use-composer-data";

const originalFetch = globalThis.fetch;

function chatServer(options: { reply?: () => FakeReply | Promise<FakeReply> } = {}) {
  const server = createFakeChatServer();
  for (const chatId of [1, 2]) {
    server.route(`/chats/${chatId}`, () => ({
      body: {
        id: chatId,
        universe: "Test",
        created_at: 1,
        last_activity: 1,
        connection_id: 7,
        turns: 0,
      },
    }));
    server.route(`/chats/${chatId}/party`, () => ({ body: { party: [] } }));
    server.route(`/chats/${chatId}/reply`, options.reply ?? (() => ({
      status: 202,
      body: { job: fakeJobView({ id: `job_${chatId}`, chat_id: chatId, state: "queued", phase: "queued" }) },
    })));
  }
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
  return server;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mountComposer(chatId: number) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const draw = async (nextChatId: number) => {
    await act(async () => {
      root.render(
        <MantineProvider>
          <ModalsProvider>
            <QueryClientProvider client={client}>
              <ChatComposer chatId={nextChatId} />
            </QueryClientProvider>
          </ModalsProvider>
        </MantineProvider>,
      );
    });
    await settle();
  };
  await draw(chatId);
  const input = () => container.querySelector<HTMLTextAreaElement>("[data-composer-input]");
  return {
    container,
    draw,
    input,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function resetState(): void {
  jobStore.mergeSnapshot([
    fakeJobView({ id: "job_1", chat_id: 1, state: "done", phase: "done" }),
    fakeJobView({ id: "job_2", chat_id: 2, state: "done", phase: "done" }),
  ]);
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  useDraftStore.setState({ byChat: {}, activeChat: null });
  useComposerPrefs.setState({ sendImmediately: [] });
}

/** `navigator.onLine` is a read-only accessor; an own override is testable. */
function setOnline(value: boolean): void {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => value });
}

beforeEach(() => {
  setOnline(true);
  resetState();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  // TanStack Query pauses every query while offline; the explicit reset is
  // what resumes the next test's reads (the hook's own events are separate).
  setOnline(true);
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  resetState();
  document.body.innerHTML = "";
});

describe("composer draft", () => {
  it("survives a chat switch without leaking between chats", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "first chat");
      });
      expect(view.input()?.value).toBe("first chat");

      await view.draw(2);
      expect(view.input()?.value).toBe("");
      await act(async () => {
        useDraftStore.getState().setText(2, "second chat");
      });
      expect(view.input()?.value).toBe("second chat");

      await view.draw(1);
      expect(view.input()?.value).toBe("first chat");
    } finally {
      await view.unmount();
    }
  });

  it("clears only after the 2xx accept", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "send me");
      });
      const send = view.container.querySelector<HTMLButtonElement>("[data-composer-send]");
      await act(async () => {
        send?.click();
      });
      await settle();
      expect(view.input()?.value).toBe("");
      expect(useDraftStore.getState().byChat["1"]).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });

  it("keeps the text and shows the request id on a 4xx", async () => {
    const server = chatServer({
      reply: () => ({ status: 400, body: { error: "bad request", code: "bad_request" } }),
    });
    globalThis.fetch = server.fetch;
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "keep me");
      });
      const send = view.container.querySelector<HTMLButtonElement>("[data-composer-send]");
      await act(async () => {
        send?.click();
      });
      await settle();
      expect(view.input()?.value).toBe("keep me");
      expect(useDraftStore.getState().byChat["1"]?.text).toBe("keep me");
      const alert = view.container.querySelector('[data-ui-surface="composer-alert"]');
      expect(alert?.getAttribute("data-alert-kind")).toBe("error");
      expect(alert?.querySelector("[data-ui-request-id]")?.textContent).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it("draft-offline-kept: disables Send with the reconnect reason and keeps the text", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "offline draft");
      });
      setOnline(false);
      await act(async () => {
        window.dispatchEvent(new Event("offline"));
      });

      const send = view.container.querySelector<HTMLButtonElement>("[data-composer-send]");
      expect(send?.disabled).toBe(true);
      expect(send?.getAttribute("data-composer-send-reason")).toBe(
        "Reconnecting to the server...",
      );

      // Enter inserts a newline instead of committing (C-8): no request.
      const enter = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        view.input()?.dispatchEvent(enter);
      });
      expect(enter.defaultPrevented).toBe(false);
      expect(server.requests.filter((request) => request.path === "/chats/1/reply")).toHaveLength(
        0,
      );
      expect(view.input()?.value).toBe("offline draft");
      expect(useDraftStore.getState().byChat["1"]?.text).toBe("offline draft");
      expect(
        view.container
          .querySelector('[data-ui-surface="composer"]')
          ?.getAttribute("data-ui-state"),
      ).toBe("idle");
    } finally {
      await view.unmount();
    }
  }, 20_000);

  it("draft-restore-40-lines: clamps at eight rows and never scrolls to the caret", async () => {
    const server = chatServer();
    globalThis.fetch = server.fetch;
    const text = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
    await act(async () => {
      useDraftStore.getState().setText(1, text);
    });
    const view = await mountComposer(1);
    try {
      const input = view.input();
      if (!input) throw new Error("missing textarea");
      expect(input.value.split("\n")).toHaveLength(40);
      expect(input.style.maxHeight).toBe(AUTOSIZE_MAX_HEIGHT_CSS);
      expect(input.style.overflowY).toBe("auto");
      // Restore never takes focus and never moves the caret (C-8).
      expect(document.activeElement).not.toBe(input);
      expect(input.scrollTop).toBe(0);

      // Measure it as a 40-line body: the write is the eight-row clamp.
      Object.defineProperty(input, "scrollHeight", { configurable: true, value: 900 });
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
      });
      const style = getComputedStyle(input);
      const px = (value: string): number => {
        const parsed = Number.parseFloat(value);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
      };
      const lineHeight = px(style.lineHeight) || px(style.fontSize) * 1.5 || 16 * 1.5;
      const padding = px(style.paddingTop) + px(style.paddingBottom);
      const eightRowCap = Math.round(
        Math.min(
          window.innerHeight * AUTOSIZE_MAX_VIEWPORT_RATIO,
          lineHeight * AUTOSIZE_MAX_ROWS + padding,
        ),
      );
      const applied = Number.parseFloat(input.style.height);
      expect(applied).toBe(
        autosizeHeight({
          scrollHeight: 900,
          lineHeight,
          fontSize: px(style.fontSize),
          paddingTop: px(style.paddingTop),
          paddingBottom: px(style.paddingBottom),
          viewportHeight: window.innerHeight,
        }),
      );
      expect(applied).toBe(Math.max(Math.round(lineHeight + padding), eightRowCap));
      expect(applied).toBeLessThan(900);
    } finally {
      await view.unmount();
    }
  }, 20_000);

  it("reports the reply phase and the dispatching override", async () => {
    const server = chatServer();
    let resolveReply: ((reply: FakeReply) => void) | undefined;
    server.route(
      "/chats/1/reply",
      () =>
        new Promise<FakeReply>((resolve) => {
          resolveReply = resolve;
        }),
    );
    globalThis.fetch = server.fetch;

    const attemptId = jobStore.openAttempt({ requestId: "queued-1", chatId: 1, kind: "reply" });
    const view = await mountComposer(1);
    try {
      const root = () => view.container.querySelector('[data-ui-surface="composer"]');
      expect(root()?.getAttribute("data-ui-state")).toBe("queued");

      await act(async () => {
        jobStore.remove(attemptId);
      });
      expect(root()?.getAttribute("data-ui-state")).toBe("idle");

      await act(async () => {
        useDraftStore.getState().setText(1, "in flight");
      });
      const send = view.container.querySelector<HTMLButtonElement>("[data-composer-send]");
      await act(async () => {
        send?.click();
      });
      await settle();
      expect(root()?.getAttribute("data-ui-state")).toBe("dispatching");

      await act(async () => {
        resolveReply?.({
          status: 202,
          body: { job: fakeJobView({ id: "job_new", chat_id: 1, state: "queued", phase: "queued" }) },
        });
      });
      await settle();
      expect(root()?.getAttribute("data-ui-state")).not.toBe("dispatching");
    } finally {
      await view.unmount();
    }
  });
});
