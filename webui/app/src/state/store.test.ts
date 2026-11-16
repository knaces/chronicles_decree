import { describe, expect, it } from "vitest";
import { mergeImages, mergeTurns } from "./store";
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
