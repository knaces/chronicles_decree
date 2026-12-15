// Media panel grouping (ui-remaining-surfaces.md 13 P5.3b row 3). Pure functions
// only: pages merge before grouping, groups order newest first, the unanchored
// bucket exists, tile order is `(position, id)`, and a variant family is counted
// over the loaded rows.

import { describe, expect, it } from "vitest";
import { flattenImages } from "../../chat/data/paging";
import type { ImagePages } from "../../chat/data/paging";
import type { ChatImage, ImagesWindow } from "../../chat/data/wire";
import { mediaGroups, variantCounts } from "./media-queries";

function image(overrides: Partial<ChatImage> & { id: number; position: number }): ChatImage {
  return {
    url: `/chats/1/images/${overrides.id}`,
    ts: 1,
    member: 0,
    status: "ready",
    origin: "manual",
    created_at: 1_000,
    updated_at: 1_000,
    ...overrides,
  };
}

function page(images: ChatImage[], hasMore: boolean, nextBefore: number): ImagesWindow {
  return { images, has_more: hasMore, next_before: nextBefore };
}

function pages(...windows: ImagesWindow[]): ImagePages {
  return {
    pages: windows,
    pageParams: windows.map((_, index) => (index === 0 ? undefined : windows[index - 1].next_before)),
  };
}

describe("mediaGroups", () => {
  it("merges a turn split across two pages into one group with ascending tiles", () => {
    const data = pages(
      page([image({ id: 5, position: 300, anchor_turn_id: 12 })], true, 250),
      page([image({ id: 2, position: 100, anchor_turn_id: 12 })], false, 0),
    );

    const groups = mediaGroups(flattenImages(data), new Map());

    expect(groups).toHaveLength(1);
    expect(groups[0].turnId).toBe(12);
    expect(groups[0].images.map((row) => row.id)).toEqual([2, 5]);
    expect(groups[0].rank).toBe(300);
  });

  it("orders groups by their max position descending, so the newest turn is first", () => {
    const rows = [
      image({ id: 1, position: 100, anchor_turn_id: 7 }),
      image({ id: 2, position: 200, anchor_turn_id: 7 }),
      image({ id: 3, position: 900, anchor_turn_id: 8 }),
      image({ id: 4, position: 400, anchor_turn_id: 9 }),
    ];

    const groups = mediaGroups(rows, new Map());

    // Turn 7 ranks on its newest member (200), not its oldest.
    expect(groups.map((group) => group.turnId)).toEqual([8, 9, 7]);
  });

  it("puts a row without an anchor in bucket 0", () => {
    const rows = [
      image({ id: 1, position: 500 }),
      image({ id: 2, position: 600, anchor_turn_id: 4 }),
    ];

    const groups = mediaGroups(rows, new Map());

    expect(groups.map((group) => group.turnId)).toEqual([4, 0]);
    expect(groups[1].images.map((row) => row.id)).toEqual([1]);
    expect(groups[1].ordinal).toBeNull();
  });

  it("orders tiles by (position, id) and breaks ties on the id", () => {
    const rows = [
      image({ id: 9, position: 300, anchor_turn_id: 3 }),
      image({ id: 4, position: 300, anchor_turn_id: 3 }),
      image({ id: 6, position: 100, anchor_turn_id: 3 }),
    ];
    const input = [...rows];

    const groups = mediaGroups(rows, new Map());

    expect(groups[0].images.map((row) => row.id)).toEqual([6, 4, 9]);
    // The caller's array is not reordered in place.
    expect(rows).toEqual(input);
  });

  it("attaches the ordinal the caller resolved and null when the turn is unloaded", () => {
    const rows = [
      image({ id: 1, position: 200, anchor_turn_id: 21 }),
      image({ id: 2, position: 100, anchor_turn_id: 22 }),
    ];

    const groups = mediaGroups(rows, new Map([[21, 4]]));

    const byTurn = new Map(groups.map((group) => [group.turnId, group.ordinal]));
    expect(byTurn.get(21)).toBe(4);
    expect(byTurn.get(22)).toBeNull();
  });
});

describe("variantCounts", () => {
  it("counts each variant family over the loaded rows", () => {
    const rows = [
      image({ id: 7, position: 100 }),
      image({ id: 8, position: 200, variant_of: 7 }),
      image({ id: 9, position: 300, variant_of: 7 }),
      image({ id: 10, position: 400 }),
    ];

    const counts = variantCounts(rows);

    expect(counts.get(7)).toBe(3);
    expect(counts.get(8)).toBe(3);
    expect(counts.get(9)).toBe(3);
    expect(counts.get(10)).toBe(1);
  });

  it("cannot see an unloaded sibling: a lone variant row counts one", () => {
    const rows = [image({ id: 8, position: 200, variant_of: 7 })];

    expect(variantCounts(rows).get(8)).toBe(1);
  });
});
