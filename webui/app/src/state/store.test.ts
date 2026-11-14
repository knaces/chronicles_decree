// Durable swipe resync: the server returns a list and the store indexes it
// per member, always keeping a member-0 slot for the main reply.
import { describe, expect, it } from "vitest";
import { swipesToMap } from "./store";

describe("swipesToMap", () => {
  it("indexes member states by id", () => {
    const map = swipesToMap([
      { variants: ["a"], index: 0, total: 1, dirty: false, member: 3 },
      { variants: ["b", "c"], index: 1, total: 2, dirty: true, member: 0 },
    ]);
    expect(map[0].variants).toEqual(["b", "c"]);
    expect(map[0].index).toBe(1);
    expect(map[3].variants).toEqual(["a"]);
  });

  it("provides an empty member-0 slot when absent", () => {
    const map = swipesToMap([]);
    expect(map[0]).toMatchObject({ variants: [], total: 0, dirty: false, member: 0 });
  });
});
