// @vitest-environment happy-dom
// Composer send edges (ui-composer-jobs.md C-9, C-10, 5.9.1; section 11
// Phase 3 rows `send-completes-while-typing`, `chat-switch-during-accepted`,
// `send-stop-and-send-waits-terminal`, `stop-and-send-seals-at-boundary`,
// `send-transport-exhausted-keeps-draft`).

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createFakeChatServer, fakeSnapshot } from "../../test/chat-server";
import type { FakeReply } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { jobStore } from "../../jobs/job-store";
import { useChatSync, useChatTurnPages } from "../data/use-chat-queries";
import { readPendingBoundary } from "../state/reply-job";
import { ChatComposer } from "./composer";
import { useDraftStore } from "./draft-store";
import { useComposerPrefs } from "./use-composer-data";

const originalFetch = globalThis.fetch;

function chatServer(): ReturnType<typeof createFakeChatServer> {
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
  // Confirm off: the Stop & Send ordering is what these rows assert.
  server.route("/user", () => ({
    body: { name: "Ann", config: { composer: { confirm_cancel: false } } },
  }));
  return server;
}

function replyCount(server: ReturnType<typeof createFakeChatServer>): number {
  return server.requests.filter((request) => request.method === "POST" && request.path === "/chats/1/reply")
    .length;
}

function requestCount(server: ReturnType<typeof createFakeChatServer>, path: string): number {
  return server.requests.filter((request) => request.path === path).length;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function QueryProbe({ chatId }: { chatId: number }): null {
  useChatSync(chatId);
  useChatTurnPages(chatId);
  return null;
}

async function waitFor(check: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(check);
  });
}

async function mountComposer(chatId: number, extra?: ReactElement) {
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
              {extra}
              <ChatComposer chatId={nextChatId} />
            </QueryClientProvider>
          </ModalsProvider>
        </MantineProvider>,
      );
    });
    await settle();
  };
  await draw(chatId);
  return {
    container,
    client,
    draw,
    input: () => container.querySelector<HTMLTextAreaElement>("[data-composer-input]"),
    root: () => container.querySelector('[data-ui-surface="composer"]'),
    async clickSend() {
      const button = container.querySelector<HTMLButtonElement>("[data-composer-send]");
      await act(async () => {
        button?.click();
      });
      await settle();
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function resetState(): void {
  // A terminal event retires the controller's per-chat attempt; replay one for
  // any record an aborted test left live so the next file-level send is clean.
  for (const id of [...jobStore.getState().order]) {
    const record = jobStore.getState().byId[id];
    if (!record?.requestId) continue;
    if (record.phase !== "queued" && record.phase !== "running") continue;
    jobStore.failAttempt(record.requestId, "test cleanup", false);
  }
  jobStore.mergeSnapshot([
    fakeJobView({ id: "job_1", chat_id: 1, state: "done", phase: "done" }),
    fakeJobView({ id: "job_2", chat_id: 2, state: "done", phase: "done" }),
  ]);
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  useDraftStore.setState({ byChat: {}, activeChat: null });
  useComposerPrefs.setState({ sendImmediately: [] });
}

/** A terminal `job_done` is the event that retires the attempt record. */
async function finishJob(id: string, chatId = 1): Promise<void> {
  await act(async () => {
    jobStore.applyFrame("job_done", {
      job_id: id,
      job: fakeJobView({ id, chat_id: chatId, state: "done", phase: "done" }),
    });
  });
  await settle();
}

beforeEach(() => {
  resetState();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetState();
  document.body.innerHTML = "";
});

describe("composer send edges", { timeout: 20_000 }, () => {
  it("send-completes-while-typing: an accept never clears a newer draft", async () => {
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
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "first message");
      });
      await view.clickSend();
      expect(replyCount(server)).toBe(1);

      // The user keeps typing while the POST is in flight.
      await act(async () => {
        useDraftStore.getState().setText(1, "second message");
      });
      resolveReply?.({
        status: 202,
        body: { job: fakeJobView({ id: "job_typed", chat_id: 1, state: "queued", phase: "queued" }) },
      });
      await settle();

      expect(view.input()?.value).toBe("second message");
      expect(useDraftStore.getState().byChat["1"]?.text).toBe("second message");
    } finally {
      await finishJob("job_typed");
      await view.unmount();
    }
  });

  it("chat-switch-during-accepted: chat B opens with its own clean draft and state", async () => {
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
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "hello chat one");
      });
      await view.clickSend();
      resolveReply?.({
        status: 202,
        body: { job: fakeJobView({ id: "job_c1", chat_id: 1, state: "queued", phase: "queued" }) },
      });
      await settle();
      expect(view.root()?.getAttribute("data-ui-state")).toBe("queued");

      await view.draw(2);
      expect(view.input()?.value).toBe("");
      expect(useDraftStore.getState().byChat["2"]).toBeUndefined();
      expect(view.root()?.getAttribute("data-ui-state")).toBe("idle");
      expect(view.container.querySelector('[data-ui-surface="composer-alert"]')).toBeNull();

      // Chat A's live job is still its own when the user switches back.
      await view.draw(1);
      expect(view.root()?.getAttribute("data-ui-state")).toBe("queued");
      expect(view.input()?.value).toBe("");
    } finally {
      await finishJob("job_c1");
      await view.unmount();
    }
  });

  it("send-stop-and-send-waits-terminal: dispatch only after the cancelled job is terminal", async () => {
    const server = chatServer();
    server.route("/chats/1/reply", () => ({
      status: 202,
      body: { job: fakeJobView({ id: "job_next", chat_id: 1, state: "queued", phase: "queued" }) },
    }));
    server.route("/chats/1/jobs/job_live/cancel", () => ({ status: 204 }));
    globalThis.fetch = server.fetch;
    await act(async () => {
      jobStore.mergeSnapshot([
        fakeJobView({ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }),
      ]);
    });
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "next message");
      });
      expect(
        view.container.querySelector<HTMLButtonElement>("[data-composer-send]")?.textContent,
      ).toContain("Stop & Send");

      await view.clickSend();
      expect(requestCount(server, "/chats/1/jobs/job_live/cancel")).toBe(1);
      // Nothing is dispatched while the stop is in flight.
      expect(replyCount(server)).toBe(0);

      await act(async () => {
        jobStore.applyFrame("cancelled", { job_id: "job_live" });
      });
      await settle();
      expect(replyCount(server)).toBe(1);
      expect(server.requests.at(-1)?.body).toEqual({
        text: "next message",
        request_id: expect.any(String),
      });
    } finally {
      await finishJob("job_next");
      await view.unmount();
    }
  });

  it("composer-stop-refetches-turns-and-sync", async () => {
    const server = chatServer();
    server.route("/chats/1/sync", () => ({
      body: fakeSnapshot({ epoch: 1, seq: 1, current_turn: { anchor_id: 0, slots: [] } }),
    }));
    server.route("/chats/1/turns", () => ({
      body: { turns: [], has_more: false, next_before: 0 },
    }));
    server.route("/chats/1/jobs/job_live/cancel", () => ({ status: 204 }));
    globalThis.fetch = server.fetch;
    await act(async () => {
      jobStore.mergeSnapshot([
        fakeJobView({ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }),
      ]);
    });
    const view = await mountComposer(1, <QueryProbe chatId={1} />);
    try {
      await waitFor(() => expect(view.client.getQueryData(["user"])).toBeDefined());
      await waitFor(() => expect(requestCount(server, "/chats/1/turns")).toBe(1));
      await waitFor(() => expect(requestCount(server, "/chats/1/sync")).toBe(1));
      const turnsBefore = requestCount(server, "/chats/1/turns");
      const syncBefore = requestCount(server, "/chats/1/sync");

      expect(
        view.container.querySelector("[data-composer-send]")?.textContent,
      ).toContain("Stop");
      await view.clickSend();

      expect(requestCount(server, "/chats/1/jobs/job_live/cancel")).toBe(1);
      await waitFor(() => expect(requestCount(server, "/chats/1/turns")).toBe(turnsBefore + 1));
      await waitFor(() => expect(requestCount(server, "/chats/1/sync")).toBe(syncBefore + 1));
    } finally {
      await view.unmount();
    }
  });

  it("stop-and-send-invalidates-turns-and-sync-after-cancel", async () => {
    const server = chatServer();
    server.route("/chats/1/sync", () => ({
      body: fakeSnapshot({ epoch: 1, seq: 1, current_turn: { anchor_id: 0, slots: [] } }),
    }));
    server.route("/chats/1/turns", () => ({
      body: { turns: [], has_more: false, next_before: 0 },
    }));
    server.route("/chats/1/reply", () => ({
      status: 202,
      body: {
        job: fakeJobView({ id: "job_next", chat_id: 1, state: "queued", phase: "queued" }),
      },
    }));
    server.route("/chats/1/jobs/job_live/cancel", () => ({ status: 204 }));
    globalThis.fetch = server.fetch;
    await act(async () => {
      jobStore.mergeSnapshot([
        fakeJobView({ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }),
      ]);
    });
    const view = await mountComposer(1, <QueryProbe chatId={1} />);
    try {
      await waitFor(() => expect(view.client.getQueryData(["user"])).toBeDefined());
      await waitFor(() => expect(requestCount(server, "/chats/1/turns")).toBe(1));
      await waitFor(() => expect(requestCount(server, "/chats/1/sync")).toBe(1));
      const turnsBefore = requestCount(server, "/chats/1/turns");
      const syncBefore = requestCount(server, "/chats/1/sync");

      await act(async () => {
        useDraftStore.getState().setText(1, "next message");
      });
      await view.clickSend();

      expect(requestCount(server, "/chats/1/jobs/job_live/cancel")).toBe(1);
      await waitFor(() => expect(requestCount(server, "/chats/1/turns")).toBe(turnsBefore + 1));
      await waitFor(() => expect(requestCount(server, "/chats/1/sync")).toBe(syncBefore + 1));
      // The cancel invalidation fires before the replacement send dispatches.
      expect(replyCount(server)).toBe(0);

      await act(async () => {
        jobStore.applyFrame("cancelled", { job_id: "job_live" });
      });
      await settle();
      expect(replyCount(server)).toBe(1);
    } finally {
      await finishJob("job_next");
      await view.unmount();
    }
  });

  it("stop-and-send-seals-at-boundary: the prior turn stays short, the new boundary is only new text", async () => {
    const server = chatServer();
    let replies = 0;
    server.route("/chats/1/reply", () => {
      replies += 1;
      return {
        status: 202,
        body: {
          job:
            replies === 1
              ? fakeJobView({ id: "job_old", chat_id: 1, state: "running", phase: "streaming" })
              : fakeJobView({ id: "job_new", chat_id: 1, state: "queued", phase: "queued" }),
        },
      };
    });
    server.route("/chats/1/jobs/job_old/cancel", () => ({ status: 204 }));
    globalThis.fetch = server.fetch;
    const view = await mountComposer(1);
    try {
      // First turn: accepted and sealed by its own running state.
      await act(async () => {
        useDraftStore.getState().setText(1, "old message");
      });
      await view.clickSend();
      expect(replies).toBe(1);
      expect(useDraftStore.getState().byChat["1"]).toBeUndefined();

      // Stop & Send with the new text.
      await act(async () => {
        useDraftStore.getState().setText(1, "new message");
      });
      await view.clickSend();
      expect(requestCount(server, "/chats/1/jobs/job_old/cancel")).toBe(1);
      expect(replies).toBe(1);

      await act(async () => {
        jobStore.applyFrame("cancelled", { job_id: "job_old" });
      });
      await settle();
      expect(replies).toBe(2);

      // The stopped turn is kept as written: nothing restores its text, and
      // the new dispatch never re-sends it.
      expect(view.container.querySelector('[data-ui-surface="composer-alert"]')).toBeNull();
      expect(useDraftStore.getState().byChat["1"]).toBeUndefined();
      expect(server.requests.at(-1)?.body).toEqual({
        text: "new message",
        request_id: expect.any(String),
      });
      expect(readPendingBoundary(1)).toEqual({
        requestId: expect.any(String),
        text: "new message",
      });

      // The new attempt is unsealed, so its cancel restores only its own text.
      await act(async () => {
        jobStore.applyFrame("cancelled", { job_id: "job_new" });
      });
      expect(useDraftStore.getState().byChat["1"]?.text).toBe("new message");
    } finally {
      await view.unmount();
    }
  });

  it("send-transport-exhausted-keeps-draft: inline error with the request id, text and unconfirmed record kept", async () => {
    const server = chatServer();
    server.route("/chats/1/reply", () => ({ status: 503, body: { error: "upstream down" } }));
    globalThis.fetch = server.fetch;
    const view = await mountComposer(1);
    try {
      await act(async () => {
        useDraftStore.getState().setText(1, "keep me");
      });
      await view.clickSend();
      // Three tries with the 500 ms + 1000 ms backoff before the last answer.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_800));
      });
      await settle();

      expect(replyCount(server)).toBe(3);
      const ids = server.requests
        .filter((request) => request.path === "/chats/1/reply")
        .map((request) => (request.body as { request_id: string }).request_id);
      expect(new Set(ids).size).toBe(1);

      expect(view.input()?.value).toBe("keep me");
      const alert = view.container.querySelector('[data-ui-surface="composer-alert"]');
      expect(alert?.getAttribute("data-alert-kind")).toBe("error");
      expect(alert?.querySelector("[data-ui-request-id]")?.textContent).toBe(ids[0]);
      const record = jobStore.getState().byId[`attempt:${ids[0]}`];
      expect(record?.phase).toBe("error");
      expect(record?.phaseLabel).toBe("unconfirmed");
    } finally {
      await view.unmount();
    }
  });
});
