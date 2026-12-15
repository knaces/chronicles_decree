// C-16 mutation refresh (ui-composer-jobs.md C-16; section 11 Phase 3 rows
// `mutation-refetch-after-range-delete`, `delete-boundary-deletes-turn`,
// `delete-one-response`). Every R2-R6 success awaits the response and then
// awaits BOTH `['chat',id,'turns']` and `['chat',id,'sync']`: a range delete
// emits no history event, so the refetch is the only source of the new view.
//
// The queries are observed by real `QueryObserver`s, so an invalidation is a
// real refetch through each query's `queryFn` and the event log proves order.

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/http";
import type { MenuAction } from "../../shell/menu";
import type { ConfirmOptions } from "../../shell/dialogs";
import { fakeSlot, fakeSnapshot } from "../../test/chat-server";
import { chatKeys } from "../data/keys";
import type { ChatTurn, TurnWindowPage } from "../data/wire";
import type { SyncSlot } from "../data/wire";
import { createChatOverlay } from "../state/chat-overlay";
import type { ChatOverlayStore } from "../state/chat-overlay";
import { projectStream } from "../stream/project-stream";
import { buildProjectionInput } from "../stream-model";
import type { TurnItem } from "../stream/types";
import { createChatActions } from "./actions";
import type { ChatActions, ChatActionsContext, ChatHostClient, ChatToast } from "./actions";

vi.mock("../../shell/dialogs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shell/dialogs")>();
  return { ...actual, confirm: vi.fn(), prompt: vi.fn() };
});

import { confirm } from "../../shell/dialogs";

beforeEach(() => {
  vi.clearAllMocks();
});

function userRow(id: number, position: number, text = `Prompt ${id}`): ChatTurn {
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

function tailRow(
  id: number,
  position: number,
  slot: string,
  member: number | null = null,
  text = `Reply ${id}`,
): ChatTurn {
  return {
    id,
    ts: 1,
    role: "assistant",
    member,
    text,
    position,
    compressed: false,
    meta: { slot },
  };
}

function pageOf(rows: readonly ChatTurn[]): TurnWindowPage {
  return { turns: [...rows], has_more: false, next_before: 0 };
}

/** One committed current turn: a primary and a party reply with candidates. */
function currentSlots(primaryId: number, partyId: number): SyncSlot[] {
  return [
    fakeSlot({
      key: "main",
      committed: primaryId,
      position: 1500,
      candidates: [{ id: `main:1:${primaryId}`, text: `Reply ${primaryId}` }],
    }),
    fakeSlot({
      key: "party:2",
      member: 2,
      committed: partyId,
      position: 1600,
      candidates: [{ id: `party:2:1:${partyId}`, text: `Party ${partyId}` }],
    }),
  ];
}

interface HarnessOptions {
  rows: ChatTurn[];
  anchor?: number;
  slots?: SyncSlot[];
  /** A mutation hook; returning a row id drops it from the served window. */
  onMutation?(method: string, args: readonly unknown[]): number | null;
}

interface Harness {
  actions: ChatActions;
  ctx: ChatActionsContext;
  client: ChatHostClient;
  toast: ReturnType<typeof vi.fn>;
  events: string[];
  turns: TurnItem[];
  queryClient: QueryClient;
  overlay: ChatOverlayStore;
}

function harness(options: HarnessOptions): Harness {
  const events: string[] = [];
  let rows = [...options.rows];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });

  const turnsFn = async (): Promise<{
    pages: TurnWindowPage[];
    pageParams: unknown[];
  }> => {
    events.push("turns");
    // The same shape `useInfiniteQuery` stores: `liveTurns` reads `.pages`.
    return { pages: [pageOf(rows)], pageParams: [0] };
  };
  const syncFn = async () => {
    events.push("sync");
    return fakeSnapshot({
      history: rows,
      current_turn: { anchor_id: options.anchor ?? 0, slots: options.slots ?? [] },
    });
  };

  queryClient.setQueryData(chatKeys.turns(1), { pages: [pageOf(rows)], pageParams: [0] });
  queryClient.setQueryData(
    chatKeys.sync(1),
    fakeSnapshot({
      history: rows,
      current_turn: { anchor_id: options.anchor ?? 0, slots: options.slots ?? [] },
    }),
  );
  // Fresh data + infinite staleTime: subscribing must not fetch on mount.
  const turnsObserver = new QueryObserver(queryClient, {
    queryKey: chatKeys.turns(1),
    queryFn: turnsFn,
    staleTime: Infinity,
  });
  const syncObserver = new QueryObserver(queryClient, {
    queryKey: chatKeys.sync(1),
    queryFn: syncFn,
    staleTime: Infinity,
  });
  turnsObserver.subscribe(() => {});
  syncObserver.subscribe(() => {});
  if (events.length > 0) throw new Error("observer mounted with a fetch");

  const overlay = createChatOverlay();
  overlay.applySnapshot(
    fakeSnapshot({
      history: rows,
      current_turn: { anchor_id: options.anchor ?? 0, slots: options.slots ?? [] },
    }),
  );
  const overlayState = overlay.getState();
  const turns = projectStream(
    buildProjectionInput({ pages: [pageOf(rows)], overlay: overlayState }),
  ).items;

  const mutation = (method: string) => async (...args: unknown[]): Promise<unknown> => {
    events.push("mutation");
    const drop = options.onMutation?.(method, args) ?? null;
    if (drop !== null) rows = rows.filter((row) => row.id !== drop);
    return {};
  };
  const client: ChatHostClient = {
    selectCandidate: vi.fn(mutation("selectCandidate")),
    deleteCandidate: vi.fn(async () => {
      events.push("mutation");
      return { index: 0, total: 0 };
    }),
    editTurn: vi.fn(mutation("editTurn")),
    deleteTurn: vi.fn(mutation("deleteTurn")),
    regenerate: vi.fn(mutation("regenerate")),
    generateParty: vi.fn(mutation("generateParty")),
    setGreetingIndex: vi.fn(mutation("setGreetingIndex")),
  };
  const positions = new Map(rows.map((row) => [row.id, row.position]));
  const toast = vi.fn((_payload: ChatToast) => {
    events.push("toast");
  });
  const ctx: ChatActionsContext = {
    chatId: 1,
    client,
    overlay,
    queryClient,
    coverage: { live: false, rangeStart: null, targetIds: [] },
    positionOf: (turnId) => positions.get(turnId) ?? null,
    turns,
    anchorId: overlayState.anchorId,
    memberNameFor: (member) => (member === null ? null : `#${member}`),
    candidateIds: () => [],
    notify: vi.fn(),
    toast,
    stop: vi.fn(),
  };
  return {
    actions: createChatActions(ctx),
    ctx,
    client,
    toast,
    events,
    turns,
    queryClient,
    overlay,
  };
}

function entry(menu: readonly MenuAction[], id: string): MenuAction {
  const found = menu.find((item) => item.id === id);
  if (!found) throw new Error(`menu entry ${id} missing`);
  return found;
}

/** Runs one menu entry, then the confirm it opened. */
function openAndConfirm(action: MenuAction): ConfirmOptions {
  action.run(undefined);
  const options = vi.mocked(confirm).mock.calls.at(-1)?.[0];
  if (!options) throw new Error("confirm was not opened");
  options.onConfirm?.();
  return options;
}

/** Two sealed turns: turn 0 owns a primary and a party reply. */
const SEALED_TWO_TURNS: ChatTurn[] = [
  userRow(10, 1000),
  tailRow(11, 1500, "main"),
  tailRow(12, 1600, "party:2", 2),
  userRow(20, 5000),
  tailRow(21, 5500, "main"),
];

/** The same history with the newer turn as the live scope. */
const LIVE_TWO_TURNS: ChatTurn[] = [...SEALED_TWO_TURNS, tailRow(22, 5600, "party:2", 2)];

function liveWorld(): Harness {
  return harness({ rows: LIVE_TWO_TURNS, anchor: 20, slots: currentSlots(21, 22) });
}

describe("C-16 mutation refresh", () => {
  it("mutation-refetch-after-range-delete", async () => {
    const h = liveWorld();
    const primaryMenu = h.actions.rowActions(h.turns[1].tail[0]);
    const cases: MenuAction[] = [
      entry(primaryMenu, "r2"),
      entry(primaryMenu, "regenerate-party"),
      entry(h.actions.groupActions(h.turns[1]), "r4"),
      entry(h.actions.openerActions(h.turns[1]), "r6"),
    ];
    for (const action of cases) {
      h.events.length = 0;
      vi.mocked(confirm).mockClear();
      openAndConfirm(action);
      await vi.waitFor(() =>
        expect(h.events.filter((event) => event === "turns")).toHaveLength(1),
      );
      expect(h.events.filter((event) => event === "sync")).toHaveLength(1);
      // The response is authoritative: the mutation lands before both refetches.
      expect(h.events[0]).toBe("mutation");
    }
  });

  it("delete-boundary-deletes-turn", async () => {
    const h = harness({ rows: SEALED_TWO_TURNS });
    const menu = h.actions.openerActions(h.turns[0]);
    const r6 = entry(menu, "r6");
    expect(r6.label).toBe("Delete turn");
    const options = openAndConfirm(r6);
    expect(options.body).toBe("Delete this turn? Removes the message and its 2 replies.");
    expect(h.client.deleteTurn).toHaveBeenCalledTimes(1);
    // Bounded: the opener row only, never a later turn or tail row.
    expect(h.client.deleteTurn).toHaveBeenCalledWith(1, 10);
    expect(vi.mocked(h.client.deleteTurn).mock.calls.map((call) => call[1])).toEqual([10]);

    // The success toast lands only after the response and both refetches.
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
    expect(h.toast).toHaveBeenCalledWith({
      title: "Turn deleted",
      message: "The turn and its replies were removed.",
    });
    expect(h.events.filter((event) => event === "turns")).toHaveLength(1);
    expect(h.events.filter((event) => event === "sync")).toHaveLength(1);
    expect(h.events[0]).toBe("mutation");
    expect(h.events.at(-1)).toBe("toast");
    expect(h.ctx.notify).not.toHaveBeenCalled();
  });

  it("delete-boundary-toast-silent-on-failure", async () => {
    const conflict = harness({ rows: SEALED_TWO_TURNS });
    vi.mocked(conflict.client.deleteTurn).mockRejectedValueOnce(
      new ApiError(409, "Generation in progress"),
    );
    openAndConfirm(entry(conflict.actions.openerActions(conflict.turns[0]), "r6"));
    await vi.waitFor(() =>
      expect(conflict.ctx.notify).toHaveBeenCalledWith("Generation in progress"),
    );
    expect(conflict.toast).not.toHaveBeenCalled();

    const failed = harness({ rows: SEALED_TWO_TURNS });
    vi.mocked(failed.client.deleteTurn).mockRejectedValueOnce(
      new ApiError(500, "Server exploded"),
    );
    openAndConfirm(entry(failed.actions.openerActions(failed.turns[0]), "r6"));
    await vi.waitFor(() =>
      expect(failed.ctx.notify).toHaveBeenCalledWith("Server exploded"),
    );
    expect(failed.toast).not.toHaveBeenCalled();
    expect(failed.events).toEqual([]);
  });

  it("delete-boundary-toast-silent-on-stale-confirm", () => {
    const h = harness({ rows: SEALED_TWO_TURNS });
    entry(h.actions.openerActions(h.turns[0]), "r6").run(undefined);
    const options = vi.mocked(confirm).mock.calls.at(-1)?.[0];
    if (!options) throw new Error("confirm was not opened");
    // The turn lost a reply while the confirm was open: refuse the mutation.
    h.queryClient.setQueryData(chatKeys.turns(1), {
      pages: [pageOf(SEALED_TWO_TURNS.filter((row) => row.id !== 12))],
      pageParams: [0],
    });
    options.onConfirm?.();
    expect(h.client.deleteTurn).not.toHaveBeenCalled();
    expect(h.ctx.notify).toHaveBeenCalledWith(
      "The turn changed while the confirm was open. Nothing was deleted; run the action again.",
    );
    expect(h.toast).not.toHaveBeenCalled();
  });

  it("delete-one-response", async () => {
    const h = harness({
      rows: SEALED_TWO_TURNS,
      onMutation: (method, args) =>
        method === "deleteTurn" && args[1] === 12 ? 12 : null,
    });
    const menu = h.actions.rowActions(h.turns[0].tail[1]);
    const r6 = entry(menu, "r6");
    expect(r6.label).toBe("Delete reply");
    const options = openAndConfirm(r6);
    expect(options.body).toBe(
      "Delete this reply? Removes 1 message. The turn keeps its ordinal.",
    );
    expect(h.client.deleteTurn).toHaveBeenCalledTimes(1);
    // One committed row, addressed by its own id.
    expect(h.client.deleteTurn).toHaveBeenCalledWith(1, 12);

    await vi.waitFor(() => {
      const data = h.queryClient.getQueryData<{
        pages: TurnWindowPage[];
        pageParams: unknown[];
      }>(chatKeys.turns(1));
      const gone = data?.pages[0]?.turns.some((row) => row.id === 12) === false;
      expect(gone).toBe(true);
    });
    const data = h.queryClient.getQueryData<{
      pages: TurnWindowPage[];
      pageParams: unknown[];
    }>(chatKeys.turns(1));
    const model = projectStream(
      buildProjectionInput({ pages: data?.pages ?? [], overlay: h.overlay.getState() }),
    );
    // The row is gone; both turns keep their ordinals and their other rows.
    expect(model.items.map((item) => item.ordinal)).toEqual([0, 1]);
    expect(model.items.map((item) => item.tail.length)).toEqual([1, 1]);
  });
});
