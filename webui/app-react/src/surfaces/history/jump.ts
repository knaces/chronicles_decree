// Search hit -> turn resolution (ui-remaining-surfaces.md 13 P5.4a row 12,
// D-4a-3). A hit names the *matched row*, never the turn opener, and the stream
// pager only resolves boundary openers, so the mapping happens here before any
// jump: a user hit is its own boundary, any other hit resolves to the nearest
// boundary at or before its display position among the loaded pages.
//
// Pure resolution + the one jump call. The browser pages the turn query when a
// hit has no loaded owner; this module never fetches, scrolls, or navigates.

import type { ChatTurn, SearchHit } from "../../chat/data/wire";
import { isBoundaryRow } from "../../chat/data/paging";
import { openTurn } from "../intents";

/**
 * The opener id a hit resolves to among `rows`, or null when the owning turn's
 * boundary is not loaded. `at or before` (not strictly before) so a greeting hit,
 * which is itself a boundary, resolves to its own row; no assistant row is a
 * boundary, so its resolution is unchanged.
 */
export function resolveHitTurnKey(
  rows: readonly ChatTurn[],
  hit: SearchHit,
): number | null {
  if (hit.role === "user") {
    return Number.isSafeInteger(hit.turn_id) && hit.turn_id > 0 ? hit.turn_id : null;
  }
  let best: ChatTurn | null = null;
  for (const row of rows) {
    if (row.position > hit.position) continue;
    if (!isBoundaryRow(row)) continue;
    if (
      best === null ||
      row.position > best.position ||
      (row.position === best.position && row.id > best.id)
    ) {
      best = row;
    }
  }
  return best === null ? null : best.id;
}

/**
 * "Open turn": the master writes the one-shot jump target, a popout publishes
 * `APP_INTENT` (`surfaces/intents.ts` `openTurn`). Never a direct scroll, never a
 * route push.
 */
export function jumpToTurn(chatId: number, openerId: number): void {
  openTurn(chatId, openerId);
}
