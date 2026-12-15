// Turn action gates (ui-composer-jobs.md C-13, 5.13.4; section 11 Phase 3 rows
// `actions-disabled-under-generation`, `coverage-older-target-blocked`,
// `coverage-r6-older-row-allowed`, `stop-replaces-disabled-action`,
// `regenerate-older-is-r4`, `regenerate-confirm-recomputes`).
//
// The host layer is exercised through `createChatActions` with a real
// `ChatActionsContext`: one Query cache window, one overlay, one fake HTTP
// seam. `shell/dialogs` is mocked so a confirm opens and confirms
// deterministically (the real helper returns a modal id, not a promise).

import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuAction } from "../../shell/menu";
import type { ConfirmOptions } from "../../shell/dialogs";
import { fakeSlot, fakeSnapshot } from "../../test/chat-server";
import { chatKeys } from "../data/keys";
import type { ChatTurn, SyncSlot } from "../data/wire";
import { createChatOverlay } from "../state/chat-overlay";
import { projectStream } from "../stream/project-stream";
import { buildProjectionInput } from "../stream-model";
import type { TurnItem } from "../stream/types";
import { createChatActions } from "./actions";
import type { ChatActions, ChatActionsContext, ChatHostClient } from "./actions";

vi.mock("../../shell/dialogs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shell/dialogs")>();
  return { ...actual, confirm: vi.fn(), prompt: vi.fn() };
});

import { confirm } from "../../shell/dialogs";

const LIVE_REASON = "Generation in progress";
const STALE_CONFIRM =
  "The turn changed while the confirm was open. Nothing was deleted; run the action again.";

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

function pageOf(rows: readonly ChatTurn[]) {
  return { turns: [...rows], has_more: false, next_before: 0 };
}

function fakeClient(): ChatHostClient {
  return {
    selectCandidate: vi.fn(async () => ({})),
    deleteCandidate: vi.fn(async () => ({ index: 0, total: 0 })),
    editTurn: vi.fn(async () => ({})),
    deleteTurn: vi.fn(async () => ({})),
    regenerate: vi.fn(async () => ({})),
    generateParty: vi.fn(async () => ({})),
    setGreetingIndex: vi.fn(async () => ({})),
  };
}

interface World {
  actions: ChatActions;
  ctx: ChatActionsContext;
  client: ChatHostClient;
  notify: ReturnType<typeof vi.fn>;
  turns: TurnItem[];
  queryClient: QueryClient;
}

interface WorldOptions {
  rows: ChatTurn[];
  live?: boolean;
  rangeStart?: number | null;
  /** The overlay's anchor row; absent means every turn is sealed. */
  anchor?: number;
  slots?: SyncSlot[];
}

function world(options: WorldOptions): World {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(chatKeys.turns(1), {
    pages: [pageOf(options.rows)],
    pageParams: [0],
  });
  const overlay = createChatOverlay();
  overlay.applySnapshot(
    fakeSnapshot({
      history: options.rows,
      current_turn: { anchor_id: options.anchor ?? 0, slots: options.slots ?? [] },
    }),
  );
  const overlayState = overlay.getState();
  const turns = projectStream(
    buildProjectionInput({ pages: [pageOf(options.rows)], overlay: overlayState }),
  ).items;
  const positions = new Map(options.rows.map((row) => [row.id, row.position]));
  const client = fakeClient();
  const notify = vi.fn();
  const stop = vi.fn();
  const ctx: ChatActionsContext = {
    chatId: 1,
    client,
    overlay,
    queryClient,
    coverage: {
      live: options.live === true,
      rangeStart: options.rangeStart ?? null,
      targetIds: [],
    },
    positionOf: (turnId) => positions.get(turnId) ?? null,
    turns,
    anchorId: overlayState.anchorId,
    memberNameFor: (member) => (member === null ? null : member === 0 ? "You" : `#${member}`),
    candidateIds: () => [],
    notify,
    toast: vi.fn(),
    stop,
  };
  return { actions: createChatActions(ctx), ctx, client, notify, turns, queryClient };
}

function entry(menu: readonly MenuAction[], id: string): MenuAction {
  const found = menu.find((item) => item.id === id);
  if (!found) throw new Error(`menu entry ${id} missing`);
  return found;
}

function lastConfirm(): ConfirmOptions {
  const options = vi.mocked(confirm).mock.calls.at(-1)?.[0];
  if (!options) throw new Error("confirm was not opened");
  return options;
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

/** Two turns: the older one sealed, the newer one the live scope. */
function twoTurns(options: { live?: boolean; rangeStart?: number | null } = {}): World {
  return world({
    rows: [
      userRow(10, 1000),
      tailRow(11, 1500, "main"),
      tailRow(12, 1600, "party:2", 2),
      userRow(20, 5000),
      tailRow(21, 5500, "main"),
      tailRow(22, 5600, "party:2", 2),
    ],
    anchor: 20,
    slots: currentSlots(21, 22),
    ...options,
  });
}

describe("turn action gates", () => {
  it("actions-disabled-under-generation", () => {
    // A live job targeting the older boundary puts every later row in range.
    const older = world({
      rows: [
        userRow(10, 1000),
        tailRow(11, 1500, "main"),
        userRow(20, 5000),
        tailRow(21, 5500, "main"),
      ],
      live: true,
      rangeStart: 1000,
    });
    const sealedTurn = older.turns[0];
    const sealedMenu = older.actions.rowActions(sealedTurn.tail[0]);
    expect(entry(sealedMenu, "r2").disabled).toBe(true);
    expect(entry(sealedMenu, "r2").disabledReason).toBe(LIVE_REASON);
    expect(entry(sealedMenu, "r6").disabled).toBe(true);
    expect(entry(sealedMenu, "edit").disabled).toBe(true);
    expect(entry(sealedMenu, "stop").label).toBe("Stop generation");
    // R4 on the group menu is a forward delete: blocked whenever live.
    expect(entry(older.actions.groupActions(sealedTurn), "r4").disabled).toBe(true);
    // R5 is the empty-tail generator, gated by the same live flag.
    expect(older.actions.canGenerateReplies(sealedTurn)).toBe(false);
    expect(older.actions.generateReason(sealedTurn)).toBe(LIVE_REASON);
    older.actions.generateReplies(sealedTurn);
    expect(older.client.regenerate).not.toHaveBeenCalled();

    // A live reply on the newest turn: R6/Edit/R1 block only inside the range.
    const current = twoTurns({ live: true, rangeStart: 5000 });
    const primary = current.turns[1].tail[0];
    const inRange = current.actions.rowActions(primary);
    expect(entry(inRange, "r2").disabled).toBe(true);
    expect(entry(inRange, "regenerate-party").disabled).toBe(true);
    expect(entry(inRange, "r6").disabled).toBe(true);
    expect(entry(inRange, "stop").label).toBe("Stop generation");

    const olderPrimary = current.turns[0].tail[0];
    const outOfRange = current.actions.rowActions(olderPrimary);
    expect(entry(outOfRange, "r6").disabled).toBeUndefined();
    expect(entry(outOfRange, "edit").disabled).toBeUndefined();
    expect(current.actions.variantGate(olderPrimary).disabled).toBe(false);
    expect(current.actions.variantGate(primary).disabled).toBe(true);
    // R2 still yields to the chat-wide live flag (M-17 cascade).
    expect(entry(outOfRange, "r2").disabled).toBe(true);
  });

  it("coverage-older-target-blocked", () => {
    const w = twoTurns({ live: true, rangeStart: 5000 });
    const sealed = w.turns[0];
    expect(entry(w.actions.rowActions(sealed.tail[0]), "r2").disabled).toBe(true);
    expect(entry(w.actions.openerActions(sealed), "r2").disabled).toBe(true);
  });

  it("coverage-r6-older-row-allowed", () => {
    const w = twoTurns({ live: true, rangeStart: 5000 });
    const olderParty = w.turns[0].tail[1];
    const menu = w.actions.rowActions(olderParty);
    expect(entry(menu, "r6").disabled).toBeUndefined();
    expect(menu.some((item) => item.id === "stop")).toBe(false);
    expect(w.actions.variantGate(olderParty).disabled).toBe(false);
    // Contrast: the row inside the live range is blocked.
    expect(entry(w.actions.rowActions(w.turns[1].tail[1]), "r6").disabled).toBe(true);
  });

  it("stop-replaces-disabled-action", () => {
    const w = world({
      rows: [userRow(10, 1000), tailRow(11, 1500, "main")],
      live: true,
      rangeStart: 1000,
    });
    const menu = w.actions.rowActions(w.turns[0].tail[0]);
    const r2 = entry(menu, "r2");
    // The entry keeps its label and its reason; stop is an additional item.
    expect(r2.label).toBe("Regenerate reply");
    expect(r2.disabled).toBe(true);
    expect(r2.disabledReason).toBe(LIVE_REASON);
    const stop = entry(menu, "stop");
    expect(stop.label).toBe("Stop generation");
    stop.run(undefined);
    expect(w.ctx.stop).toHaveBeenCalledTimes(1);
  });

  it("regenerate-older-is-r4", () => {
    const w = world({
      rows: [
        userRow(10, 1000),
        tailRow(11, 1500, "main"),
        tailRow(12, 1600, "party:2", 2),
        tailRow(13, 1700, "universe:1"),
        userRow(20, 5000),
        tailRow(21, 5500, "main"),
      ],
    });
    const menu = w.actions.groupActions(w.turns[0]);
    const r4 = entry(menu, "r4");
    expect(r4.label).toBe("Regenerate from this turn");
    r4.run(undefined);
    const options = lastConfirm();
    expect(options.title).toBe("Regenerate from this turn");
    expect(options.body).toBe(
      "Regenerate from Turn 0? Deletes 5 messages across 1 turns, including everything after Turn 0. Not recoverable.",
    );
    options.onConfirm?.();
    expect(w.client.regenerate).toHaveBeenCalledTimes(1);
    // The request truncates from the sealed turn's opener.
    expect(w.client.regenerate).toHaveBeenCalledWith(1, 10, undefined);
  });

  it("regenerate-confirm-recomputes", () => {
    const rows = [
      userRow(10, 1000),
      tailRow(11, 1500, "main"),
      tailRow(12, 1600, "party:2", 2),
    ];
    const slots = currentSlots(11, 12);
    const w = world({ rows, anchor: 10, slots });
    const invalidated = vi.spyOn(w.queryClient, "invalidateQueries");

    entry(w.actions.rowActions(w.turns[0].tail[0]), "r2").run(undefined);
    const opened = lastConfirm();
    expect(opened.body).toBe(
      "Regenerate the universe reply? Deletes 1 universe reply, 1 party replies and 0 follow-up. 2 messages, not recoverable.",
    );

    // The projection gained a follow-up while the dialog was open: refuse.
    w.queryClient.setQueryData(chatKeys.turns(1), {
      pages: [pageOf([...rows, tailRow(13, 1700, "universe:1")])],
      pageParams: [0],
    });
    opened.onConfirm?.();
    expect(w.client.regenerate).not.toHaveBeenCalled();
    expect(w.notify).toHaveBeenCalledWith(STALE_CONFIRM);
    expect(invalidated).not.toHaveBeenCalled();

    // Unchanged projection: the same open/confirm pair submits one mutation.
    const stable = world({ rows, anchor: 10, slots });
    entry(stable.actions.rowActions(stable.turns[0].tail[0]), "r2").run(undefined);
    lastConfirm().onConfirm?.();
    expect(stable.client.regenerate).toHaveBeenCalledTimes(1);
    expect(stable.client.regenerate).toHaveBeenCalledWith(1, 10, undefined);
  });
});
