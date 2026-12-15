// @vitest-environment happy-dom
// Chat stream B1 exit flows (ui-chat-stream.md 9 Phase B1, 10 test table).
// The host is mounted against the fake chat HTTP surface: the snapshot seeds
// the overlay, the scripted SSE events drive the turn, and the committed rows
// come back through the Query pages. F-ids resolve in chat-turn-flow-position.md
// 6.4; O-10 prefixes each case.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { ChatStreamHost } from "./chat-stream-host";
import { buildProjectionInput } from "../stream-model";
import { peekChatOverlay } from "../data/use-chat-queries";
import { jobStore } from "../../jobs/job-store";
import { fakeJobView } from "../../test/job-fixtures";
import type {
  ChatSyncSnapshot,
  ChatTurn,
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
}

function emptyState(): StreamState {
  return { rows: [], anchorId: 0, slots: [], seq: 0, jobs: [] };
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
    meta: slot === "main" ? { slot, prompt: { stale } } : { slot, prompt: { stale } },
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

function install(): void {
  server.route("/chats/1", () => ({
    body: {
      id: 1,
      universe: "test",
      created_at: 1,
      last_activity: 1,
      turns: state.rows.length,
      greetings: ["Welcome"],
    },
  }));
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

async function mountHost(): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const element: ReactElement = (
    <AppProviders>
      <QueryClientProvider client={queryClient}>
        <ChatStreamHost chatId={1} queryClient={queryClient} />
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
const messages = (): HTMLElement[] => nodes('[data-role="message"]');
const placeholders = (): HTMLElement[] => nodes("[data-stream-placeholder]");

function rowIds(): string[] {
  return nodes<HTMLElement>("[data-stream-row]").map(
    (node) => node.getAttribute("data-stream-row") ?? "",
  );
}

function boundary(id: number): HTMLElement | null {
  return nodes<HTMLElement>('[data-ui-surface="chat-boundary"]').find(
    (node) => node.getAttribute("data-stream-row") === String(id),
  ) ?? null;
}

function messageRow(id: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `[data-role="message"][data-stream-row="${id}"]`,
  );
}

async function openMessageMenu(id: number): Promise<void> {
  await waitFor(() => expect(messageRow(id)).not.toBeNull());
  await act(async () => {
    messageRow(id)
      ?.querySelector<HTMLButtonElement>('[aria-label="Message actions"]')
      ?.click();
  });
}

function requests(path: string, method?: string): FakeRequest[] {
  return server.requests.filter(
    (request) => request.path === path && (method === undefined || request.method === method),
  );
}

async function commitBoundary(id: number, position: number, text: string): Promise<void> {
  state.rows.push(userRow(id, position, text));
  state.anchorId = id;
  state.slots = [fakeSlot({ key: "user", committed: id, position, pending: false })];
  await emit("turn_committed", { slot: "user", committed_id: id, position });
}

async function beginReply(slot: SyncSlot): Promise<void> {
  state.slots.push(slot);
  await emit("slot_start", { slot: slot.key, member: slot.member, position: slot.position });
}

async function commitReply(row: ChatTurn, slot: SyncSlot): Promise<void> {
  state.rows.push(row);
  const index = state.slots.findIndex((entry) => entry.key === slot.key);
  if (index >= 0) state.slots[index] = slot;
  else state.slots.push(slot);
  const payload = {
    slot: slot.key,
    committed_id: row.id,
    text: row.text,
    position: row.position,
  };
  await emit("turn_committed", payload);
  await emit("slot_complete", payload);
  await emit("history_patch", { turn: row });
}

/** One completed primary reply: the common B1 baseline. */
async function completedTurn(boundaryId: number, replyId: number): Promise<void> {
  await commitBoundary(boundaryId, boundaryId * 1000, `Prompt ${boundaryId}`);
  await beginReply(fakeSlot({ key: "main", position: boundaryId * 1000 + 1500, pending: true }));
  await emit("stream_delta", { slot: "main", text: `Reply ${replyId}` });
  await commitReply(
    replyRow(replyId, boundaryId * 1000 + 1500, `Reply ${replyId}`),
    fakeSlot({
      key: "main",
      position: boundaryId * 1000 + 1500,
      committed: replyId,
      candidates: [{ id: `main:1:${replyId}`, text: `Reply ${replyId}` }],
    }),
  );
  await waitFor(() => expect(messages()).toHaveLength(1));
}

beforeEach(() => {
  state = emptyState();
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } },
  });
  install();
});

afterEach(async () => {
  await unmountHost();
  document.body.innerHTML = "";
  queryClient.clear();
  // The job store is one module singleton; a live record would gate the next
  // case's Edit entry.
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("chat stream B1 flows", () => {
  it("F2_single_send_one_reply", async () => {
    await mountHost();
    expect(boundaries()).toHaveLength(0);

    await commitBoundary(10, 1000, "hello");
    await waitFor(() => expect(boundaries()).toHaveLength(1));
    expect(boundary(10)?.textContent).toContain("hello");

    await beginReply(fakeSlot({ key: "main", position: 3000, pending: true }));
    await waitFor(() => expect(placeholders()).toHaveLength(1));
    expect(boundaries()).toHaveLength(1);

    await emit("stream_delta", { slot: "main", text: "hi back" });
    await waitFor(() => expect(container.textContent).toContain("hi back"));

    await commitReply(
      replyRow(11, 3000, "hi back"),
      fakeSlot({
        key: "main",
        position: 3000,
        committed: 11,
        candidates: [{ id: "main:1:11", text: "hi back" }],
      }),
    );

    await waitFor(() => expect(placeholders()).toHaveLength(0));
    await waitFor(() => expect(messages()).toHaveLength(1));
    // The boundary renders once, from the DB row; the placeholder resolved to
    // the committed message row instead of drawing a second card.
    expect(boundaries()).toHaveLength(1);
    expect(messages()[0].getAttribute("data-stream-row")).toBe("11");
  });

  it("F2_single_send_user_never_in_tail", async () => {
    await mountHost();
    await completedTurn(10, 11);

    const ids = messages().map((node) => node.getAttribute("data-stream-row"));
    expect(ids).toEqual(["11"]);
    // No message card is a user row; every rendered id appears once.
    expect(ids).not.toContain("10");
    const all = rowIds();
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((id) => id === "10")).toHaveLength(1);
  });

  it("F2_continuation_renders_as_primary", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 1500, "first reply")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({ key: "main", committed: 11, position: 1500 }),
    ];
    await mountHost();
    await waitFor(() => expect(messages()).toHaveLength(1));

    // Continue mints the scope on the tail reply row (no new boundary row), so
    // the reset is the only event that moves the anchor; the stage key is
    // `main:continue` while the committed row keeps `meta.slot=main`.
    state.anchorId = 11;
    state.slots = [
      fakeSlot({ key: "main", committed: 11, position: 1500 }),
      fakeSlot({ key: "main:continue", position: 2500, pending: true }),
    ];
    await emit("current_turn_reset", {
      anchor_id: 11,
      position: 1500,
      slots: state.slots,
    });
    await waitFor(() => expect(peekChatOverlay(1)?.getState().anchorId).toBe(11));

    const stages = peekChatOverlay(1)?.getState().stages ?? [];
    expect(
      stages.filter((stage) => stage.slotKey === "main:continue").map((stage) => stage.stage),
    ).toEqual(["primary"]);
    // The anchor identity slot is committed with no candidate: it stays out of
    // the annotation, so the live tail counts one stage, not two.
    const input = buildProjectionInput({
      pages: [pageOf(state)],
      overlay: peekChatOverlay(1)!.getState(),
    });
    expect(input.annotation?.stages.map((stage) => stage.slotKey)).toEqual(["main:continue"]);

    await emit("stream_delta", { slot: "main:continue", text: "continued line" });
    expect(peekChatOverlay(1)?.getState().stageText.get("main:continue")).toContain(
      "continued line",
    );
    // One annotation stage, one live slot (the anchor identity stage is
    // committed and renders no live box).
    const live = container.querySelectorAll<HTMLElement>(
      '[data-ui-surface="live-tail"] [data-stream-live="true"]',
    );
    expect(live).toHaveLength(1);
    expect(live[0].getAttribute("data-stream-stage")).toBe("primary");
    expect(live[0].textContent).toContain("continued line");

    await commitReply(
      {
        ...replyRow(12, 2500, "continued line", "main"),
        meta: { slot: "main", phase: "continue", prompt: { stale: false } },
      },
      fakeSlot({
        key: "main:continue",
        position: 2500,
        committed: 12,
        candidates: [{ id: "main:continue:1:12", text: "continued line" }],
      }),
    );

    await waitFor(() => expect(messages()).toHaveLength(2));
    const card = messages().find(
      (node) => node.getAttribute("data-stream-row") === "12",
    );
    expect(card?.getAttribute("data-stream-stage")).toBe("primary");
    expect(card?.textContent).toContain("continued line");
    // The badge names the continuation: the stage is primary, `meta.phase`
    // supplies the only continue signal.
    expect(card?.textContent).toContain("Continue");
    expect(card?.textContent).toContain("Universe");
  });

  it("F3_multi_send_seals_previous", async () => {
    await mountHost();
    await completedTurn(10, 11);

    // The second send closes the old turn, opens a new one, then writes its
    // boundary row (server order: closed/reset -> boundary commit).
    state.rows.push(userRow(20, 5000, "second"));
    state.anchorId = 20;
    await emit("current_turn_closed", { anchor_id: 10, position: 1000 });
    state.slots = [];
    await emit("current_turn_reset", { anchor_id: 20, position: 5000 });
    state.slots = [fakeSlot({ key: "user", committed: 20, position: 5000, pending: false })];
    await emit("turn_committed", { slot: "user", committed_id: 20, position: 5000 });

    await waitFor(() => expect(boundaries()).toHaveLength(2));
    const first = container.querySelector('[data-stream-turn="turn:10"]');
    expect(first?.querySelector('[data-ui-surface="live-tail"]')).toBeNull();
    expect(first?.querySelector("[data-stream-placeholder]")).toBeNull();
    expect(
      first?.querySelector('[data-role="message"]')?.getAttribute("data-stream-row"),
    ).toBe("11");
  });

  it("F3_multi_send_queued_does_not_seal", async () => {
    await mountHost();
    await completedTurn(10, 11);
    const before = {
      boundaries: boundaries().length,
      placeholders: placeholders().length,
      anchor: peekChatOverlay(1)?.getState().anchorId,
      stages: peekChatOverlay(1)?.getState().stages.length,
    };

    // A queued reply writes no row: the snapshot reports the queue only.
    state.jobs.push({
      id: "job-1",
      chat_id: 1,
      member: 0,
      kind: "reply",
      operation: "reply",
      state: "queued",
      phase: "queued",
      priority: 0,
      created_at: 1,
    });
    state.seq += 1;
    await act(async () => {
      server.emit("sync_snapshot", state.seq, snapshotOf(state));
    });
    await tick();

    expect(peekChatOverlay(1)?.getState().anchorId).toBe(before.anchor);
    expect(peekChatOverlay(1)?.getState().stages).toHaveLength(before.stages ?? 0);
    expect(boundaries()).toHaveLength(before.boundaries);
    expect(placeholders()).toHaveLength(before.placeholders);
    expect(boundaries()).toHaveLength(1);
  });

  it("F19_optimistic_boundary_not_in_tail", async () => {
    await mountHost();
    await completedTurn(10, 11);
    const overlay = peekChatOverlay(1);
    expect(overlay).toBeDefined();

    await act(async () => {
      overlay?.setOptimistic({ clientId: "tmp-1", text: "not written", position: 9000 });
    });
    await tick();

    const input = buildProjectionInput({
      pages: [pageOf(state)],
      overlay: overlay!.getState(),
    });
    expect(input.rows.every((row) => row.id >= 0)).toBe(true);
    const negative = [...container.querySelectorAll('[data-stream-row^="-"]')];
    expect(negative).toHaveLength(0);
    expect(container.textContent).not.toContain("not written");
    expect(boundaries()).toHaveLength(1);
  });

  it("F4_party_individual", async () => {
    state.rows = [
      userRow(10, 1000, "prompt"),
      replyRow(11, 3000, "spine", "main"),
      replyRow(12, 4000, "mira line", "party:2", 2),
      replyRow(13, 5000, "jax line", "party:3", 3),
    ];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({ key: "main", committed: 11, position: 3000 }),
      fakeSlot({ key: "party:2", committed: 12, member: 2, position: 4000 }),
      fakeSlot({ key: "party:3", committed: 13, member: 3, position: 5000 }),
    ];

    await mountHost();
    await waitFor(() => expect(messages()).toHaveLength(3));

    const party = nodes<HTMLElement>('[data-role="message"][data-stream-stage="party"]');
    expect(party.map((node) => node.getAttribute("data-stream-row"))).toEqual(["12", "13"]);
    expect(party[0].textContent).toContain("Mira");
    expect(party[0].textContent).toContain("mira line");
    expect(party[1].textContent).toContain("Jax");
    expect(party[1].textContent).toContain("jax line");
  });

  it("F13_swipe_keeps_row_id", async () => {
    state.rows = [userRow(10, 1000, "prompt"), replyRow(11, 3000, "one")];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 3000,
        candidates: [
          { id: "main:1:11", text: "one" },
          { id: "main:2:11", text: "two" },
        ],
      }),
    ];
    server.route("/chats/1/sync/slots/main/select", (request) => {
      const body = request.body as { candidate_id: string };
      const row = state.rows.find((entry) => entry.id === 11);
      if (row) row.text = body.candidate_id === "main:2:11" ? "two" : "one";
      return { body: { turn: row } };
    });
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    await mountHost();
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("1/2"),
    );
    const order = rowIds();

    await act(async () => {
      nodes<HTMLButtonElement>('[aria-label="Next variant"]')[0]?.click();
    });
    await waitFor(() =>
      expect(
        server.requests.some(
          (request) =>
            request.method === "POST" && request.path === "/chats/1/sync/slots/main/select",
        ),
      ).toBe(true),
    );
    const post = server.requests.find(
      (request) => request.path === "/chats/1/sync/slots/main/select",
    );
    expect(post?.body).toEqual({ candidate_id: "main:2:11" });

    await emit("slot_select", { slot: "main", candidate_id: "main:2:11" });
    await emit("history_patch", { turn: state.rows[1] });
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("2/2"),
    );
    await waitFor(() =>
      expect(messages()[0].textContent).toContain("two"),
    );

    // Same row id and order; selection is the non-destructive path (M-14).
    expect(rowIds()).toEqual(order);
    expect(messages()[0].getAttribute("data-stream-row")).toBe("11");
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("F13_primary_swipe_no_cascade", async () => {
    state.rows = [
      userRow(10, 1000, "prompt"),
      replyRow(11, 3000, "one"),
      replyRow(12, 4000, "party line", "party:2", 2),
      replyRow(13, 5000, "follow-up line", "universe:1"),
    ];
    state.anchorId = 10;
    state.slots = [
      fakeSlot({ key: "user", committed: 10, position: 1000 }),
      fakeSlot({
        key: "main",
        committed: 11,
        position: 3000,
        candidates: [
          { id: "main:1:11", text: "one" },
          { id: "main:2:11", text: "two" },
        ],
      }),
      fakeSlot({ key: "party:2", committed: 12, member: 2, position: 4000 }),
      fakeSlot({ key: "universe:1", committed: 13, position: 5000 }),
    ];
    server.route("/chats/1/sync/slots/main/select", (request) => {
      const body = request.body as { candidate_id: string };
      const row = state.rows.find((entry) => entry.id === 11);
      if (row) row.text = body.candidate_id === "main:2:11" ? "two" : "one";
      return { body: { turn: row } };
    });

    await mountHost();
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("1/2"),
    );
    const partyBefore = nodes<HTMLElement>('[data-role="message"][data-stream-stage="party"]')[0];
    const followupBefore = nodes<HTMLElement>('[data-role="message"][data-stream-stage="followup"]')[0];

    await act(async () => {
      nodes<HTMLButtonElement>('[aria-label="Next variant"]')[0]?.click();
    });
    await emit("slot_select", { slot: "main", candidate_id: "main:2:11" });
    await emit("history_patch", { turn: state.rows[1] });
    await waitFor(() => expect(messages()[0].textContent).toContain("two"));

    const partyAfter = nodes<HTMLElement>('[data-role="message"][data-stream-stage="party"]')[0];
    const followupAfter = nodes<HTMLElement>('[data-role="message"][data-stream-stage="followup"]')[0];
    expect(partyAfter).toBe(partyBefore);
    expect(followupAfter).toBe(followupBefore);
    expect(partyAfter.textContent).toContain("party line");
    expect(followupAfter.textContent).toContain("follow-up line");
    expect(container.textContent).not.toContain("Stale");
  });

  it("F6_edit_user_message", async () => {
    state.rows = [
      userRow(10, 1000, "first prompt"),
      replyRow(11, 3000, "first reply"),
      userRow(20, 5000, "second prompt"),
      replyRow(21, 7000, "second reply"),
    ];
    state.anchorId = 20;
    state.slots = [
      fakeSlot({ key: "user", committed: 20, position: 5000 }),
      fakeSlot({ key: "main", committed: 21, position: 7000 }),
    ];
    server.route("/chats/1/turns/10", (request) => {
      const body = request.body as { text: string };
      const row = state.rows.find((entry) => entry.id === 10);
      if (row) row.text = body.text;
      const downstream = state.rows.find((entry) => entry.id === 11);
      if (downstream) downstream.meta = { slot: "main", prompt: { stale: true } };
      return { status: 204 };
    });

    await mountHost();
    await waitFor(() => expect(boundaries()).toHaveLength(2));
    await waitFor(() => expect(messages()).toHaveLength(2));

    const turnsBefore = nodes("[data-stream-turn]").map((node) =>
      node.getAttribute("data-stream-turn"),
    );
    const ordinalBefore = boundary(10)?.textContent ?? "";
    expect(ordinalBefore).toContain("Turn 0");

    await act(async () => {
      boundary(10)?.querySelector<HTMLButtonElement>('[aria-label="Message actions"]')?.click();
    });
    await waitFor(() =>
      expect(findMenuItem("Edit")).not.toBeNull(),
    );
    await act(async () => {
      findMenuItem("Edit")?.click();
    });
    await waitFor(() =>
      expect(document.querySelector("[data-ui-dialog-input]")).not.toBeNull(),
    );
    await typeInto(
      document.querySelector<HTMLInputElement>("[data-ui-dialog-input]"),
      "edited prompt",
    );
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-ui-dialog-save]")?.click();
    });
    await waitFor(() =>
      expect(
        server.requests.some(
          (request) => request.method === "PATCH" && request.path === "/chats/1/turns/10",
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(boundary(10)?.textContent).toContain("edited prompt"));

    const turnsAfter = nodes("[data-stream-turn]").map((node) =>
      node.getAttribute("data-stream-turn"),
    );
    expect(turnsAfter).toEqual(turnsBefore);
    expect(boundary(10)?.textContent).toContain("Turn 0");
    // Downstream rows show the server's stale marker.
    await waitFor(() => expect(container.textContent).toContain("Stale"));
    expect(
      messages().find((node) => node.getAttribute("data-stream-row") === "11")?.textContent,
    ).toContain("Stale");
  });

  it("F7_assistant_edit", async () => {
    state.rows = [
      userRow(10, 1000, "first prompt"),
      replyRow(11, 3000, "first reply"),
      userRow(20, 5000, "second prompt"),
      replyRow(21, 7000, "second reply"),
    ];
    state.anchorId = 20;
    state.slots = [
      fakeSlot({ key: "user", committed: 20, position: 5000 }),
      fakeSlot({
        key: "main",
        committed: 21,
        position: 7000,
        candidates: [
          { id: "main:1:21", text: "second reply" },
          { id: "main:2:21", text: "alt reply" },
        ],
      }),
    ];
    // `PATCH /chats/{id}/turns/{id}` rewrites the selected candidate in place:
    // the row's id, position and candidates all stay.
    server.route("/chats/1/turns/11", (request) => {
      const body = request.body as { text: string };
      const row = state.rows.find((entry) => entry.id === 11);
      if (row) {
        row.text = body.text;
        row.meta = { ...(row.meta ?? {}), edited: true };
      }
      state.seq += 1;
      return { status: 204 };
    });

    await mountHost();
    await waitFor(() => expect(messages()).toHaveLength(2));
    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("1/2"),
    );
    const order = rowIds();

    await openMessageMenu(11);
    await waitFor(() => expect(findMenuItem("Edit")).not.toBeNull());
    await act(async () => {
      findMenuItem("Edit")?.click();
    });
    await waitFor(() =>
      expect(document.querySelector("[data-ui-dialog-input]")).not.toBeNull(),
    );
    await typeInto(
      document.querySelector<HTMLInputElement>("[data-ui-dialog-input]"),
      "edited reply",
    );
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-ui-dialog-save]")?.click();
    });

    await waitFor(() => expect(requests("/chats/1/turns/11", "PATCH")).toHaveLength(1));
    expect((requests("/chats/1/turns/11", "PATCH")[0] as FakeRequest).body).toEqual({
      text: "edited reply",
    });
    await waitFor(() => expect(messageRow(11)?.textContent).toContain("edited reply"));
    await waitFor(() => expect(messageRow(11)?.textContent).toContain("Edited"));
    expect(messageRow(21)?.textContent).not.toContain("Edited");

    // Text in place: same row id, position, ordinal and turn membership.
    expect(rowIds()).toEqual(order);
    expect(messageRow(11)?.getAttribute("data-stream-row")).toBe("11");
    const turn10 = container.querySelector<HTMLElement>('[data-stream-turn="turn:10"]');
    expect(turn10?.contains(boundary(10))).toBe(true);
    expect(turn10?.contains(messageRow(11))).toBe(true);
    expect(turn10?.contains(messageRow(21))).toBe(false);
    expect(boundary(10)?.textContent).toContain("Turn 0");
    // No other row moved and an edit never regenerates.
    expect(boundary(10)?.textContent).toContain("first prompt");
    expect(boundary(20)?.textContent).toContain("second prompt");
    expect(messageRow(21)?.textContent).toContain("second reply");
    expect(requests("/chats/1/regenerate", "POST")).toHaveLength(0);

    // The edit's slot chain replaces the selected candidate under the same id,
    // so the list and the `n/m` pointer never reset. A sealed row renders no
    // stepper (the Edit entry exists only while the turn is sealed), so the
    // candidate-kept invariant is asserted on the one row that shows `n/m`.
    await emit("slot_candidate_add", {
      slot: "main",
      candidate_id: "main:1:21",
      text: "second reply",
    });
    await emit("slot_select", { slot: "main", candidate_id: "main:1:21" });
    await emit("history_patch", {
      turn: state.rows.find((entry) => entry.id === 21) ?? null,
    });

    await waitFor(() =>
      expect(container.querySelector("[data-variant-count]")?.textContent).toBe("1/2"),
    );
    expect(rowIds()).toEqual(order);
    expect(messageRow(11)?.textContent).toContain("edited reply");
  });

  it("F7_assistant_edit_blocked_while_live", async () => {
    state.rows = [
      userRow(10, 1000, "first prompt"),
      replyRow(11, 3000, "first reply"),
      userRow(20, 5000, "second prompt"),
      replyRow(21, 7000, "second reply"),
    ];
    state.anchorId = 20;
    state.slots = [
      fakeSlot({ key: "user", committed: 20, position: 5000 }),
      fakeSlot({ key: "main", committed: 21, position: 7000 }),
    ];
    // The live job names the row it rewrites; the frontier starts there.
    state.jobs = [
      fakeJobView({ id: "job-7", state: "running", phase: "streaming", turn_id: 11 }),
    ];
    server.route("/chats/1/sync", () => ({
      body: fakeSnapshot({
        seq: state.seq,
        history: newestFirst(state.rows),
        current_turn: { anchor_id: state.anchorId, position: 5000, slots: state.slots },
        jobs: state.jobs,
      }),
    }));

    await mountHost();
    await waitFor(() => expect(messages()).toHaveLength(2));
    await openMessageMenu(11);
    await waitFor(() => expect(findMenuItem("Edit")).not.toBeNull());

    const edit = findMenuItem("Edit");
    expect(edit?.getAttribute("data-disabled")).toBe("true");
    expect(edit?.getAttribute("aria-disabled")).toBe("true");
    expect(edit?.getAttribute("title")).toBe("Generation in progress");
    // The blocked menu offers the one stop entry instead of hiding the action.
    expect(findMenuItem("Stop generation")).not.toBeNull();

    await act(async () => {
      edit?.click();
    });
    await tick();
    expect(document.querySelector("[data-ui-dialog-input]")).toBeNull();
    expect(server.requests.filter((request) => request.method === "PATCH")).toHaveLength(0);
  });
});

function findMenuItem(label: string): HTMLElement | null {
  return (
    Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="menuitem"], button'),
    ).find((node) => (node.textContent ?? "").trim() === label) ?? null
  );
}

async function typeInto(input: HTMLInputElement | null, value: string): Promise<void> {
  if (!input) throw new Error("dialog input missing");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("HTMLInputElement value setter missing");
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
