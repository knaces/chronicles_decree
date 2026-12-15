// @vitest-environment happy-dom
// The chat page (ui-remaining-surfaces.md Phase 2c). One mount composes the
// stream host, the composer, and the job surfaces into the workspace; the job
// poller is mounted once; a chat switch remounts the stream components (so the
// unkeyed `useChatStream` stream-UI state is never carried across chats); a
// non-numeric route id renders the unavailable state in place and fetches no
// chat.
//
// The fake HTTP surface is the one `jobs`/`chat` suites use, so "one poller" is
// asserted on real requests rather than on a private hook.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { jobStore } from "../../jobs/job-store";
import { shellKeyRegistry } from "../../shell/key-scope";
import { createFakeChatServer, fakeSnapshot } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { fakeJobView } from "../../test/job-fixtures";
import { surfaceHarness } from "../../test/surfaces";
import type { SurfaceHarness } from "../../test/surfaces";
import { ChatPage, numericChatId } from "./chat-page";

// `useChatStream` and `ChatStream` each create a stream-UI store per mount; the
// spy is the direct evidence that a chat switch builds fresh stores instead of
// reusing the previous chat's expansion/scroll state.
const streamUiCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../state/stream-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/stream-ui")>();
  return {
    ...actual,
    createStreamUi: () => {
      streamUiCalls.count += 1;
      return actual.createStreamUi();
    },
  };
});

function install(chatIds: number[]): void {
  for (const id of chatIds) {
    server.route(`/chats/${id}`, () => ({
      body: {
        id,
        universe: "Test",
        created_at: 1,
        last_activity: 1,
        turns: 0,
        greetings: ["Welcome"],
      },
    }));
    server.route(`/chats/${id}/party`, () => ({ body: { party: [] } }));
    server.route(`/chats/${id}/sync`, () => ({
      body: fakeSnapshot({ history: [], current_turn: { anchor_id: 0, slots: [] } }),
    }));
    server.route(`/chats/${id}/turns`, () => ({
      body: { turns: [], has_more: false, next_before: 0 },
    }));
    server.route(`/chats/${id}/images`, () => ({
      body: { images: [], has_more: false, next_before: 0 },
    }));
    server.route(`/chats/${id}/jobs`, () => ({ body: { jobs: [] } }));
    server.sse(`/chats/${id}/sync/events`);
  }
  server.route("/characters", () => ({ body: { characters: [] } }));
  server.route("/connections", () => ({ body: { connections: [] } }));
  server.route("/quickreplies", () => ({ body: { quick_replies: [] } }));
  server.route("/tokens", () => ({ body: { tokens: 0, encoding: "cl100k_base" } }));
  server.route("/user", () => ({ body: {} }));
}

let server: FakeChatServer;
let queryClient: QueryClient;
let container: HTMLDivElement;
let root: Root | null;
let harness: SurfaceHarness | null = null;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(check);
  });
}

async function draw(chatId: string): Promise<void> {
  const element: ReactElement = (
    <AppProviders>
      <QueryClientProvider client={queryClient}>
        <ChatPage chatId={chatId} />
      </QueryClientProvider>
    </AppProviders>
  );
  await act(async () => {
    root?.render(element);
  });
  await settle();
}

async function mount(chatId: string): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await draw(chatId);
}

const streamRoot = (): HTMLElement | null =>
  container.querySelector<HTMLElement>('[data-ui-surface="chat-stream"]');
const requestCount = (path: string): number =>
  server.requests.filter((request) => request.path === path).length;

beforeEach(() => {
  streamUiCalls.count = 0;
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  harness?.dispose();
  harness = null;
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("numericChatId", () => {
  it("accepts only the positive integers the chat stack can address", () => {
    expect(numericChatId("1")).toBe(1);
    expect(numericChatId("0042")).toBe(42);
    expect(numericChatId("a-b")).toBeNull();
    expect(numericChatId("0")).toBeNull();
    expect(numericChatId("1.5")).toBeNull();
    expect(numericChatId("")).toBeNull();
  });
});

describe("ChatPage", () => {
  it("composes the stream, the composer, and the job surfaces once", async () => {
    install([1]);
    // A terminal record makes the dock a third visible region.
    await act(async () => {
      jobStore.mergeSnapshot([fakeJobView({ id: "job_done", chat_id: 1, state: "done", phase: "done" })]);
    });
    await mount("1");
    await waitFor(() => expect(streamRoot()).not.toBeNull());

    const page = container.querySelector('[data-ui-surface="chat-page"]');
    expect(page).not.toBeNull();
    expect(page?.getAttribute("data-ui-chat-id")).toBe("1");
    expect(container.querySelectorAll('[data-ui-surface="chat-stream"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-ui-surface="composer"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-ui-surface="job-dock"]')).toHaveLength(1);
    // No fixed region and no second scrolling container in the page's own shell.
    expect((page as HTMLElement).style.position).not.toBe("fixed");
  });

  it("mounts exactly one job poller for the chat", async () => {
    install([1]);
    await mount("1");
    await waitFor(() => expect(streamRoot()).not.toBeNull());

    // One focus event drives every mounted poller. A second holder would answer
    // it with a second `/chats/1/jobs` read; `ChatStreamHost` only feeds the job
    // store from the snapshot and takes a refcounted stream lease.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(requestCount("/chats/1/jobs")).toBe(1));
    await settle();
    expect(requestCount("/chats/1/jobs")).toBe(1);
  });

  it("registers the chat key bindings while mounted and drops them on unmount", async () => {
    install([1]);
    await mount("1");
    await waitFor(() => expect(streamRoot()).not.toBeNull());

    const ids = shellKeyRegistry.bindings().map((binding) => binding.id);
    expect(ids).toContain("composer.commit");
    expect(ids).toContain("jobs.toggleDock");

    await act(async () => {
      root?.unmount();
    });
    root = null;
    const after = shellKeyRegistry.bindings().map((binding) => binding.id);
    expect(after).not.toContain("composer.commit");
    expect(after).not.toContain("jobs.toggleDock");
  });

  it("remounts the chat surfaces on an id change and keeps no stream state", async () => {
    install([1, 2]);
    await mount("1");
    await waitFor(() => expect(streamRoot()).not.toBeNull());

    const first = streamRoot();
    const createdForOne = streamUiCalls.count;
    expect(first).not.toBeNull();
    expect(createdForOne).toBeGreaterThan(0);

    await draw("2");
    await waitFor(() => expect(streamRoot()).not.toBeNull());

    const second = streamRoot();
    expect(second).not.toBe(first);
    expect(first !== null && container.contains(first)).toBe(false);
    // Fresh stream-UI stores, not the previous chat's expansion/scroll state.
    expect(streamUiCalls.count).toBeGreaterThan(createdForOne);
  });

  it("enables Starred and opens the chat starred window through the one opener", async () => {
    install([1]);
    harness = surfaceHarness();
    await mount("1");
    await waitFor(() => expect(streamRoot()).not.toBeNull());

    const control = container.querySelector<HTMLButtonElement>('[data-composer-control="starred"]');
    expect(control).not.toBeNull();
    expect(control?.disabled).toBe(false);
    await act(async () => {
      control?.click();
    });
    await waitFor(() => {
      expect(harness?.manager.snapshot().open ?? []).toContain("starred@chat:1");
    });
    expect(harness?.manager.snapshot().host["starred@chat:1"]).toBe("window");
    expect(harness?.tabs.snapshot().hosts["starred@chat:1"]).toBe("window");
  });

  it("renders the unavailable state for a non-numeric id and fetches no chat", async () => {
    install([1]);
    const before = window.location.pathname;
    await mount("a-b");
    await settle();

    const page = container.querySelector<HTMLElement>('[data-ui-surface="chat-page"]');
    expect(page).not.toBeNull();
    expect(page?.querySelector('[data-ui-state="empty"]')).not.toBeNull();
    expect(page?.textContent).toContain("This chat cannot be opened");
    expect(container.querySelector('[data-ui-surface="chat-stream"]')).toBeNull();
    expect(container.querySelector('[data-ui-surface="composer"]')).toBeNull();
    // No redirect, no throw, no chat read behind the state.
    expect(window.location.pathname).toBe(before);
    expect(server.requests.some((request) => request.path.startsWith("/chats/"))).toBe(false);
  });
});
