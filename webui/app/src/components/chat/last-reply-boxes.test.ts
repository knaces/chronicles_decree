import { describe, expect, it } from "vitest";
import {
  canSwipe,
  draftBoxes,
  draftIdentifier,
  draftRole,
  greetingTurn,
  originalBoxes,
  pendingBoxes,
} from "./last-reply-boxes";
import type { ChatTurn, DraftGroup, DraftState, PartyJob } from "../../api/types";

function draft(patch: Partial<DraftState>): DraftState {
  return {
    draft_key: "d1",
    group_id: "g1",
    kind: "reply",
    slot: "main",
    position: 1000,
    index: 0,
    variants: ["hello"],
    total: 1,
    pending: false,
    dirty: false,
    can_regenerate: true,
    stale: false,
    owner_kind: "universe",
    owner_member: 0,
    target_kind: "universe",
    ...patch,
  } as DraftState;
}

function turn(patch: Partial<ChatTurn>): ChatTurn {
  return { id: 1, role: "assistant", text: "t", position: 1000, ...patch } as ChatTurn;
}

describe("last-reply box builders", () => {
  it("orders drafts by group then position and names their owner", () => {
    const groups = [
      { group_id: "g1", state: "open", drafts: [] },
      { group_id: "g2", state: "open", drafts: [] },
    ] as DraftGroup[];
    const boxes = draftBoxes(
      {
        a: draft({ draft_key: "a", group_id: "g2", position: 2000, owner_kind: "party", owner_member: 3 }),
        b: draft({ draft_key: "b", group_id: "g1", position: 1000 }),
        c: draft({ draft_key: "c", group_id: "g1", position: 500, kind: "greeting" }),
      },
      groups,
      true,
      (id) => `member-${id}`,
    );
    expect(boxes.map((box) => box.draft.draft_key)).toEqual(["c", "b", "a"]);
    expect(boxes[0].name).toBe("Greeting");
    expect(boxes[2].name).toBe("member-3");
  });

  it("hides party drafts when the panel is the reading surface", () => {
    const boxes = draftBoxes(
      { p: draft({ owner_kind: "party", owner_member: 2 }), u: draft({ draft_key: "u" }) },
      [],
      false,
      () => "x",
    );
    expect(boxes.map((box) => box.draft.draft_key)).toEqual(["u"]);
  });

  it("reserves pending party slots and borrows the live job text", () => {
    const boxes = pendingBoxes({
      drafts: {
        p: draft({ draft_key: "p", kind: "party", pending: true, owner_member: 4, position: 1000 }),
      },
      jobs: { 4: { state: "generating", text: "partial" } as PartyJob },
      streaming: false,
      buffer: "",
      reasoning: "",
      partyVisible: true,
      memberName: (id) => `m${id}`,
    });
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ key: "p", name: "m4", text: "partial", state: "generating" });
  });

  it("keeps captured swipe originals that are no longer in the tail", () => {
    const captured = [turn({ id: 7 }), turn({ id: 8 })];
    expect(originalBoxes([turn({ id: 7 })], [], { g1: captured }).map((t) => t.id)).toEqual([8]);
  });

  it("classifies swipes, greetings, and draft identity", () => {
    expect(canSwipe(turn({ role: "assistant" }))).toBe(true);
    expect(canSwipe(turn({ role: "user" }))).toBe(false);
    expect(canSwipe(turn({ meta: { system: true } } as never))).toBe(false);
    expect(greetingTurn(turn({ meta: { owner_kind: "greeting" } } as never))).toBe(true);
    expect(draftRole(draft({ kind: "greeting" }))).toBe("greeting");
    expect(draftRole(draft({ owner_kind: "party" }))).toBe("party");
    expect(draftIdentifier(draft({ slot: "party", anchor_turn_id: 4, stale: true }))).toContain(
      "after #4",
    );
  });
});
