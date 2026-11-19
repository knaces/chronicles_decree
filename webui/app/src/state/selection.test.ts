import { afterEach, describe, expect, it } from "vitest";
import type { ChatTurn } from "../api/types";
import {
  beginSelection,
  cancelSelection,
  selectFrom,
  selectedCount,
  selectedTurnIds,
  selectionState,
  subscribeSelection,
} from "./selection";

function turn(id: number, position: number, group = ""): ChatTurn {
  return {
    id,
    ts: 0,
    role: "assistant",
    member: null,
    text: `turn ${id}`,
    compressed: false,
    position,
    meta: group ? { group_id: group } : {},
  };
}

function userTurn(id: number, position: number): ChatTurn {
  return {
    id,
    ts: 0,
    role: "user",
    member: 0,
    text: `turn ${id}`,
    compressed: false,
    position,
  };
}

const turns = [turn(1, 1000), turn(2, 2000), turn(3, 3000, "g2"), turn(4, 3001, "g2")];

const story = [
  userTurn(1, 1000),
  turn(2, 2000, "g1"),
  turn(3, 2001, "g1"),
  userTurn(4, 3000),
  turn(5, 4000, "g2"),
];

afterEach(() => cancelSelection());

describe("post selection", () => {
  it("selects a post through the newest reply", () => {
    beginSelection();
    selectFrom(2);
    expect(selectionState()).toEqual({ active: true, fromTurnId: 2 });
    expect([...selectedTurnIds(turns)].sort()).toEqual([2, 3, 4]);
    expect(selectedCount(turns, 0)).toBe(3);
  });

  it("includes open draft groups in the count", () => {
    selectFrom(3);
    expect(selectedCount(turns, 2)).toBe(4);
    expect(selectedTurnIds(turns).size).toBe(2);
  });

  it("selects only the newest group for the tail anchor", () => {
    selectFrom(0);
    expect([...selectedTurnIds(turns)].sort()).toEqual([3, 4]);
  });

  it("selects from the clicked post without pulling in the prompt above it", () => {
    selectFrom(5);
    expect([...selectedTurnIds(story)].sort()).toEqual([5]);
    selectFrom(2);
    expect([...selectedTurnIds(story)].sort()).toEqual([2, 3, 4, 5]);
    selectFrom(3);
    expect([...selectedTurnIds(story)].sort()).toEqual([3, 4, 5]);
  });

  it("counts nothing before an anchor is picked", () => {
    beginSelection();
    expect(selectedCount(turns, 2)).toBe(0);
    expect(selectedTurnIds(turns).size).toBe(0);
  });

  it("notifies subscribers on begin, change, and cancel", () => {
    const seen: boolean[] = [];
    const off = subscribeSelection((state) => seen.push(state.active));
    beginSelection();
    selectFrom(1);
    cancelSelection();
    off();
    cancelSelection();
    expect(seen).toEqual([false, true, true, false]);
  });
});
