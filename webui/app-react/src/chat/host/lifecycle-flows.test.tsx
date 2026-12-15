// @vitest-environment happy-dom
// Chat stream B2 exit flows (ui-chat-stream.md 8, 8.1, 9 Phase B2, 10). The host
// is mounted against the fake chat HTTP surface: the snapshot seeds the overlay,
// the terminal job states drive the turn notice, the B2 menu actions go through
// the one fake server seam, and every mutation is asserted on the request body
// plus the refetched rows. Nothing here edits `state.rows` from the client path:
// only the fake server mutates, and every mutation bumps `state.seq` so the
// refetched snapshot reseeds the overlay (`use-chat-sync.ts`).
//
// Case names are the traceability ids of the B2 exit-flow table.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { ChatComposer } from "../composer/composer";
import { ChatStreamHost } from "./chat-stream-host";
import { chatKeys } from "../data/keys";
import type { TurnPages } from "../data/paging";
import { peekChatOverlay } from "../data/use-chat-queries";
import { jobStore } from "../../jobs/job-store";
import { fakeJobView } from "../../test/job-fixtures";
import type {
  ChatSyncSnapshot,
  ChatTurn,
  JobState,
  JobView,
  SyncSlot,
  TurnWindowPage,
} from "../data/wire";
import {
  createFakeChatServer,
  fakeSlot,
  fakeSnapshot,
} from "../../test/chat-server";
import type { FakeChatServer, FakeRequest } from "../../test/chat-server";

interface StreamState {
  rows: ChatTurn[];
  anchorId: number;
  slots: SyncSlot[];
  seq: number;
  jobs: JobView[];
  greetings: string[];
  greetingIndex: number;
}

function emptyState(): StreamState {
  return {
    rows: [],
    anchorId: 0,
    slots: [],
    seq: 0,
    jobs: [],
    greetings: [],
    greetingIndex: 0,
  };
}

function userRow(id: number, position: number, text: string): ChatTurn {
  return {
    id,
    ts: 1,
    role: "user",
    member: 0,
    text,
    position,
    compressed: false,
    meta: { owner_kind: "user" },
  };
}

function replyRow(
  id: number,
  position: number,
  text: string,
  slot = "main",
  member: number | null = null,
  stale = false,
): ChatTurn {
  return {
    id,
    ts: 1,
    role: "assistant",
    member,
    text,
    position,
    compressed: false,
    meta: { slot, prompt: { stale } },
  };
}

function greetingRow(id: number, position: number, text: string): ChatTurn {
  return {
    id,
    ts: 1,
    role: "assistant",
    member: null,
    text,
    position,
    compressed: false,
    meta: { owner_kind: "greeting", system: true },
  };
}

function newestFirst(rows: readonly ChatTurn[]): ChatTurn[] {
  return [...rows].sort((a, b) => b.position - a.position || b.id - a.id);
}

function snapshotOf(state: StreamState): ChatSyncSnapshot {
  return fakeSnapshot({
    seq: state.seq,
    history: newestFirst(state.rows),
    current_turn: { anchor_id: state.anchorId, slots: state.slots },
    ...(state.jobs.length > 0 ? { jobs: state.jobs } : {}),
  });
}

function pageOf(state: StreamState): TurnWindowPage {
  return { turns: newestFirst(state.rows), has_more: false, next_before: 0 };
}

let server: FakeChatServer;
let queryClient: QueryClient;
let state: StreamState;
let container: HTMLDivElement;
let root: Root | null;

/** The one fake-server mutation path: drop a row, its slots, and reseed. */
function removeRow(id: number): void {
  state.rows = state.rows.filter((row) => row.id !== id);
  state.slots = state.slots.filter((slot) => slot.committed !== id);
  state.seq += 1;
}

function install(): void {
  server.route("/chats/1", (request) => {
    if (request.method === "PATCH") {
      const body = request.body as { greeting_index?: number };
      const index = body.greeting_index;
      if (typeof index === "number") {
        state.greetingIndex = index;
        const text = state.greetings[index];
        if (text !== undefined) {
          state.rows = state.rows.map((row, at) => (at === 0 ? { ...row, text } : row));
        }
        state.seq += 1;
      }
      return { status: 204 };
    }
    return {
      body: {
        id: 1,
        universe: "test",
        created_at: 1,
        last_activity: 1,
        turns: state.rows.length,
        greetings: state.greetings,
        greeting_index: state.greetingIndex,
      },
    };
  });
  server.route("/chats/1/party", () => ({
    body: { party: [{ id: 2, persona: 20 }, { id: 3, persona: 30 }] },
  }));
  server.route("/characters", () => ({
    body: { characters: [{ id: 20, name: "Mira" }, { id: 30, name: "Jax" }] },
  }));
  server.route("/chats/1/sync", () => ({ body: snapshotOf(state) }));
  server.route("/chats/1/turns", () => ({ body: pageOf(state) }));
  server.route("/chats/1/images", () => ({
    body: { images: [], has_more: false, next_before: 0 },
  }));
  server.sse("/chats/1/sync/events");
}

/** Removes every job record: the store is one module singleton. */
function resetJobs(): void {
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
}

/**
 * Seeds one reply job into the store and the snapshot: an accepted attempt
 * carries the client request id the turn notice reports.
 */
function seedJob(id: string, phase: JobState, requestId?: string): JobView {
  const view = fakeJobView({ id, state: phase, phase });
  if (requestId === undefined) {
    jobStore.mergeSnapshot([view]);
  } else {
    jobStore.openAttempt({ requestId, chatId: 1, kind: "reply" });
    jobStore.acceptAttempt(requestId, view);
  }
  state.jobs = [view];
  return view;
}

/** Arms the next `/chats/1/sync` read behind a deferred resolution. */
function gateSync(): () => void {
  let release: (() => void) | null = null;
  let armed = true;
  server.route("/chats/1/sync", async () => {
    if (armed) {
      armed = false;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return { body: snapshotOf(state) };
  });
  return () => {
    release?.();
  };
}

async function tick(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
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

async function emit(name: string, data: unknown): Promise<void> {
  state.seq += 1;
  await act(async () => {
    server.emit(name, state.seq, data);
  });
  await tick();
}

async function mountHost(chatId = 1): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const element: ReactElement = (
    <AppProviders>
      <QueryClientProvider client={queryClient}>
        <ChatStreamHost chatId={chatId} queryClient={queryClient} />
      </QueryClientProvider>
    </AppProviders>
  );
  await act(async () => {
    root?.render(element);
  });
  await waitFor(() =>
    expect(container.querySelector('[data-ui-surface="chat-stream"]')).not.toBeNull(),
  );
}

async function mountHostWithComposer(chatId = 1): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const element: ReactElement = (
    <AppProviders>
      <QueryClientProvider client={queryClient}>
        <ChatStreamHost chatId={chatId} queryClient={queryClient} />
        <ChatComposer chatId={chatId} />
      </QueryClientProvider>
    </AppProviders>
  );
  await act(async () => {
    root?.render(element);
  });
  await waitFor(() =>
    expect(container.querySelector('[data-ui-surface="chat-stream"]')).not.toBeNull(),
  );
}

async function unmountHost(): Promise<void> {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
}

function nodes<T extends HTMLElement = HTMLElement>(selector: string): T[] {
  return Array.from(container.querySelectorAll<T>(selector));
}

const boundaries = (): HTMLElement[] => nodes('[data-ui-surface="chat-boundary"]');
const placeholders = (): HTMLElement[] => nodes("[data-stream-placeholder]");
const notices = (): HTMLElement[] =>
  nodes('[data-ui-surface="chat-turn-notice"][data-ui-state="error"]');

function messageRows(): string[] {
  return nodes('[data-role="message"]').map(
    (node) => node.getAttribute("data-stream-row") ?? "",
  );
}

function messageRow(id: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `[data-role="message"][data-stream-row="${id}"]`,
  );
}

function boundary(id: number): HTMLElement | null {
  return boundaries().find(
    (node) => node.getAttribute("data-stream-row") === String(id),
  ) ?? null;
}

/** Message row ids inside one turn group, in DOM order. */
function turnRows(turnKey: string): string[] {
  const turn = container.querySelector<HTMLElement>(`[data-stream-turn="${turnKey}"]`);
  return Array.from(
    turn?.querySelectorAll<HTMLElement>('[data-role="message"]') ?? [],
  ).map((node) => node.getAttribute("data-stream-row") ?? "");
}

function streamRoot(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-ui-surface="chat-stream"]');
}

function emptyTail(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-ui-surface="chat-empty-tail"]');
}

function syncBanner(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-ui-surface="chat-sync-banner"]');
}

function requests(path: string, method?: string): FakeRequest[] {
  return server.requests.filter(
    (request) => request.path === path && (method === undefined || request.method === method),
  );
}

/** The open dialog (confirm modals render into `document.body`). */
function dialogNode(): HTMLElement | null {
  const dialogs = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'));
  return dialogs.length > 0 ? dialogs[dialogs.length - 1] ?? null : null;
}

/** One menu entry (or any button) by trimmed text; the kebab and the pointer
 * menu render the identical list, so one lookup covers both. */
function menuItem(text: string): HTMLElement | null {
  return (
    Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="menuitem"], button'),
    ).find((node) => (node.textContent ?? "").trim() === text) ?? null
  );
}

function confirmButton(label: string): HTMLButtonElement | null {
  const scope: ParentNode = dialogNode() ?? document.body;
  return (
    Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
      (node) => (node.textContent ?? "").trim() === label,
    ) ?? null
  );
}

function isEnabled(node: HTMLElement | null): boolean {
  if (!node) return false;
  if (node.getAttribute("aria-disabled") === "true") return false;
  if (node.getAttribute("data-disabled") === "true") return false;
  return !(node as HTMLButtonElement).disabled;
}

async function openMessageMenu(rowId: number): Promise<void> {
  await waitFor(() => expect(messageRow(rowId)).not.toBeNull());
  await act(async () => {
    messageRow(rowId)
      ?.querySelector<HTMLButtonElement>('[aria-label="Message actions"]')
      ?.click();
  });
}

async function openBoundaryMenu(id: number): Promise<void> {
  await waitFor(() => expect(boundary(id)).not.toBeNull());
  await act(async () => {
    boundary(id)
      ?.querySelector<HTMLButtonElement>('[aria-label="Message actions"]')
      ?.click();
  });
}

async function openTailMenu(turnKey: string): Promise<void> {
  const turn = container.querySelector<HTMLElement>(`[data-stream-turn="${turnKey}"]`);
  await act(async () => {
    turn?.querySelector<HTMLButtonElement>('[aria-label="Tail actions"]')?.click();
  });
}

async function chooseMenu(label: string): Promise<void> {
  await waitFor(() => expect(menuItem(label)).not.toBeNull());
  await act(async () => {
    menuItem(label)?.click();
  });
}

async function pressConfirm(label: string): Promise<void> {
  await waitFor(() => expect(confirmButton(label)).not.toBeNull());
  await act(async () => {
    confirmButton(label)?.click();
  });
}

beforeEach(() => {
  state = emptyState();
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } },
  });
  install();
  resetJobs();
});

afterEach(async () => {
  await unmountHost();
  document.body.innerHTML = "";
  queryClient.clear();
  resetJobs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("chat stream B2 lifecycle flows", () => {
  it("F10_stop-completes", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "half")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        pending: true,
        candidates: [{ id: "cand-1", text: "half" }],
      }),
    ];
    server.route("/chats/1/jobs/job-1/cancel", () => ({ status: 204 }));
    seedJob("job-1", "running", "req-1");

    await mountHost();
    await waitFor(() => expect(container.querySelector("[data-stream-stop]")).not.toBeNull());

    const syncBefore = requests("/chats/1/sync").length;
    await act(async () => {
      container.querySelector<HTMLElement>("[data-stream-stop]")?.click();
    });
    await waitFor(() =>
      expect(requests("/chats/1/jobs/job-1/cancel", "POST")).toHaveLength(1),
    );
    // The stop handler refetches fire-and-forget; the cancelled frame lands
    // after that refetch so the snapshot cannot revive the running phase.
    await waitFor(() => expect(requests("/chats/1/sync").length).toBeGreaterThan(syncBefore));
    await tick();

    await act(async () => {
      jobStore.applyFrame("cancelled", { job_id: "job-1" });
    });
    await waitFor(() =>
      expect(container.querySelector('[data-turn-notice="cancelled"]')).not.toBeNull(),
    );

    expect(container.textContent).toContain("half");
    expect(placeholders()).toHaveLength(0);
    expect(container.textContent).not.toContain("Stale");
    expect(container.textContent).not.toContain("Partial");
    expect(container.textContent).not.toContain("Stopped");
    expect(streamRoot()?.getAttribute("data-ui-state")).not.toBe("error");
  });

  it("composer-stop-commits-prefix-as-query-card", async () => {
    state.rows = [userRow(10, 1000, "prompt")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        position: 2000,
        pending: true,
        candidates: [{ id: "main:1", text: "half" }],
      }),
    ];
    seedJob("job-1", "running", "req-1");
    server.route("/chats/1/jobs/job-1/cancel", () => {
      state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 2000, "half")];
      state.slots = [
        fakeSlot({ key: "user", committed: 10, position: 1000 }),
        fakeSlot({
          key: "main",
          committed: 11,
          position: 2000,
          candidates: [{ id: "main:1:11", text: "half" }],
        }),
      ];
      state.seq += 1;
      return { status: 204 };
    });
    server.route("/connections", () => ({ body: { connections: [] } }));
    server.route("/quickreplies", () => ({ body: { quick_replies: [] } }));
    server.route("/tokens", () => ({ body: { tokens: 4, encoding: "cl100k_base" } }));
    server.route("/user", () => ({
      body: { name: "Ann", config: { composer: { confirm_cancel: false } } },
    }));

    await mountHostWithComposer();
    await waitFor(() =>
      expect(container.querySelector('[data-ui-surface="composer"]')).not.toBeNull(),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-stream-live="true"]')).not.toBeNull(),
    );
    const turnsBefore = requests("/chats/1/turns").length;
    const syncBefore = requests("/chats/1/sync").length;

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-ui-surface="composer"] [data-composer-send]')
        ?.click();
    });
    await waitFor(() =>
      expect(requests("/chats/1/jobs/job-1/cancel", "POST")).toHaveLength(1),
    );
    await waitFor(() => expect(requests("/chats/1/turns").length).toBeGreaterThan(turnsBefore));
    await waitFor(() => expect(requests("/chats/1/sync").length).toBeGreaterThan(syncBefore));
    await waitFor(() => expect(messageRow(11)).not.toBeNull());

    // Once the refetched rows land, the committed prefix is an ordinary card.
    expect(messageRow(11)?.textContent).toContain("half");
    expect(messageRow(11)?.getAttribute("data-stream-live")).not.toBe("true");
    expect(container.querySelector('[data-stream-live="true"]')).toBeNull();
    expect(container.querySelector("[data-stream-placeholder]")).toBeNull();
    const cached = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    const cachedIds = cached?.pages.flatMap((page) => page.turns.map((turn) => turn.id)) ?? [];
    expect(cachedIds).toContain(11);
  });

  it("F10_failure-before-commit", async () => {
    state.rows = [userRow(10, 1000, "prompt")];
    state.anchorId = 10;
    state.slots = [fakeSlot({ key: "user", committed: 10, position: 1000 })];
    seedJob("job-1", "running", "req-1");

    await mountHost();
    await act(async () => {
      jobStore.applyFrame("error", { job_id: "job-1", error: "provider down" });
    });

    await waitFor(() => expect(notices()).toHaveLength(1));
    const notice = notices()[0] as HTMLElement;
    expect(notice.textContent).toContain("provider down");
    expect(notice.textContent).toContain("req-1");
    expect(boundary(10)).not.toBeNull();

    await waitFor(() => expect(emptyTail()).not.toBeNull());
    expect(container.textContent).toContain("Generate reply");
    expect(streamRoot()?.getAttribute("data-ui-state")).toBe("error");
    expect(placeholders()).toHaveLength(0);
  });

  it("F10_error-repair-menu", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "one")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [
          { id: "cand-1", text: "one" },
          { id: "cand-2", text: "two" },
        ],
      }),
    ];
    seedJob("job-1", "running", "req-1");

    await mountHost();
    await act(async () => {
      jobStore.applyFrame("error", { job_id: "job-1", error: "provider down" });
    });
    await waitFor(() =>
      expect(container.querySelector('[data-ui-action="repair"]')).not.toBeNull(),
    );
    await act(async () => {
      container.querySelector<HTMLElement>('[data-ui-action="repair"]')?.click();
    });

    for (const label of [
      "Previous variant",
      "Next variant",
      "Regenerate reply",
      "Regenerate this turn",
      "Delete turn",
    ]) {
      await waitFor(() => expect(menuItem(label)).not.toBeNull());
      expect(isEnabled(menuItem(label))).toBe(true);
    }
  });

  it("F24_delete-one-response", async () => {
    state.rows = [
      userRow(10, 1000, "first"),
      replyRow(11, 1500, "first reply"),
      userRow(20, 2000, "second"),
      replyRow(21, 3000, "second reply"),
    ];
    state.anchorId = 20;
    state.slots = [
      fakeSlot({ key: "user", committed: 20, position: 2000 }),
      fakeSlot({
        key: "main",
        committed: 21,
        position: 3000,
        candidates: [{ id: "cand-21", text: "second reply" }],
      }),
    ];
    server.route("/chats/1/turns/11", () => {
      removeRow(11);
      return { status: 204 };
    });

    await mountHost();
    await waitFor(() => expect(messageRow(11)).not.toBeNull());
    await openMessageMenu(11);
    await chooseMenu("Delete reply");
    await pressConfirm("Delete");

    await waitFor(() => expect(messageRow(11)).toBeNull());
    expect(messageRow(21)).not.toBeNull();
    expect(boundary(10)).not.toBeNull();
    expect(boundary(20)).not.toBeNull();
    expect(boundary(10)?.textContent).toContain("Turn 0");
    expect(boundary(20)?.textContent).toContain("Turn 1");
  });

  it("F22_delete-all-tail-broken", async () => {
    state.rows = [
      userRow(10, 1000, "prompt"),
      replyRow(11, 1500, "spine"),
      replyRow(12, 4000, "mira", "party:2", 2),
    ];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "cand-11", text: "spine" }],
      }),
      fakeSlot({
        key: "party:2",
        committed: 12,
        member: 2,
        position: 4000,
        candidates: [{ id: "cand-12", text: "mira" }],
      }),
    ];
    server.route("/chats/1/turns/12", () => {
      removeRow(12);
      return { status: 204 };
    });
    server.route("/chats/1/turns/11", () => {
      removeRow(11);
      return { status: 204 };
    });

    await mountHost();
    await waitFor(() => expect(messageRows()).toEqual(["11", "12"]));

    await openMessageMenu(12);
    await chooseMenu("Delete reply");
    await pressConfirm("Delete");
    await waitFor(() => expect(messageRow(12)).toBeNull());

    await openMessageMenu(11);
    await chooseMenu("Delete reply");
    await pressConfirm("Delete");

    await waitFor(() => expect(emptyTail()).not.toBeNull());
    expect(container.textContent).toContain("This chat ends with your message");
    expect(boundary(10)).not.toBeNull();
    expect(messageRows()).toEqual([]);
  });

  it("F8_delete-boundary-truncate", async () => {
    state.rows = [
      userRow(10, 1000, "first"),
      replyRow(11, 1500, "first reply"),
      userRow(20, 2000, "second"),
      replyRow(21, 3000, "second reply"),
    ];
    state.anchorId = 20;
    state.slots = [
      fakeSlot({ key: "user", committed: 20, position: 2000 }),
      fakeSlot({
        key: "main",
        committed: 21,
        position: 3000,
        candidates: [{ id: "cand-21", text: "second reply" }],
      }),
    ];
    server.route("/chats/1/turns/10", () => {
      removeRow(10);
      removeRow(11);
      return { status: 204 };
    });

    await mountHost();
    await waitFor(() => expect(boundaries()).toHaveLength(2));
    await openBoundaryMenu(10);
    await chooseMenu("Delete turn");

    await waitFor(() => expect(dialogNode()?.textContent ?? "").toContain("Delete this turn?"));
    expect(dialogNode()?.textContent ?? "").toContain("replies");
    await pressConfirm("Delete");

    await waitFor(() => expect(boundary(10)).toBeNull());
    await waitFor(() => expect(boundary(20)?.textContent).toContain("Turn 0"));
    expect(messageRow(21)).not.toBeNull();
  });

  it("F5_regenerate-last-reply", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "one")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [
          { id: "cand-1", text: "one" },
          { id: "cand-2", text: "two" },
        ],
      }),
    ];
    server.route("/chats/1/regenerate", () => {
      state.rows = [userRow(10, 1000, "prompt"), replyRow(12, 1500, "fresh")];
      state.slots = [
        fakeSlot({ key: "user", committed: 10, position: 1000 }),
        fakeSlot({
          key: "main",
          committed: 12,
          position: 1500,
          candidates: [{ id: "cand-12", text: "fresh" }],
        }),
      ];
      state.seq += 1;
      return { body: { job: { id: "job-x" } } };
    });

    await mountHost();
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")).not.toBeNull(),
    );
    await openBoundaryMenu(10);
    await chooseMenu("Regenerate reply");
    await pressConfirm("Regenerate");

    await waitFor(() => expect(requests("/chats/1/regenerate", "POST")).toHaveLength(1));
    const post = requests("/chats/1/regenerate", "POST")[0] as FakeRequest;
    expect(post.body).toEqual({ after_turn_id: 10 });
    expect(post.body).not.toHaveProperty("turn_id");

    await waitFor(() => expect(messageRow(12)).not.toBeNull());
    expect(messageRow(11)).toBeNull();
    expect(container.querySelector("[data-variant-count]")).toBeNull();
  });

  it("F20_regenerate-whole-turn-cascade", async () => {
    state.rows = [
      userRow(10, 1000, "prompt"),
      replyRow(11, 1500, "spine"),
      replyRow(12, 4000, "mira", "party:2", 2),
      replyRow(13, 5000, "follow", "universe:1"),
    ];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "cand-11", text: "spine" }],
      }),
      fakeSlot({
        key: "party:2",
        committed: 12,
        member: 2,
        position: 4000,
        candidates: [{ id: "cand-12", text: "mira" }],
      }),
      fakeSlot({
        key: "universe:1",
        committed: 13,
        position: 5000,
        candidates: [{ id: "cand-13", text: "follow" }],
      }),
    ];
    server.route("/chats/1/regenerate", () => {
      state.rows = [
        userRow(10, 1000, "prompt"),
        replyRow(21, 1500, "new spine"),
        replyRow(22, 4000, "new mira", "party:2", 2),
        replyRow(23, 5000, "new follow", "universe:1"),
      ];
      state.slots = [
        fakeSlot({ key: "user", committed: 10, position: 1000 }),
        fakeSlot({
          key: "main",
          committed: 21,
          position: 1500,
          candidates: [{ id: "cand-21", text: "new spine" }],
        }),
        fakeSlot({
          key: "party:2",
          committed: 22,
          member: 2,
          position: 4000,
          candidates: [{ id: "cand-22", text: "new mira" }],
        }),
        fakeSlot({
          key: "universe:1",
          committed: 23,
          position: 5000,
          candidates: [{ id: "cand-23", text: "new follow" }],
        }),
      ];
      state.seq += 1;
      return { body: { job: { id: "job-x" } } };
    });

    await mountHost();
    await waitFor(() => expect(messageRows()).toEqual(["11", "12", "13"]));
    await openTailMenu("turn:10");
    await chooseMenu("Regenerate this turn");
    await pressConfirm("Regenerate");

    await waitFor(() => expect(requests("/chats/1/regenerate", "POST")).toHaveLength(1));
    expect((requests("/chats/1/regenerate", "POST")[0] as FakeRequest).body).toEqual({
      after_turn_id: 10,
    });
    await waitFor(() => expect(messageRows()).toEqual(["21", "22", "23"]));
    expect(messageRow(11)).toBeNull();
    expect(boundary(10)?.textContent).toContain("Turn 0");
  });

  it("F21_regenerate-party-block", async () => {
    state.rows = [
      userRow(10, 1000, "prompt"),
      replyRow(11, 1500, "spine"),
      replyRow(12, 4000, "mira", "party:2", 2),
    ];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "cand-11", text: "spine" }],
      }),
      fakeSlot({
        key: "party:2",
        committed: 12,
        member: 2,
        position: 4000,
        candidates: [{ id: "cand-12", text: "mira" }],
      }),
    ];
    server.route("/chats/1/party/generate", () => {
      state.rows = state.rows.filter((row) => row.id !== 12);
      state.rows.push(replyRow(14, 4000, "new mira", "party:2", 2));
      state.slots = state.slots.map((slot) =>
        slot.key === "party:2"
          ? fakeSlot({
              key: "party:2",
              committed: 14,
              member: 2,
              position: 4000,
              candidates: [{ id: "cand-14", text: "new mira" }],
            })
          : slot,
      );
      state.seq += 1;
      return { body: { job: { id: "job-x" } } };
    });

    await mountHost();
    await waitFor(() => expect(messageRows()).toEqual(["11", "12"]));
    await openMessageMenu(11);
    await chooseMenu("Regenerate party block");
    await pressConfirm("Regenerate");

    await waitFor(() =>
      expect(requests("/chats/1/party/generate", "POST")).toHaveLength(1),
    );
    await waitFor(() => expect(messageRow(14)).not.toBeNull());
    expect(messageRow(11)).not.toBeNull();
    expect(messageRow(12)).toBeNull();
  });

  it("F22_generate-responses-broken", async () => {
    state.rows = [userRow(10, 1000, "prompt")];
    state.anchorId = 10;
    state.slots = [fakeSlot({ key: "user", committed: 10, position: 1000 })];
    server.route("/chats/1/regenerate", () => {
      state.rows.push(replyRow(11, 1500, "answer"));
      state.slots.push(
        fakeSlot({
          key: "main",
          committed: 11,
          position: 1500,
          candidates: [{ id: "cand-11", text: "answer" }],
        }),
      );
      state.seq += 1;
      return { body: { job: { id: "job-x" } } };
    });

    await mountHost();
    await waitFor(() => expect(emptyTail()).not.toBeNull());
    await act(async () => {
      container.querySelector<HTMLElement>('[data-ui-action="generate-reply"]')?.click();
    });

    await waitFor(() => expect(requests("/chats/1/regenerate", "POST")).toHaveLength(1));
    expect((requests("/chats/1/regenerate", "POST")[0] as FakeRequest).body).toEqual({
      after_turn_id: 10,
    });
    await waitFor(() => expect(messageRow(11)).not.toBeNull());
    expect(emptyTail()).toBeNull();
  });

  it("party-followup-commits-coalesce-into-one-turns-refetch", async () => {
    state.rows = [userRow(10, 1000, "prompt")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        position: 1500,
        pending: true,
        candidates: [{ id: "main:1", text: "new spine" }],
      }),
      fakeSlot({
        key: "party:2",
        member: 2,
        position: 4000,
        pending: true,
        candidates: [{ id: "party:2:1", text: "new mira" }],
      }),
      fakeSlot({
        key: "universe:1",
        position: 5000,
        pending: true,
        candidates: [{ id: "universe:1:1", text: "new follow" }],
      }),
    ];

    await mountHost();
    await waitFor(() => expect(boundaries()).toHaveLength(1));
    const turnsBefore = requests("/chats/1/turns").length;

    state.rows = [
      userRow(10, 1000, "prompt"),
      replyRow(11, 1500, "new spine"),
      replyRow(12, 4000, "new mira", "party:2", 2),
      replyRow(13, 5000, "new follow", "universe:1"),
    ];
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "main:1:11", text: "new spine" }],
      }),
      fakeSlot({
        key: "party:2",
        member: 2,
        committed: 12,
        position: 4000,
        candidates: [{ id: "party:2:1:12", text: "new mira" }],
      }),
      fakeSlot({
        key: "universe:1",
        committed: 13,
        position: 5000,
        candidates: [{ id: "universe:1:1:13", text: "new follow" }],
      }),
    ];

    // One burst: every stage publishes turn_committed + slot_complete without a
    // history_patch; the burst coalesces into a single turns refetch.
    await act(async () => {
      const frames: Array<[string, unknown]> = [
        ["turn_committed", { slot: "main", committed_id: 11, text: "new spine", position: 1500 }],
        ["slot_complete", { slot: "main", committed_id: 11, text: "new spine", position: 1500 }],
        [
          "turn_committed",
          {
            slot: "party:2",
            member: 2,
            committed_id: 12,
            text: "new mira",
            position: 4000,
          },
        ],
        [
          "slot_complete",
          {
            slot: "party:2",
            member: 2,
            committed_id: 12,
            text: "new mira",
            position: 4000,
          },
        ],
        [
          "turn_committed",
          {
            slot: "universe:1",
            committed_id: 13,
            text: "new follow",
            position: 5000,
          },
        ],
        [
          "slot_complete",
          {
            slot: "universe:1",
            committed_id: 13,
            text: "new follow",
            position: 5000,
          },
        ],
      ];
      for (const [name, data] of frames) {
        state.seq += 1;
        server.emit(name, state.seq, data);
      }
    });

    await waitFor(() => expect(messageRows()).toEqual(["11", "12", "13"]));
    await tick();
    expect(requests("/chats/1/turns").length).toBe(turnsBefore + 1);
    expect(container.querySelector('[data-stream-live="true"]')).toBeNull();
    expect(placeholders()).toHaveLength(0);
    expect(messageRow(11)?.textContent).toContain("new spine");
    expect(messageRow(12)?.textContent).toContain("new mira");
    expect(messageRow(13)?.textContent).toContain("new follow");
  });

  it("stream-page-survives-commit", async () => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    });
    state.rows = [
      userRow(10, 1000, "older prompt"),
      replyRow(11, 1500, "older reply"),
      userRow(20, 2000, "newer prompt"),
      replyRow(21, 3000, "newer reply"),
    ];
    state.anchorId = 20;
    state.slots = [
      fakeSlot({ key: "user", committed: 20, position: 2000 }),
      fakeSlot({
        key: "main",
        committed: 21,
        position: 3000,
        candidates: [{ id: "cand-21", text: "newer reply" }],
      }),
    ];
    const olderPage = (): ChatTurn[] => newestFirst(state.rows.filter((row) => row.id <= 11));
    const newestPage = (): ChatTurn[] => newestFirst(state.rows.filter((row) => row.id > 11));
    server.route("/chats/1/turns", (request) =>
      request.search.includes("before=100")
        ? { body: { turns: olderPage(), has_more: false, next_before: 0 } }
        : { body: { turns: newestPage(), has_more: true, next_before: 100 } },
    );
    queryClient.setQueryData<TurnPages>(chatKeys.turns(1), {
      pages: [
        { turns: newestPage(), has_more: true, next_before: 100 },
        { turns: olderPage(), has_more: false, next_before: 0 },
      ],
      pageParams: [undefined, 100],
    });

    await mountHost();
    await waitFor(() => expect(messageRow(11)).not.toBeNull());
    expect((queryClient.getQueryData<TurnPages>(chatKeys.turns(1))?.pages ?? []).length).toBe(2);

    state.rows.push(replyRow(22, 4000, "fresh reply"));
    await emit("history_patch", { turn: state.rows[state.rows.length - 1] });

    await waitFor(() => expect(messageRow(22)).not.toBeNull());
    expect(messageRow(11)).not.toBeNull();
    const after = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    expect(after?.pages).toHaveLength(2);
    expect(after?.pageParams).toEqual([undefined, 100]);
  });

  it("F11_stream-disconnect-resync", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "one")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [
          { id: "cand-1", text: "one" },
          { id: "cand-2", text: "two" },
        ],
      }),
    ];

    await mountHost();
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")).not.toBeNull(),
    );
    const release = gateSync();

    await act(async () => {
      state.seq += 3;
      server.emit("stream_delta", state.seq, { slot: "main", text: "x" });
    });

    await waitFor(() => expect(syncBanner()).not.toBeNull());
    const overlay = peekChatOverlay(1);
    expect(overlay?.getState().health).toBe("gap");
    expect(overlay?.getState().stages).toEqual([]);
    expect(overlay?.getState().placeholders).toEqual([]);
    expect(boundary(10)).not.toBeNull();

    state.slots = [fakeSlot({ key: "user", committed: 10, position: 1000 })];
    await act(async () => {
      release();
    });

    await waitFor(() => expect(syncBanner()).toBeNull());
    expect(peekChatOverlay(1)?.getState().anchorId).toBe(10);
    expect(container.querySelector("[data-variant-count]")).toBeNull();
  });

  it("stale-row-badge", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "reply", "main", null, true)];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "cand-11", text: "reply" }],
      }),
    ];

    await mountHost();
    await waitFor(() => expect(messageRow(11)?.textContent).toContain("Stale"));

    const row = state.rows.find((entry) => entry.id === 11) as ChatTurn;
    row.meta = { slot: "main", prompt: { stale: false } };
    await emit("history_patch", { turn: row });

    await waitFor(() => expect(messageRow(11)?.textContent).not.toContain("Stale"));
  });

  it("F24_delete-unselected-candidate", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "one")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [
          { id: "cand-1", text: "one" },
          { id: "cand-2", text: "two" },
        ],
      }),
    ];
    server.route("/chats/1/sync/slots/main/candidates/cand-2", () => {
      state.slots = state.slots.map((slot) =>
        slot.key === "main"
          ? fakeSlot({
              key: "main",
              committed: 11,
              position: 1500,
              candidates: [{ id: "cand-1", text: "one" }],
            })
          : slot,
      );
      state.seq += 1;
      return { body: { index: 0, total: 1 } };
    });

    await mountHost();
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("1/2"),
    );
    await openMessageMenu(11);
    await chooseMenu("Delete variant 2");

    await waitFor(() =>
      expect(
        requests("/chats/1/sync/slots/main/candidates/cand-2", "DELETE"),
      ).toHaveLength(1),
    );
    await waitFor(() => expect(container.querySelector("[data-variant-count]")).toBeNull());
  });

  it("F24_delete-candidate-mismatch-resync", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "one")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [
          { id: "cand-1", text: "one" },
          { id: "cand-2", text: "two" },
        ],
      }),
    ];
    server.route("/chats/1/sync/slots/main/candidates/cand-2", () => {
      state.slots = state.slots.map((slot) =>
        slot.key === "main"
          ? fakeSlot({
              key: "main",
              committed: 11,
              position: 1500,
              candidates: [{ id: "cand-1", text: "one" }],
            })
          : slot,
      );
      state.seq += 1;
      return { body: { index: 9, total: 9 } };
    });

    await mountHost();
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("1/2"),
    );
    const release = gateSync();
    const syncBefore = requests("/chats/1/sync").length;
    const turnsBefore = requests("/chats/1/turns").length;

    await openMessageMenu(11);
    await chooseMenu("Delete variant 2");

    await waitFor(() => expect(syncBanner()).not.toBeNull());
    expect(peekChatOverlay(1)?.getState().health).toBe("gap");
    await waitFor(() => expect(requests("/chats/1/sync").length).toBeGreaterThan(syncBefore));
    await waitFor(() => expect(requests("/chats/1/turns").length).toBeGreaterThan(turnsBefore));

    await act(async () => {
      release();
    });
    await waitFor(() => expect(peekChatOverlay(1)?.getState().health).toBe("live"));
  });

  it("F1_greeting-swipe", async () => {
    state.greetings = ["A", "B"];
    state.greetingIndex = 0;
    state.rows = [greetingRow(1, 100, "A")];

    await mountHost();
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("1/2"),
    );
    await act(async () => {
      nodes<HTMLButtonElement>('[aria-label="Next variant"]')[0]?.click();
    });

    await waitFor(() => expect(requests("/chats/1", "PATCH")).toHaveLength(1));
    expect((requests("/chats/1", "PATCH")[0] as FakeRequest).body).toEqual({
      greeting_index: 1,
    });
    await waitFor(() =>
      expect(
        container.querySelector('[data-ui-surface="chat-greeting"]')?.textContent,
      ).toContain("B"),
    );
  });

  it("F9_continue_commits_after_tail", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "first reply")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "main:1:11", text: "first reply" }],
      }),
    ];

    await mountHost();
    await waitFor(() => expect(messageRows()).toEqual(["11"]));
    expect(turnRows("turn:10")).toEqual(["11"]);

    // Continue closes the idle scope and re-anchors on the tail row itself: no
    // boundary row is written, so the turn and its ordinal stay put.
    await emit("current_turn_closed", { anchor_id: 10, position: 1000 });
    state.anchorId = 11;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "main:1:11", text: "first reply" }],
      }),
      // The fresh scope reserves an empty continuation slot: no candidates
      // yet, exactly what `BeginWithAnchor` publishes.
      fakeSlot({ key: "main:continue", position: 2500, pending: true }),
    ];
    await emit("current_turn_reset", {
      anchor_id: 11,
      position: 1500,
      slots: state.slots,
    });
    await emit("slot_start", { slot: "main:continue", position: 2500 });

    // An empty reservation is `pending`: no stage text exists yet.
    expect(peekChatOverlay(1)?.getState().anchorId).toBe(11);
    expect(streamRoot()?.getAttribute("data-ui-state")).toBe("pending");
    expect(
      container.querySelector('[data-ui-surface="live-tail"]')?.getAttribute("data-ui-state"),
    ).toBe("pending");
    expect(
      peekChatOverlay(1)
        ?.getState()
        .stages.find((stage) => stage.slotKey === "main:continue")?.streaming,
    ).toBe(false);

    // The first token is the one structural mark: the stream reports
    // `streaming` and the live tail follows, while the text itself stays in the
    // stage store (no candidate is invented).
    await emit("stream_delta", { slot: "main:continue", text: "continued line" });
    expect(streamRoot()?.getAttribute("data-ui-state")).toBe("streaming");
    expect(
      container.querySelector('[data-ui-surface="live-tail"]')?.getAttribute("data-ui-state"),
    ).toBe("streaming");
    expect(
      peekChatOverlay(1)
        ?.getState()
        .stages.find((stage) => stage.slotKey === "main:continue")?.streaming,
    ).toBe(true);
    expect(
      Array.from(
        container.querySelectorAll<HTMLElement>('[data-stream-live="true"]'),
      ).map((node) => node.getAttribute("data-stream-stage")),
    ).toEqual(["primary"]);
    expect(container.textContent).toContain("continued line");

    // `meta.slot` stays `main`; only the stage key carries the continuation.
    const continued: ChatTurn = {
      ...replyRow(12, 2500, "continued line"),
      meta: { slot: "main", phase: "continue", prompt: { stale: false } },
    };
    const first = state.rows[0] as ChatTurn;
    const tail = state.rows[1] as ChatTurn;
    state.rows = [first, tail, continued];
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 1500,
        candidates: [{ id: "main:1:11", text: "first reply" }],
      }),
      fakeSlot({
        key: "main:continue",
        committed: 12,
        position: 2500,
        candidates: [{ id: "main:continue:1:12", text: "continued line" }],
      }),
    ];
    await emit("turn_committed", {
      slot: "main:continue",
      committed_id: 12,
      text: "continued line",
      position: 2500,
    });
    await emit("slot_complete", {
      slot: "main:continue",
      committed_id: 12,
      text: "continued line",
      position: 2500,
    });
    // The commit ends the attempt: no stage is pending and none is marked, so
    // the stream is already `completed` before the scope closes.
    expect(streamRoot()?.getAttribute("data-ui-state")).toBe("completed");
    expect(
      peekChatOverlay(1)
        ?.getState()
        .stages.find((stage) => stage.slotKey === "main:continue")?.streaming,
    ).toBe(false);

    await emit("slot_final", { slot: "main:continue", text: "continued line" });

    // The scope closes for good; the committed row rides the reseed refetch.
    state.anchorId = 10;
    state.slots = [fakeSlot({ key: "user", committed: 10, position: 1000 })];
    await emit("current_turn_closed", { anchor_id: 10, position: 1000 });

    await waitFor(() => expect(messageRows()).toEqual(["11", "12"]));
    // One turn, the continuation after the tail, and the tail is not stripped.
    expect(boundaries()).toHaveLength(1);
    expect(boundary(10)?.textContent).toContain("Turn 0");
    expect(turnRows("turn:10")).toEqual(["11", "12"]);
    expect(messageRow(11)?.textContent).toContain("first reply");
    const card = messageRow(12);
    expect(card?.getAttribute("data-stream-stage")).toBe("primary");
    // The badge comes from `meta.phase`; the row carries no origin at all.
    expect(card?.textContent).toContain("Continue");
    expect(card?.textContent).toContain("Universe");
    expect(streamRoot()?.getAttribute("data-ui-state")).toBe("completed");
    expect(notices()).toHaveLength(0);
  });

  it("F12_branch_mid_turn_cut", async () => {
    // The source tail continues past the cut (party row 12), so the branch
    // copies a primary without its party: a shorter tail, not a broken one.
    const sourceRows = [
      userRow(10, 1000, "prompt"),
      replyRow(11, 1500, "cut reply"),
      replyRow(12, 4000, "mira", "party:2", 2),
    ];
    let branchRows: ChatTurn[] = [];
    server.route("/chats/1/branch", (request) => {
      const body = request.body as { turn_id: number };
      const target = sourceRows.find((row) => row.id === body.turn_id);
      if (!target) return { status: 400, body: { code: "validation" } };
      branchRows = sourceRows.filter(
        (row) =>
          row.position < target.position ||
          (row.position === target.position && row.id <= target.id),
      );
      return {
        status: 201,
        body: {
          id: 2,
          name: "branch",
          universe: "test",
          branch_of: 1,
          branch_turn: target.id,
          created_at: 1,
          last_activity: 1,
          turns: branchRows.length,
        },
      };
    });

    // The branch affordance is P3B/P5 work; the test calls the route directly.
    const response = await server.fetch("/chats/1/branch", {
      method: "POST",
      body: JSON.stringify({ turn_id: 11 }),
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      id: number;
      universe: string;
      branch_of: number;
      branch_turn: number;
      turns: number;
    };
    expect(created.id).toBe(2);
    expect(created.branch_of).toBe(1);
    expect(created.branch_turn).toBe(11);
    // Rows at/before the target only, and the settings are copied.
    expect(created.turns).toBe(2);
    expect(created.universe).toBe("test");

    server.route("/chats/2", () => ({
      body: {
        id: 2,
        universe: "test",
        created_at: 1,
        last_activity: 1,
        turns: branchRows.length,
        branch_of: 1,
        branch_turn: 11,
        greetings: ["Welcome"],
      },
    }));
    server.route("/chats/2/party", () => ({ body: { party: [] } }));
    server.route("/chats/2/turns", () => ({
      body: { turns: newestFirst(branchRows), has_more: false, next_before: 0 },
    }));
    server.route("/chats/2/sync", () => ({
      body: fakeSnapshot({
        seq: 1,
        history: newestFirst(branchRows),
        current_turn: {
          anchor_id: 10,
          position: 1000,
          slots: [
            fakeSlot({ key: "user", committed: 10, position: 1000 }),
            fakeSlot({
              key: "main",
              committed: 11,
              position: 1500,
              candidates: [{ id: "main:1:11", text: "cut reply" }],
            }),
          ],
        },
      }),
    }));
    server.route("/chats/2/images", () => ({
      body: { images: [], has_more: false, next_before: 0 },
    }));
    server.sse("/chats/2/sync/events");

    await mountHost(2);
    await waitFor(() =>
      expect(streamRoot()?.getAttribute("data-ui-state")).toBe("completed"),
    );

    // The cut tail renders as one message and never as an empty or broken turn.
    expect(boundaries()).toHaveLength(1);
    expect(boundary(10)?.textContent).toContain("Turn 0");
    expect(messageRows()).toEqual(["11"]);
    expect(turnRows("turn:10")).toEqual(["11"]);
    expect(emptyTail()).toBeNull();
    expect(container.textContent).not.toContain("Generate reply");
    expect(container.textContent).not.toContain("This chat ends with your message");
    expect(container.textContent).not.toContain("Turn not loaded");
    expect(container.textContent).not.toContain("History refreshed");
    expect(syncBanner()).toBeNull();
    expect(peekChatOverlay(2)?.getState().health).toBe("live");

    // The source received the branch POST and nothing else: no turn mutation
    // and no client-invented delete/reset (which would have forced a resync).
    expect(requests("/chats/1/branch", "POST")).toHaveLength(1);
    expect(
      server.requests.filter(
        (request) =>
          request.path.startsWith("/chats/1") &&
          request.method !== "GET" &&
          request.path !== "/chats/1/branch",
      ),
    ).toEqual([]);
    expect(requests("/chats/2/sync", "GET")).toHaveLength(1);
  });

  it("F23_regenerate_from_here", async () => {
    state.rows = [
      userRow(10, 1000, "first prompt"),
      replyRow(11, 1500, "first reply"),
      userRow(20, 5000, "second prompt"),
      replyRow(21, 5500, "second reply"),
      userRow(30, 9000, "third prompt"),
      replyRow(31, 9500, "third reply"),
    ];
    state.anchorId = 30;
    state.slots = [
      fakeSlot({ key: "user", committed: 30, position: 9000 }),
      fakeSlot({
        key: "main",
        committed: 31,
        position: 9500,
        candidates: [{ id: "main:1:31", text: "third reply" }],
      }),
    ];
    server.route("/chats/1/regenerate", () => ({ body: { job: { id: "job-x" } } }));

    await mountHost();
    await waitFor(() => expect(messageRows()).toEqual(["11", "21", "31"]));

    await openTailMenu("turn:10");
    await chooseMenu("Regenerate from this turn");
    await waitFor(() =>
      expect(dialogNode()?.textContent ?? "").toContain("Regenerate from Turn 0?"),
    );
    expect(dialogNode()?.textContent ?? "").toContain(
      "Deletes 5 messages across 2 turns, including everything after Turn 0.",
    );
    await pressConfirm("Regenerate");

    await waitFor(() => expect(requests("/chats/1/regenerate", "POST")).toHaveLength(1));
    const post = requests("/chats/1/regenerate", "POST")[0] as FakeRequest;
    // The older scope names the boundary row, never a stage mask or a turn id.
    expect(post.body).toEqual({ after_turn_id: 10 });
    expect(post.body).not.toHaveProperty("stages");
    expect(post.body).not.toHaveProperty("turn_id");

    // R4 deletes strictly after the target, then the chain re-runs in place.
    state.rows = [userRow(10, 1000, "first prompt")];
    await emit("history_delete", { ids: [11, 20, 21, 30, 31] });
    await waitFor(() => expect(messageRow(11)).toBeNull());
    expect(messageRow(21)).toBeNull();
    expect(messageRow(31)).toBeNull();
    expect(boundaries()).toHaveLength(1);
    expect(boundary(10)?.textContent).toContain("Turn 0");

    await emit("current_turn_closed", { anchor_id: 30, position: 9000 });
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      // The replacement reserves at the boundary's position + 1000.
      fakeSlot({ key: "main", position: 2000, pending: true }),
    ];
    await emit("current_turn_reset", {
      anchor_id: 10,
      position: 1000,
      slots: state.slots,
    });
    await emit("slot_start", { slot: "main", position: 2000 });
    await emit("stream_delta", { slot: "main", text: "regenerated" });

    const replacement = replyRow(40, 2000, "regenerated");
    state.rows = [userRow(10, 1000, "first prompt"), replacement];
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 40,
        position: 2000,
        candidates: [{ id: "main:1:40", text: "regenerated" }],
      }),
    ];
    const turnsBeforeCommit = requests("/chats/1/turns").length;
    // The regeneration completion path publishes turn_committed + slot_complete
    // and no history_patch: the commit itself invalidates the turns once.
    await emit("turn_committed", {
      slot: "main",
      committed_id: 40,
      text: "regenerated",
      position: 2000,
    });
    await emit("slot_complete", {
      slot: "main",
      committed_id: 40,
      text: "regenerated",
      position: 2000,
    });

    await waitFor(() => expect(messageRows()).toEqual(["40"]));
    await tick();
    expect(requests("/chats/1/turns").length).toBe(turnsBeforeCommit + 1);
    // The new row is query-backed, not a provisional live card.
    const cached = queryClient.getQueryData<TurnPages>(chatKeys.turns(1));
    const cachedIds = cached?.pages.flatMap((page) => page.turns.map((turn) => turn.id)) ?? [];
    expect(cachedIds).toContain(40);
    expect(cachedIds).not.toContain(11);
    expect(messageRow(40)?.getAttribute("data-stream-row")).toBe("40");
    expect(messageRow(40)?.getAttribute("data-stream-live")).not.toBe("true");
    // Later turns are gone, the target keeps its ordinal, the row is new.
    expect(messageRow(11)).toBeNull();
    expect(boundaries()).toHaveLength(1);
    expect(boundary(10)?.textContent).toContain("Turn 0");
    expect(messageRow(40)?.textContent).toContain("regenerated");

    state.anchorId = 10;
    state.slots = [fakeSlot({ key: "user", committed: 10, position: 1000 })];
    await emit("current_turn_closed", { anchor_id: 10, position: 1000 });
    expect(streamRoot()?.getAttribute("data-ui-state")).toBe("completed");
    expect(requests("/chats/1/regenerate", "POST")).toHaveLength(1);
  });

  it("F25_move_reposition", async () => {
    state.rows = [
      userRow(10, 1000, "first prompt"),
      replyRow(11, 1500, "first reply"),
      userRow(20, 5000, "second prompt"),
      replyRow(21, 5500, "second reply"),
      userRow(30, 9000, "third prompt"),
      replyRow(31, 9500, "third reply"),
    ];
    state.anchorId = 30;
    state.slots = [
      fakeSlot({ key: "user", committed: 30, position: 9000 }),
      fakeSlot({
        key: "main",
        committed: 31,
        position: 9500,
        candidates: [{ id: "main:1:31", text: "third reply" }],
      }),
    ];

    await mountHost();
    await waitFor(() => expect(messageRows()).toEqual(["11", "21", "31"]));
    expect(turnRows("turn:20")).toEqual(["21"]);
    const syncReads = requests("/chats/1/sync").length;

    // A move republishes one row at its new position: it crosses the boundary,
    // so membership re-derives from the turns refetch the patch triggers and
    // the tail order follows `position`, not the old order.
    const moved = {
      ...(state.rows.find((entry) => entry.id === 21) as ChatTurn),
      position: 1200,
    };
    state.rows = state.rows.map((row) => (row.id === 21 ? moved : row));
    await emit("history_patch", { turn: moved });

    await waitFor(() => expect(turnRows("turn:10")).toEqual(["21", "11"]));
    expect(messageRow(21)?.getAttribute("data-stream-row")).toBe("21");
    expect(messageRow(21)?.textContent).toContain("second reply");
    // The vacated turn keeps its boundary and loses its message.
    expect(boundary(20)).not.toBeNull();
    expect(boundary(20)?.textContent).toContain("Turn 1");
    expect(turnRows("turn:20")).toEqual([]);

    // The reader's anchor survives by id: no reset, no delete, no resync.
    expect(peekChatOverlay(1)?.getState().anchorId).toBe(30);
    expect(boundary(30)).not.toBeNull();
    expect(boundary(30)?.textContent).toContain("third prompt");
    expect(requests("/chats/1/sync").length).toBe(syncReads);
    expect(container.textContent).not.toContain("History refreshed");
    expect(container.querySelector("[data-stream-notice]")).toBeNull();
    expect(streamRoot()?.getAttribute("data-ui-state")).toBe("completed");
    expect(server.requests.filter((request) => request.method === "DELETE")).toHaveLength(0);
    expect(requests("/chats/1/regenerate", "POST")).toHaveLength(0);
  });
});
