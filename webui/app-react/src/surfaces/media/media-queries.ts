// Media panel data (ui-remaining-surfaces.md 13 P5.3b row 3, D-A/D-B). One
// infinite images query (`useChatImagePages`) behind the same `chatKeys.images`
// key P3A's inline block reads: the panel never opens a second gallery cache.
//
// Grouping is pure and lives here, not in a component: pages arrive newest page
// first while each page is ascending by `(position, id)`, and a turn's images can
// straddle two pages, so the caller merges (`flattenImages`) and this module
// groups by `anchor_turn_id` (an unanchored row falls into bucket 0). Groups
// order by their **max** `position` descending, matching the page direction, so
// "Load older" appends at the bottom and the newest turn stays on top.
//
// The ordinal attached to a group is the caller's `turnOrdinals` answer (one
// ordinal rule, `chat/stream/project-stream.ts`); a group whose turn is not in
// the loaded turn pages carries `null` and the body labels it "Earlier turn".

import { useMemo } from "react";
import { flattenImages } from "../../chat/data/paging";
import { useChatImagePages } from "../../chat/data/use-chat-queries";
import type { ImagePages } from "../../chat/data/paging";
import type { ChatImage } from "../../chat/data/wire";

/** One turn's tiles, newest turn first when the group list is rendered. */
export interface MediaGroup {
  /** `anchor_turn_id`, or 0 for a row with none (the unanchored bucket). */
  turnId: number;
  /** `TurnItem.ordinal` of the opener, or null when the turn is not loaded. */
  ordinal: number | null;
  /** Tiles ordered `(position, id)` ascending. */
  images: ChatImage[];
  /** The group's largest `position`; the ordering key. */
  rank: number;
}

/** The gallery query plus its flattened rows; `images` is the loaded gallery. */
export function useMediaGallery(chatId: number): {
  query: ReturnType<typeof useChatImagePages>;
  images: ChatImage[];
} {
  const query = useChatImagePages(chatId);
  const data: ImagePages | undefined = query.data;
  const images = useMemo(() => flattenImages(data), [data]);
  return { query, images };
}

/**
 * One group per `anchor_turn_id`, tiles ascending by `(position, id)` inside a
 * group, groups descending by their max `position`. A tie breaks on the turn id
 * so the order is total; the unanchored bucket keeps its position rank.
 */
export function mediaGroups(
  images: readonly ChatImage[],
  ordinals: ReadonlyMap<number, number>,
): MediaGroup[] {
  const byTurn = new Map<number, ChatImage[]>();
  for (const image of images) {
    const turnId = image.anchor_turn_id ?? 0;
    const bucket = byTurn.get(turnId);
    if (bucket) bucket.push(image);
    else byTurn.set(turnId, [image]);
  }

  const groups: MediaGroup[] = [];
  for (const [turnId, rows] of byTurn) {
    rows.sort((left, right) => left.position - right.position || left.id - right.id);
    const rank = rows.reduce((max, row) => (row.position > max ? row.position : max), -Infinity);
    groups.push({ turnId, ordinal: ordinals.get(turnId) ?? null, images: rows, rank });
  }
  groups.sort((left, right) => right.rank - left.rank || right.turnId - left.turnId);
  return groups;
}

/**
 * Image id -> size of its variant family (`variant_of ?? id`) over the loaded
 * rows. A family is counted once per row, so a badge reads ">1" exactly when a
 * sibling of that row is loaded; an unloaded sibling cannot be predicted (the
 * endpoint has no per-family count).
 */
export function variantCounts(images: readonly ChatImage[]): Map<number, number> {
  const families = new Map<number, number>();
  for (const image of images) {
    const family = image.variant_of ?? image.id;
    families.set(family, (families.get(family) ?? 0) + 1);
  }
  const counts = new Map<number, number>();
  for (const image of images) {
    counts.set(image.id, families.get(image.variant_of ?? image.id) ?? 1);
  }
  return counts;
}
