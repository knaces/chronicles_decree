import { describe, expect, it } from "vitest";
import { buildRows, imageGroups, rowKey, tailTurns } from "./chat-history-rows";
import type { ChatTurn, ImageView } from "../../api/types";

const idle = { streaming: false, partyBusy: false };

function turn(patch: Partial<ChatTurn>): ChatTurn {
  return { id: 1, role: "assistant", text: "t", position: 1000, ...patch } as ChatTurn;
}

function image(patch: Partial<ImageView>): ImageView {
  return {
    id: 1,
    url: "/img/1",
    ts: 1,
    position: 1000,
    member: 0,
    status: "ready",
    origin: "auto",
    created_at: 1,
    updated_at: 1,
    ...patch,
  } as ImageView;
}

describe("chat history row builders", () => {
  it("reserves the newest assistant turn for the tail", () => {
    const turns = [
      turn({ id: 1, position: 1000 }),
      turn({ id: 2, position: 2000 }),
      turn({ id: 3, position: 3000 }),
    ];
    expect(tailTurns(turns, idle).map((t) => t.id)).toEqual([3]);
  });

  it("keeps a trailing prompt as the tail only while idle", () => {
    const turns = [turn({ id: 1, role: "user", position: 1000 })];
    expect(tailTurns(turns, idle).map((t) => t.id)).toEqual([1]);
    expect(tailTurns(turns, { ...idle, streaming: true })).toEqual([]);
  });

  it("interleaves history turns and image groups by position", () => {
    const turns = [
      turn({ id: 1, position: 1000 }),
      turn({ id: 2, position: 2000 }),
    ];
    const rows = buildRows({
      turns,
      images: [image({ id: 5, position: 1500, anchor_turn_id: 1 })],
      variantPick: {},
      ...idle,
    });
    expect(rows.map((row) => row.kind)).toEqual(["turn", "image", "tail"]);
  });

  it("suppresses the reserved tail while the sync panel owns the frontier", () => {
    const turns = [
      turn({ id: 1, position: 1000 }),
      turn({ id: 2, position: 2000 }),
    ];
    const rows = buildRows({
      turns,
      images: [],
      variantPick: {},
      ...idle,
      suppressTail: true,
    });
    expect(rows.map((row) => row.kind)).toEqual(["turn", "turn"]);
  });

  it("renders images anchored to the tail inside the tail row", () => {
    const turns = [turn({ id: 1, position: 1000 })];
    const rows = buildRows({
      turns,
      images: [image({ id: 5, position: 1500, anchor_turn_id: 1 })],
      variantPick: {},
      ...idle,
    });
    expect(rows.map((row) => row.kind)).toEqual(["tail"]);
  });

  it("picks the newest ready variant by default", () => {
    const groups = imageGroups(
      [
        image({ id: 2, variant_of: 2, status: "error", position: 1000 }),
        image({ id: 3, variant_of: 2, status: "ready", position: 1000 }),
      ],
      new Set([1]),
      0,
      {},
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].variants[groups[0].index].id).toBe(3);
    expect(rowKey({ kind: "image", group: groups[0] })).toBe("i:2");
  });
});
