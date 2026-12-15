// History index rows (ui-remaining-surfaces.md 13 P5.4a row 8, 9.6). Pure: the
// browser hands it the sealed projection's items, the sync snapshot's anchor, and
// the loaded image counts; it derives every display field and reads nothing.
//
// The ordinal is the projection's own (`TurnItem.ordinal`): the orphan item opens
// no turn and is dropped from the rows, but its slot already shifted every later
// ordinal, so no local re-index happens here (one ordinal rule, R-18).
//
// The tail summary reads the stage vocabulary the stream uses (`main` ->
// primary = "Universe", `party:<n>` -> "Party n", `universe:<n>` -> followup =
// "Follow-up"; `chat/stream/message-card.tsx` labels the same three stages).

import type { ChatTurn, TurnItem } from "../../chat/stream/types";

/** Longest opener preview kept; the row never grows with the stored text. */
export const HISTORY_PREVIEW_MAX = 160;

/** One index row: a boundary opener plus its turn's summary. */
export interface HistoryRow {
  /** `turn:<openerId>`, the stream's own turn key. */
  turnKey: string;
  openerId: number;
  ordinal: number;
  /** First line of the opener text, capped. */
  preview: string;
  /** Presence/size of each tail stage, the 9.6 "tail summary". */
  tail: { universe: boolean; partyCount: number; followup: boolean };
  /** The sync snapshot's current turn (`current_turn.anchor_id`). */
  live: boolean;
  /** Any tail row carries `meta.prompt.stale`. */
  stale: boolean;
  /** Sum of the tail rows' `meta.prompt.total_tokens`; absent at zero. */
  tokens?: number;
  /** Loaded images anchored to this turn; zero removes the badge. */
  imageCount: number;
  /** Opener `ts` (seconds), the row's time. */
  ts: number;
}

/** `meta.prompt.total_tokens` of one row; absent or non-positive counts as zero. */
function totalTokens(row: ChatTurn): number {
  const total = row.meta?.prompt?.total_tokens;
  return typeof total === "number" && Number.isFinite(total) && total > 0 ? total : 0;
}

function firstLine(text: string): string {
  // `String.prototype.split` on "\n" leaves a trailing "\r" on CRLF rows; `trim`
  // removes it. Only the first line is a preview, so the rest is never copied.
  const line = (text.split("\n", 1)[0] ?? "").trim();
  if (line.length <= HISTORY_PREVIEW_MAX) return line;
  return `${line.slice(0, HISTORY_PREVIEW_MAX).trimEnd()}...`;
}

/**
 * Sealed projection items -> index rows, in projection order (never re-sorted).
 * `liveAnchorId` is the snapshot's `current_turn.anchor_id`; a missing or zero
 * anchor marks no row live. `imageCounts` is opener id -> loaded image count.
 */
export function historyRows(
  items: readonly TurnItem[],
  liveAnchorId: number | undefined,
  imageCounts: ReadonlyMap<number, number>,
): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const item of items) {
    if (item.kind === "orphan" || item.opener === null) continue;
    const opener = item.opener;
    let universe = false;
    let partyCount = 0;
    let followup = false;
    let stale = false;
    let tokens = 0;
    for (const tail of item.tail) {
      if (tail.stage === "primary") universe = true;
      else if (tail.stage === "party") partyCount += 1;
      else followup = true;
      if (tail.row.meta?.prompt?.stale === true) stale = true;
      tokens += totalTokens(tail.row);
    }
    rows.push({
      turnKey: item.key,
      openerId: opener.id,
      ordinal: item.ordinal,
      preview: firstLine(opener.text),
      tail: { universe, partyCount, followup },
      live: liveAnchorId !== undefined && opener.id === liveAnchorId,
      stale,
      tokens: tokens > 0 ? tokens : undefined,
      imageCount: imageCounts.get(opener.id) ?? 0,
      ts: opener.ts,
    });
  }
  return rows;
}
