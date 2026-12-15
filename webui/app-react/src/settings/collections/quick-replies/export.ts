// Quick-reply export (ui-collections-guided.md 6.3, 7.3). There is no server
// export route: the client serializes the persisted objects it already holds as
// one JSON array. Export is a command on persisted data, so the surface offers it
// only while the draft is clean (C-11).

import type { QuickReply } from "../../../api/entities";

/** The downloaded file name; one file per export, never per row. */
export const QUICK_REPLY_EXPORT_FILE = "quick-replies.json";

/** The persisted objects as one pretty JSON array; no draft fields are added. */
export function quickReplyExportJson(rows: readonly QuickReply[]): string {
  return JSON.stringify(rows, null, 2);
}

/** Hands one text file to the browser; the anchor is never left in the DOM. */
export function downloadTextFile(filename: string, text: string, type = "application/json"): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** One export command: the whole collection as JSON, named once. */
export function exportQuickReplies(rows: readonly QuickReply[]): void {
  downloadTextFile(QUICK_REPLY_EXPORT_FILE, quickReplyExportJson(rows));
}
