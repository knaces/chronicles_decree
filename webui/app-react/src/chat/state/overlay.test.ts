// Chat overlay (ui-chat-stream.md 2, 7): boundary slots never become stages,
// structural vs text revisions stay separate, swipes roll back on the server
// selection, and a gap drops swipes without losing the anchor.

import { describe, expect, it } from "vitest";
import { createChatOverlay } from "./chat-overlay";
import type { ChatSyncSnapshot, SyncSlot } from "../data/wire";
import { fakeSnapshot } from "../../test/chat-server";

function slot(overrides: Partial<SyncSlot> & { key: string }): SyncSlot {
  return {
    index: 0,
    committed: 0,
    pending: true,
    candidates: [],
    ...overrides,
  };
}

function snapshot(overrides: Partial<ChatSyncSnapshot> = {}): ChatSyncSnapshot {
  return fakeSnapshot({
    epoch: 2,
    seq: 10,
    current_turn: {
      anchor_id: 42,
      position: 2000,
      slots: [
        slot({ key: "user", committed: 42, pending: false }),
        slot({ key: "greeting", committed: 7, pending: false, locked: true }),
        slot({
          key: "main",
          candidates: [{ id: "main:0", text: "hello" }],
          position: 3000,
        }),
        slot({
          key: "party:2",
          member: 2,
          candidates: [{ id: "party:2:0", text: "hi" }],
          position: 3100,
        }),
        slot({
          key: "universe:1",
          candidates: [{ id: "universe:1:0", text: "scene" }],
          position: 3200,
        }),
      ],
    },
    ...overrides,
  });
}

/** One current turn whose primary stage has no text yet: the fresh-scope case. */
function emptyPrimary(): ChatSyncSnapshot {
  return fakeSnapshot({
    current_turn: {
      anchor_id: 42,
      position: 2000,
      slots: [
        slot({ key: "user", committed: 42, pending: false }),
        slot({ key: "main", position: 3000 }),
      ],
    },
  });
}

describe("createChatOverlay", () => {
  it("maps slots to stages and never maps the boundary", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const state = overlay.getState();
    expect(state.anchorId).toBe(42);
    expect(state.epoch).toBe(2);
    expect(state.seq).toBe(10);
    expect(state.health).toBe("live");
    expect(state.stages.map((stage) => [stage.slotKey, stage.stage, stage.member])).toEqual([
      ["main", "primary", null],
      ["party:2", "party", 2],
      ["universe:1", "followup", null],
    ]);
    expect(state.stages.some((stage) => stage.slotKey === "user" || stage.slotKey === "greeting")).toBe(false);
  });

  it("maps a continuation stage key to primary and keeps the raw key", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(
      fakeSnapshot({
        current_turn: {
          anchor_id: 42,
          position: 2000,
          slots: [
            slot({ key: "main", committed: 42, pending: false }),
            slot({
              key: "main:continue",
              candidates: [{ id: "main:continue:0", text: "more" }],
              position: 3000,
            }),
          ],
        },
      }),
    );
    const state = overlay.getState();
    expect(state.stages.map((stage) => [stage.slotKey, stage.stage])).toEqual([
      ["main", "primary"],
      ["main:continue", "primary"],
    ]);
    expect(state.stageText.get("main:continue")).toBe("more");
  });

  it("reserves a placeholder for every uncommitted stage", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    expect(overlay.getState().placeholders).toEqual([
      { stage: "primary", member: null, afterRowId: 42, reservedPosition: 3000 },
      { stage: "party", member: 2, afterRowId: 42, reservedPosition: 3100 },
      { stage: "followup", member: null, afterRowId: 42, reservedPosition: 3200 },
    ]);
  });

  it("bumps only the stage text revision on a delta", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const structureRev = overlay.getState().structureRev;
    const primary = overlay.getState().stageText.revision("main");
    const party = overlay.getState().stageText.revision("party:2");

    overlay.applyEvent("stream_delta", { slot: "main", text: " world" }, 11);

    const state = overlay.getState();
    expect(state.structureRev).toBe(structureRev);
    expect(state.stageText.get("main")).toBe("hello world");
    expect(state.stageText.revision("main")).toBe(primary + 1);
    expect(state.stageText.revision("party:2")).toBe(party);
    expect(state.seq).toBe(11);
  });

  it("retracts the trailing code points without a structural bump", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const structureRev = overlay.getState().structureRev;
    overlay.applyEvent("stream_delta", { slot: "main", text: "abcdef" }, 11);
    overlay.applyEvent("stream_retract", { slot: "main", chars: 2 }, 12);
    expect(overlay.getState().stageText.get("main")).toBe("helloabcd");
    expect(overlay.getState().structureRev).toBe(structureRev);
  });

  it("marks an empty stage streaming on its first non-empty delta, once", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(emptyPrimary());
    const structureRev = overlay.getState().structureRev;
    expect(overlay.getState().stages[0].streaming).toBe(false);

    // An empty delta carries no text: still a reservation, no bump.
    overlay.applyEvent("stream_delta", { slot: "main", text: "" }, 11);
    expect(overlay.getState().stages[0].streaming).toBe(false);
    expect(overlay.getState().structureRev).toBe(structureRev);

    overlay.applyEvent("stream_delta", { slot: "main", text: "Hel" }, 12);
    expect(overlay.getState().stages[0].streaming).toBe(true);
    expect(overlay.getState().structureRev).toBe(structureRev + 1);

    // Every later token is text-only: no second projection.
    overlay.applyEvent("stream_delta", { slot: "main", text: "lo" }, 13);
    expect(overlay.getState().stageText.get("main")).toBe("Hello");
    expect(overlay.getState().stages[0].streaming).toBe(true);
    expect(overlay.getState().structureRev).toBe(structureRev + 1);
  });

  it("clears the streaming mark only when a retraction empties the stage", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(emptyPrimary());
    overlay.applyEvent("stream_delta", { slot: "main", text: "abc" }, 11);
    const marked = overlay.getState().structureRev;

    overlay.applyEvent("stream_retract", { slot: "main", chars: 1 }, 12);
    expect(overlay.getState().stageText.get("main")).toBe("ab");
    expect(overlay.getState().stages[0].streaming).toBe(true);
    expect(overlay.getState().structureRev).toBe(marked);

    overlay.applyEvent("stream_retract", { slot: "main", chars: 5 }, 13);
    expect(overlay.getState().stageText.get("main")).toBe("");
    expect(overlay.getState().stages[0].streaming).toBe(false);
    expect(overlay.getState().structureRev).toBe(marked + 1);
  });

  it("clears the streaming mark on slot_final and on commit", () => {
    const finalized = createChatOverlay();
    finalized.applySnapshot(emptyPrimary());
    finalized.applyEvent("stream_delta", { slot: "main", text: "abc" }, 11);
    expect(finalized.getState().stages[0].streaming).toBe(true);
    finalized.applyEvent("slot_final", { slot: "main", text: "abc" }, 12);
    expect(finalized.getState().stages[0].streaming).toBe(false);
    expect(finalized.getState().stageText.get("main")).toBe("abc");

    const committed = createChatOverlay();
    committed.applySnapshot(emptyPrimary());
    committed.applyEvent("stream_delta", { slot: "main", text: "abc" }, 11);
    committed.applyEvent(
      "turn_committed",
      { slot: "main", committed_id: 55, position: 3000, text: "abc" },
      12,
    );
    expect(committed.getState().stages[0].streaming).toBe(false);

    // A reset rebuilds the stage with the mark cleared.
    const reset = createChatOverlay();
    reset.applySnapshot(emptyPrimary());
    reset.applyEvent("stream_delta", { slot: "main", text: "abc" }, 11);
    reset.applyEvent("current_turn_reset", {
      anchor_id: 42,
      position: 2000,
      slots: [slot({ key: "main", position: 3000 })],
    }, 12);
    expect(reset.getState().stages[0]?.streaming).toBe(false);
  });

  it("selects a candidate locally and rolls back on the server selection", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(
      fakeSnapshot({
        current_turn: {
          anchor_id: 42,
          slots: [
            slot({
              key: "main",
              candidates: [
                { id: "main:0", text: "first" },
                { id: "main:1", text: "second" },
              ],
              index: 0,
              pending: false,
            }),
          ],
        },
      }),
    );
    const structureRev = overlay.getState().structureRev;

    overlay.selectStage("main", 1);
    expect(overlay.getState().stages[0].index).toBe(1);
    expect(overlay.getState().stageText.get("main")).toBe("second");
    expect(overlay.getState().structureRev).toBe(structureRev + 1);

    overlay.applyEvent("slot_select", { slot: "main", candidate_id: "main:0" }, 1);
    expect(overlay.getState().stages[0].index).toBe(0);
    expect(overlay.getState().stageText.get("main")).toBe("first");
  });

  it("appends a swipe candidate and selects it", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    overlay.applyEvent(
      "slot_candidate_add",
      { slot: "main", candidate_id: "main:1", text: "another" },
      11,
    );
    expect(overlay.getState().stages[0].candidates).toEqual(["hello", "another"]);
    expect(overlay.getState().stages[0].index).toBe(1);
    overlay.applyEvent("slot_select", { slot: "main", candidate_id: "main:0" }, 12);
    expect(overlay.getState().stages[0].index).toBe(0);
    expect(overlay.getState().stageText.get("main")).toBe("hello");
  });

  it("creates a stage from a candidate add without duplicating the text", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    overlay.applyEvent(
      "slot_candidate_add",
      { slot: "party:3", member: 3, candidate_id: "party:3:0", text: "entry" },
      11,
    );
    const stage = overlay.getState().stages.find((item) => item.slotKey === "party:3");
    expect(stage?.candidates).toEqual(["entry"]);
    expect(stage?.index).toBe(0);
    expect(stage?.member).toBe(3);
  });

  it("drops stages and placeholders on a gap but keeps the anchor", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    overlay.markGap();
    const state = overlay.getState();
    expect(state.health).toBe("gap");
    expect(state.stages).toEqual([]);
    expect(state.placeholders).toEqual([]);
    expect(state.anchorId).toBe(42);
    expect(state.epoch).toBe(2);
  });

  it("flags an epoch change and rebuilds the annotation", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const next = snapshot({
      epoch: 3,
      current_turn: {
        anchor_id: 60,
        slots: [slot({ key: "main", candidates: [{ id: "main:0", text: "new" }] })],
      },
    });
    const result = overlay.applySnapshot(next);
    expect(result.epochChanged).toBe(true);
    expect(overlay.getState().epoch).toBe(3);
    expect(overlay.getState().anchorId).toBe(60);
    expect(overlay.getState().stages.map((stage) => stage.slotKey)).toEqual(["main"]);
    expect(overlay.getState().stageText.get("main")).toBe("new");
  });

  it("ignores unknown events but advances the cursor", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const structureRev = overlay.getState().structureRev;
    overlay.applyEvent("not_a_sync_event", { slot: "main" }, 11);
    expect(overlay.getState().structureRev).toBe(structureRev);
    expect(overlay.getState().seq).toBe(11);
  });

  it("never creates a stage for the boundary slot", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const structureRev = overlay.getState().structureRev;
    overlay.applyEvent("slot_start", { slot: "greeting" }, 11);
    overlay.applyEvent("stream_delta", { slot: "user", text: "nope" }, 12);
    expect(overlay.getState().stages.map((stage) => stage.slotKey)).not.toContain("greeting");
    expect(overlay.getState().stages.map((stage) => stage.slotKey)).not.toContain("user");
    expect(overlay.getState().structureRev).toBe(structureRev);
  });

  it("commits a stage and drops its placeholder", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const structureRev = overlay.getState().structureRev;
    overlay.applyEvent(
      "turn_committed",
      { slot: "main", committed_id: 55, position: 3000, text: "final text" },
      11,
    );
    const state = overlay.getState();
    expect(state.stages[0].committedId).toBe(55);
    expect(state.stages[0].pending).toBe(false);
    expect(state.stageText.get("main")).toBe("final text");
    expect(state.placeholders.map((placeholder) => placeholder.stage)).toEqual(["party", "followup"]);
    expect(state.structureRev).toBe(structureRev + 1);
  });

  it("clears stages on current_turn_closed and keeps the anchor", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    overlay.applyEvent("current_turn_closed", { anchor_id: 42, slots: [] }, 11);
    expect(overlay.getState().stages).toEqual([]);
    expect(overlay.getState().placeholders).toEqual([]);
    expect(overlay.getState().anchorId).toBe(42);
  });

  it("drops a removed slot's stage and placeholder without moving the anchor", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(snapshot());
    const structureRev = overlay.getState().structureRev;

    overlay.applyEvent("slot_remove", { slot: "party:2" }, 11);

    const state = overlay.getState();
    expect(state.stages.map((stage) => stage.slotKey)).toEqual(["main", "universe:1"]);
    expect(state.placeholders.map((placeholder) => placeholder.stage)).toEqual([
      "primary",
      "followup",
    ]);
    expect(state.anchorId).toBe(42);
    expect(state.anchorPosition).toBe(2000);
    expect(state.structureRev).toBe(structureRev + 1);
    expect(state.seq).toBe(11);

    // A second remove of the same slot changes nothing structural.
    overlay.applyEvent("slot_remove", { slot: "party:2" }, 12);
    expect(overlay.getState().stages.map((stage) => stage.slotKey)).toEqual([
      "main",
      "universe:1",
    ]);
  });

  it("keeps a local optimistic boundary until it is cleared", () => {
    const overlay = createChatOverlay();
    overlay.setOptimistic({ clientId: "c1", text: "draft", position: 2100 });
    expect(overlay.getState().optimistic?.text).toBe("draft");
    const structureRev = overlay.getState().structureRev;
    overlay.clearOptimistic();
    expect(overlay.getState().optimistic).toBeNull();
    expect(overlay.getState().structureRev).toBe(structureRev + 1);
  });
});
