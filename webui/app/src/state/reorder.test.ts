import { describe, expect, it } from "vitest";
import { canMove, moveItem } from "./reorder";

describe("reorder", () => {
  it("moves an item by delta without mutating the input", () => {
    const list = ["a", "b", "c"];
    expect(moveItem(list, 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveItem(list, 2, -1)).toEqual(["a", "c", "b"]);
    expect(list).toEqual(["a", "b", "c"]);
  });

  it("keeps the order at the edges", () => {
    const list = ["a", "b"];
    expect(canMove(0, 2, -1)).toBe(false);
    expect(canMove(1, 2, 1)).toBe(false);
    expect(moveItem(list, 0, -1)).toEqual(list);
    expect(moveItem(list, 1, 1)).toEqual(list);
  });
});
