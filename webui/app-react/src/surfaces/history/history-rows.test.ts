// History row builder (ui-remaining-surfaces.md 13 P5.4a row 8). Pure: the
// ordinal is the projection's, the preview is the opener's first line, the tail
// summary reads the stage vocabulary, and the orphan item never becomes a row.

import { describe, expect, it } from "vitest";
import type { ChatTurn } from "../../chat/data/wire";
import { projectStream } from "../../chat/stream/project-stream";
import type { StreamModel, TurnItem } from "../../chat/stream/types";
import { HISTORY_PREVIEW_MAX, historyRows } from "./history-rows";

function row(overrides: Partial<ChatTurn> & { id: number; position: number }): ChatTurn {
  return {
    ts: 1_000,
    role: "assistant",
    member: null,
    text: "",
    compressed: false,
    ...overrides,
  };
}

function opener(id: number, position: number, text: string): ChatTurn {
  return row({
    id,
    position,
    role: "user",
    member: 0,
    text,
    meta: { owner_kind: "user" },
  });
}

function reply(
  id: number,
  position: number,
  slot: string,
  extra: Partial<ChatTurn> = {},
): ChatTurn {
  return row({ id, position, text: "reply", member: 1, meta: { slot }, ...extra });
}

function project(rows: ChatTurn[]): StreamModel {
  return projectStream({
    rows,
    annotation: null,
    anchorId: null,
    placeholders: [],
    structureRev: 0,
  });
}

function turnItems(model: StreamModel): TurnItem[] {
  return model.items.filter((item) => item.kind !== "orphan");
}

describe("historyRows ordinals", () => {
  it("reuses the projection ordinal and drops the leading orphan item", () => {
    const model = project([
      // A tail row before any boundary collapses into the leading orphan item.
      row({ id: 1, position: 10, text: "stray" }),
      opener(2, 20, "hello"),
      reply(3, 30, "main"),
      opener(4, 40, "next"),
    ]);

    const items = turnItems(model);
    expect(items.map((item) => item.ordinal)).toEqual([1, 2]);

    const rows = historyRows(model.items, undefined, new Map());
    expect(rows.map((entry) => entry.openerId)).toEqual([2, 4]);
    expect(rows.map((entry) => entry.ordinal)).toEqual(items.map((item) => item.ordinal));
    // The orphan shifted the first real turn's ordinal; no local re-index.
    expect(rows[0].ordinal).toBe(1);
  });

  it("returns no rows for an empty projection", () => {
    expect(historyRows([], undefined, new Map())).toEqual([]);
  });

  it("returns no rows for an orphan-only projection", () => {
    const model = project([row({ id: 5, position: 10, text: "no opener" })]);
    expect(historyRows(model.items, undefined, new Map())).toEqual([]);
  });
});

describe("historyRows preview", () => {
  it("keeps the first line of the opener text", () => {
    const rows = historyRows(project([opener(2, 20, "First line\nSecond line")]).items, undefined, new Map());
    expect(rows[0].preview).toBe("First line");
  });

  it("caps a long preview with an ellipsis", () => {
    const text = "x".repeat(HISTORY_PREVIEW_MAX + 40);
    const rows = historyRows(project([opener(2, 20, text)]).items, undefined, new Map());
    expect(rows[0].preview).toHaveLength(HISTORY_PREVIEW_MAX + 3);
    expect(rows[0].preview.endsWith("...")).toBe(true);
  });
});

describe("historyRows tail summary", () => {
  it("reads Universe, Party n, and Follow-up from the tail stages", () => {
    const model = project([
      opener(2, 20, "prompt"),
      reply(3, 30, "main"),
      reply(4, 40, "party:1"),
      reply(5, 50, "party:2"),
      reply(6, 60, "universe:1"),
    ]);

    const rows = historyRows(model.items, undefined, new Map());
    expect(rows[0].tail).toEqual({ universe: true, partyCount: 2, followup: true });
  });

  it("leaves Party and Follow-up absent on a plain reply", () => {
    const model = project([opener(2, 20, "prompt"), reply(3, 30, "main")]);
    const rows = historyRows(model.items, undefined, new Map());
    expect(rows[0].tail).toEqual({ universe: true, partyCount: 0, followup: false });
  });
});

describe("historyRows badges", () => {
  const model = project([
    opener(2, 20, "first"),
    reply(3, 30, "main"),
    opener(4, 40, "second"),
    reply(5, 50, "main", {
      meta: {
        slot: "main",
        prompt: { stale: true, total_tokens: 12 },
      },
    }),
    reply(6, 60, "party:1", { meta: { slot: "party:1", prompt: { total_tokens: 8 } } }),
  ]);

  it("marks only the snapshot anchor turn live", () => {
    const rows = historyRows(model.items, 4, new Map());
    expect(rows.map((entry) => entry.live)).toEqual([false, true]);
    expect(historyRows(model.items, undefined, new Map()).some((entry) => entry.live)).toBe(false);
  });

  it("sums tail tokens and reports staleness from any tail row", () => {
    const rows = historyRows(model.items, undefined, new Map());
    expect(rows[0].tokens).toBeUndefined();
    expect(rows[0].stale).toBe(false);
    expect(rows[1].tokens).toBe(20);
    expect(rows[1].stale).toBe(true);
  });

  it("takes the image count from the loaded gallery map", () => {
    const rows = historyRows(model.items, undefined, new Map([[4, 3]]));
    expect(rows.map((entry) => entry.imageCount)).toEqual([0, 3]);
  });

  it("carries the opener id, key, and time", () => {
    const rows = historyRows(model.items, undefined, new Map());
    expect(rows[0].turnKey).toBe("turn:2");
    expect(rows[0].openerId).toBe(2);
    expect(rows[0].ts).toBe(1_000);
  });
});
