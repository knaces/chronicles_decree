// Overlay -> projection input (ui-chat-stream.md 2.1, 9 B1). The slot mapping is
// the server's stage vocabulary: `main`/`main:continue`/`universe:<n>` and
// `party:<member>`, with the boundary identity slot excluded. A pending stage
// with no selected text reserves a position; text never bumps structureRev.

import { describe, expect, it } from "vitest";
import { buildProjectionInput, placeholdersFromStages, slotsToAnnotation } from "./stream-model";
import { createChatOverlay } from "./state/chat-overlay";
import type { OverlayStage } from "./state/chat-overlay";
import type { TurnWindowPage } from "./data/wire";
import { fakeSnapshot, fakeTurn } from "../test/chat-server";

function stage(overrides: Partial<OverlayStage> & { slotKey: string }): OverlayStage {
  return {
    stage: "primary",
    member: null,
    candidates: [],
    index: 0,
    pending: false,
    streaming: false,
    committedId: 0,
    reservedPosition: 0,
    ...overrides,
  };
}

function page(...turns: ReturnType<typeof fakeTurn>[]): TurnWindowPage {
  return { turns, has_more: false, next_before: 0 };
}

describe("slotsToAnnotation", () => {
  it("maps the server slot keys to stages and skips the boundary slots", () => {
    const annotation = slotsToAnnotation([
      stage({ slotKey: "user" }),
      stage({ slotKey: "greeting", stage: "primary" }),
      stage({ slotKey: "main", candidates: ["a"], reservedPosition: 3000 }),
      stage({ slotKey: "main:continue", candidates: ["b"], reservedPosition: 3500 }),
      stage({ slotKey: "main:2", candidates: ["c"], reservedPosition: 3600 }),
      stage({ slotKey: "party:2", stage: "party", member: 2, candidates: ["p"], reservedPosition: 4000 }),
      stage({ slotKey: "party:group", stage: "party", member: null, candidates: ["g"], reservedPosition: 4500 }),
      stage({ slotKey: "universe:3", stage: "followup", candidates: ["u"], reservedPosition: 5000 }),
    ]);

    expect(
      annotation?.stages.map((entry) => ({ stage: entry.stage, member: entry.member })),
    ).toEqual([
      { stage: "primary", member: null },
      { stage: "primary", member: null },
      { stage: "primary", member: null },
      { stage: "party", member: 2 },
      { stage: "party", member: null },
      { stage: "followup", member: null },
    ]);
    expect(annotation?.stages.map((entry) => entry.candidates)).toEqual([
      ["a"],
      ["b"],
      ["c"],
      ["p"],
      ["g"],
      ["u"],
    ]);
  });

  it("returns null when only the boundary slots exist (sealed)", () => {
    expect(slotsToAnnotation([stage({ slotKey: "user" }), stage({ slotKey: "greeting" })])).toBeNull();
    expect(slotsToAnnotation([])).toBeNull();
  });

  it("derives the phase only from a pending stage", () => {
    const primary = slotsToAnnotation([
      stage({ slotKey: "main", candidates: ["a"], pending: true }),
    ]);
    expect(primary?.phase).toBe("reply");
    expect(primary?.pending).toBe(true);

    const party = slotsToAnnotation([
      stage({ slotKey: "party:2", stage: "party", member: 2, pending: true }),
    ]);
    expect(party?.phase).toBe("party");

    const followup = slotsToAnnotation([
      stage({ slotKey: "universe:1", stage: "followup", pending: true }),
    ]);
    expect(followup?.phase).toBe("universe_reaction");

    const settled = slotsToAnnotation([
      stage({ slotKey: "main", candidates: ["a"], committedId: 11 }),
    ]);
    expect(settled?.pending).toBe(false);
    expect("phase" in (settled ?? {})).toBe(false);
  });
});

describe("placeholdersFromStages", () => {
  it("reserves a pending stage with no selected text after the last committed row", () => {
    const placeholders = placeholdersFromStages(
      [
        stage({ slotKey: "main", candidates: ["done"], committedId: 11, reservedPosition: 3000 }),
        stage({ slotKey: "party:2", stage: "party", member: 2, pending: true, reservedPosition: 4000 }),
        stage({ slotKey: "party:3", stage: "party", member: 3, pending: true, candidates: ["text"], reservedPosition: 5000 }),
      ],
      10,
    );

    expect(placeholders).toEqual([
      { stage: "party", member: 2, afterRowId: 11, reservedPosition: 4000 },
    ]);
  });

  it("falls back to the anchor id when nothing committed yet and ignores sealed turns", () => {
    expect(
      placeholdersFromStages([stage({ slotKey: "main", pending: true, reservedPosition: 3000 })], 10),
    ).toEqual([{ stage: "primary", member: null, afterRowId: 10, reservedPosition: 3000 }]);
    expect(placeholdersFromStages([], 10)).toEqual([]);
    expect(placeholdersFromStages([stage({ slotKey: "main", pending: true })], null)).toEqual([]);
  });
});

describe("buildProjectionInput", () => {
  it("returns the page rows and withholds the anchor annotation until its row loads", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(
      fakeSnapshot({
        current_turn: {
          anchor_id: 10,
          position: 1000,
          slots: [
            { key: "user", candidates: [], index: 0, committed: 10, pending: false },
            { key: "main", candidates: [], index: 0, committed: 0, pending: true, position: 3000 },
          ],
        },
      }),
    );

    const beforeRow = buildProjectionInput({
      pages: [page(fakeTurn({ id: 11, position: 3000 }))],
      overlay: overlay.getState(),
    });
    expect(beforeRow.rows).toHaveLength(1);
    expect(beforeRow.annotation).toBeNull();
    expect(beforeRow.placeholders).toEqual([]);

    const withAnchor = buildProjectionInput({
      pages: [
        page(
          fakeTurn({ id: 10, position: 1000, role: "user", member: 0 }),
          fakeTurn({ id: 11, position: 3000 }),
        ),
      ],
      overlay: overlay.getState(),
    });
    expect(withAnchor.annotation?.stages).toHaveLength(1);
    expect(withAnchor.placeholders).toEqual([
      { stage: "primary", member: null, afterRowId: 10, reservedPosition: 3000 },
    ]);
    expect(withAnchor.structureRev).toBe(overlay.getState().structureRev);
  });

  it("does not bump structureRev for a per-stage text revision", () => {
    const overlay = createChatOverlay();
    overlay.applySnapshot(
      fakeSnapshot({
        current_turn: {
          anchor_id: 10,
          slots: [
            { key: "user", candidates: [], index: 0, committed: 10, pending: false },
            {
              key: "main",
              candidates: [{ id: "main:1:11", text: "first" }],
              index: 0,
              committed: 11,
              pending: false,
              position: 3000,
            },
          ],
        },
      }),
    );
    const pages = [page(fakeTurn({ id: 10, position: 1000, role: "user", member: 0 }), fakeTurn({ id: 11, position: 3000 }))];
    const before = buildProjectionInput({ pages, overlay: overlay.getState() });
    const structureRev = overlay.getState().structureRev;
    const textRev = overlay.getState().stageText.revision("main");

    overlay.getState().stageText.set("main", "first and more");

    const after = buildProjectionInput({ pages, overlay: overlay.getState() });
    expect(overlay.getState().structureRev).toBe(structureRev);
    expect(after.structureRev).toBe(before.structureRev);
    expect(after.annotation).toEqual(before.annotation);
    expect(after.annotation?.stages[0].candidates).toEqual(["first"]);
    expect(overlay.getState().stageText.revision("main")).toBe(textRev + 1);
  });
});
