import { describe, expect, it } from "vitest";
import { buildRows, imageGroups, rowKey, tailTurns } from "./chat-history-rows";
import type { ChatTurn, ImageView } from "../../api/types";

const idle = { hasDrafts: false, streaming: false, partyBusy: false };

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
  it("reserves the newest assistant group for the tail", () => {
    const turns = [
      turn({ id: 1, position: 1000, meta: { group_id: "g1" } as never }),
      turn({ id: 2, position: 2000, meta: { group_id: "g2" } as never }),
      turn({ id: 3, position: 3000, meta: { group_id: "g2" } as never }),
    ];
    expect(tailTurns(turns, idle).map((t) => t.id)).toEqual([2, 3]);
    expect(tailTurns(turns, { ...idle, hasDrafts: true })).toEqual([]);
  });

  it("keeps a trailing prompt as the tail only while idle", () => {
    const turns = [turn({ id: 1, role: "user", position: 1000 })];
    expect(tailTurns(turns, idle).map((t) => t.id)).toEqual([1]);
    expect(tailTurns(turns, { ...idle, streaming: true })).toEqual([]);
  });

  it("interleaves history turns and image groups by position", () => {
    const turns = [
      turn({ id: 1, position: 1000, meta: { group_id: "g1" } as never }),
      turn({ id: 2, position: 2000, meta: { group_id: "g2" } as never }),
    ];
    const rows = buildRows({
      turns,
      images: [image({ id: 5, position: 1500, anchor_turn_id: 1 })],
      variantPick: {},
      ...idle,
    });
    expect(rows.map((row) => row.kind)).toEqual(["turn", "image", "tail"]);
  });

  it("renders images anchored to the tail inside the tail row", () => {
    const turns = [turn({ id: 1, position: 1000, meta: { group_id: "g1" } as never })];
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
