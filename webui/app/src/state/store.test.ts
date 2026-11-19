import { describe, expect, it } from "vitest";
import { mergeImages, mergeTurns, store, swipeOriginalsForGroup } from "./store";
import type { ChatTurn, ImageView } from "../api/types";

function turn(id: number, position: number): ChatTurn {
  return {
    id,
    ts: 0,
    role: "user",
    member: 0,
    text: `turn ${id}`,
    position,
    compressed: false,
  };
}

function image(id: number, position: number): ImageView {
  return {
    id,
    url: "",
    ts: 0,
    position,
    member: 0,
    status: "ready",
    origin: "manual",
    created_at: 0,
    updated_at: 0,
  };
}

describe("pull-window merge", () => {
  it("merges older turns by id without duplicates", () => {
    const merged = mergeTurns([turn(3, 3000), turn(4, 4000)], [turn(1, 1000), turn(2, 2000), turn(3, 3000)]);
    expect(merged.map((t) => t.id)).toEqual([1, 2, 3, 4]);
  });

  it("merges older images by id in display order", () => {
    const merged = mergeImages([image(3, 3000)], [image(1, 1000), image(2, 2000), image(3, 3000)]);
    expect(merged.map((i) => i.id)).toEqual([1, 2, 3]);
  });
});

describe("optimistic user post", () => {
  it("appends a local user turn after the current tail", () => {
    store.turns = [turn(1, 1000)];
    store.addOptimisticTurn("  hello  ");
    expect(store.turns).toHaveLength(2);
    const added = store.turns[1];
    expect(added.role).toBe("user");
    expect(added.text).toBe("hello");
    expect(added.position).toBe(2000);
    expect(added.id).toBeLessThan(0);
    store.turns = [];
  });

  it("ignores blank prompts", () => {
    store.turns = [];
    store.addOptimisticTurn("   ");
    expect(store.turns).toHaveLength(0);
  });
});

describe("swipe originals", () => {
  it("selects the committed turns of one group", () => {
    const first = { ...turn(1, 1000), meta: { group_id: "g1" } };
    const second = { ...turn(2, 2000), meta: { group_id: "g1" } };
    const other = { ...turn(3, 3000), meta: { group_id: "g2" } };
    expect(swipeOriginalsForGroup([first, second, other], "g1")).toEqual([first, second]);
    expect(swipeOriginalsForGroup([first, second, other], "missing", other)).toEqual([other]);
    expect(swipeOriginalsForGroup([], "", first)).toEqual([first]);
  });

  it("captures, prunes and clears", () => {
    store.swipeOriginals = {};
    store.captureSwipeOriginal("g1", [turn(1, 1000)]);
    store.captureSwipeOriginal("g2", [turn(2, 2000)]);
    expect(Object.keys(store.swipeOriginals).sort()).toEqual(["g1", "g2"]);
    store.pruneSwipeOriginals(new Set(["g2"]));
    expect(Object.keys(store.swipeOriginals)).toEqual(["g2"]);
    store.clearSwipeOriginals();
    expect(store.swipeOriginals).toEqual({});
  });
});

describe("party job attribution", () => {
  it("ignores the user row and keeps NPC jobs", () => {
    store.resetPartyJobs();
    store.setPartyJob({ member: 0, name: "You", state: "generating", text: "grouped" });
    expect(store.partyJobs[0]).toBeUndefined();
    expect(store.partyOrder).toEqual([]);
    store.setPartyJob({ member: 2, name: "Mira", state: "generating", text: "hi" });
    expect(store.partyJobs[2].name).toBe("Mira");
    expect(store.partyOrder).toEqual([2]);
    store.resetPartyJobs();
  });
});
