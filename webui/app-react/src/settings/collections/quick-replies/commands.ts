// Quick-reply channels and commands (ui-collections-guided.md 5.2, 6.3, 7.2,
// 8.1). One entity channel per name behind `PUT /quickreplies/{name}`, plus the
// create channel behind the pinned New row, and the commands the list and the
// row kebab run (delete, duplicate, reorder, bulk delete, token adoption).
//
// The writer checks the loaded list before the upsert: a name that vanished is a
// hard error, never a silent recreation (plan 6.1). A create collision is also
// checked client-side because the route is an upsert, so the UI can never claim
// a new item when the server would update an old one.

import type { QuickReply } from "../../../api/entities";
import {
  deleteQuickReply,
  listQuickReplies,
  putQuickReply,
  reorderQuickReplies,
} from "../../../api/entities";
import { BULK_CAP, runBulk } from "../../../collections/bulk";
import type { BulkProgress, BulkResult } from "../../../collections/bulk";
import { createChannel, entityChannel, tokenOf } from "../../../collections/channels";
import { parseSelectionKey, selectionKey } from "../../../collections/selection";
import type { CollectionSelection } from "../../../collections/selection";
import type { DraftChannel } from "../../../editor/draft-controller";
import { getChannelState, opaqueToken, setChannelState } from "../../../editor/draft-store";
import {
  EMPTY_QUICK_REPLY,
  QUICK_REPLY_KIND,
  QUICK_REPLY_NEW_ID,
  normalizeShortcut,
  toQuickReplyDraft,
  toQuickReplyRow,
  validateQuickReplyDraft,
} from "./rows";
import type { QuickReplyDraft, QuickReplyRow } from "./rows";

/** `qr:<name>`; the name is identity and never renamed (X-8). */
export function quickReplySelection(name: string): string {
  return selectionKey(QUICK_REPLY_KIND, name);
}

/** The selected name, `"new"` for the create row, or null for no selection. */
export function quickReplyNameOf(selection: CollectionSelection): string | null {
  if (selection === null) return null;
  const parsed = parseSelectionKey(selection);
  return parsed !== null && parsed.kind === QUICK_REPLY_KIND ? parsed.id : null;
}

/** True only while the create row is selected. */
export function isQuickReplyNew(selection: CollectionSelection): boolean {
  return quickReplyNameOf(selection) === QUICK_REPLY_NEW_ID;
}

/** The one channel id per selection: `${surfaceId}#qr:<name>`. */
export function quickReplyChannelId(surfaceId: string, name: string): string {
  return `${surfaceId}#${quickReplySelection(name)}`;
}

/** `GET /quickreplies`; the list pane's only read. */
export function loadQuickReplyRows(): Promise<QuickReply[]> {
  return listQuickReplies();
}

/** The live row, or a thrown hard error when the identity is gone. */
async function requireRow(name: string): Promise<QuickReply> {
  const rows = await listQuickReplies();
  const row = rows.find((candidate) => candidate.name === name);
  if (!row) throw new Error(`The quick reply "${name}" no longer exists.`);
  return row;
}

/** One name-keyed merge write: text, shortcut, category, never the name. */
async function writeRow(
  next: QuickReplyDraft,
  token: string,
): Promise<{ value: QuickReplyDraft; token: string }> {
  // Upsert route: refuse to resurrect a name that is gone from the list.
  await requireRow(next.name);
  const echo = await putQuickReply(
    next.name,
    {
      text: next.text,
      shortcut: normalizeShortcut(next.shortcut),
      category: next.category.trim(),
    },
    token,
  );
  return { value: toQuickReplyDraft(toQuickReplyRow(echo)), token: tokenOf(echo) };
}

/** One create: the route is an upsert, so an existing name is a hard error. */
async function createRow(next: QuickReplyDraft): Promise<{ value: QuickReplyDraft; token: string }> {
  const name = next.name.trim();
  const rows = await listQuickReplies();
  if (rows.some((row) => row.name === name)) {
    throw new Error(`A quick reply named "${name}" already exists.`);
  }
  const echo = await putQuickReply(
    name,
    {
      text: next.text,
      shortcut: normalizeShortcut(next.shortcut),
      category: next.category.trim(),
    },
    "",
  );
  return { value: toQuickReplyDraft(toQuickReplyRow(echo)), token: tokenOf(echo) };
}

/** The channels of one selection: one entity, one create form, or none. */
export function quickReplyChannels(
  surfaceId: string,
  selection: CollectionSelection,
): DraftChannel<unknown>[] {
  const name = quickReplyNameOf(selection);
  if (name === null) return [];
  if (name === QUICK_REPLY_NEW_ID) {
    return [
      createChannel<QuickReplyDraft>({
        id: quickReplyChannelId(surfaceId, QUICK_REPLY_NEW_ID),
        empty: EMPTY_QUICK_REPLY,
        write: createRow,
        validate: (next) => validateQuickReplyDraft(next, true),
      }),
    ];
  }
  return [
    entityChannel<QuickReplyDraft>({
      id: quickReplyChannelId(surfaceId, name),
      async load() {
        const row = await requireRow(name);
        return { value: toQuickReplyDraft(toQuickReplyRow(row)), token: tokenOf(row) };
      },
      write: writeRow,
      validate: (next) => validateQuickReplyDraft(next, false),
    }),
  ];
}

/**
 * Plan 7.1 token adoption: a command that wrote the open row hands its reloaded
 * token to the open channel, so the next Save is conditional on fresh data and
 * cannot 409 against the command's own write. Values and baseline do not move.
 */
export function adoptQuickReplyToken(
  surfaceId: string,
  channelId: string,
  reply: QuickReply,
): void {
  const state = getChannelState(surfaceId, channelId);
  if (!state) return;
  setChannelState(surfaceId, channelId, { ...state, token: opaqueToken(tokenOf(reply)) });
}

function isGone(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

/** One delete where a 404 is success: the row is already gone (C-09). */
export async function deleteQuickReplyEntity(name: string): Promise<void> {
  try {
    await deleteQuickReply(name);
  } catch (error) {
    if (!isGone(error)) throw error;
  }
}

/** The rename primitive: the first free `COPY` name under the same source. */
export function duplicateQuickReplyName(
  existing: readonly string[],
  source: string,
): string {
  const stem = `${source.trim() === "" ? "quick reply" : source.trim()} COPY`;
  if (!existing.includes(stem)) return stem;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${stem} ${index}`;
    if (!existing.includes(candidate)) return candidate;
  }
  throw new Error("Could not find a free copy name.");
}

/**
 * One copy: a new name, the same text and category, and no shortcut, because a
 * shortcut is unique and a copied one would always collide.
 */
export async function duplicateQuickReply(
  source: QuickReplyRow,
  existing: readonly string[],
): Promise<QuickReply> {
  const name = duplicateQuickReplyName(existing, source.name);
  return putQuickReply(
    name,
    { text: source.text, category: source.category },
    "",
  );
}

/** The optimistic order the UI shows before the reorder response lands. */
export function optimisticReorder(
  rows: readonly QuickReplyRow[],
  names: readonly string[],
): QuickReplyRow[] {
  return names
    .map((name, position) => {
      const row = rows.find((candidate) => candidate.name === name);
      return row === undefined ? undefined : { ...row, position };
    })
    .filter((row): row is QuickReplyRow => row !== undefined);
}

/** `POST /quickreplies/reorder` with the full ordered name array. */
export function reorderQuickReplyRows(names: readonly string[]): Promise<QuickReply[]> {
  return reorderQuickReplies(names);
}

/** One bulk outcome in the list's terms: the failures keep their selection. */
export interface QuickReplyBulkOutcome {
  ok: number;
  total: number;
  failed: string[];
  cancelled: boolean;
  capped: boolean;
}

/** Serial deletes, cap 100; a 404 counts as success (plan 8.1). */
export async function deleteQuickRepliesBulk(
  names: readonly string[],
  onProgress?: (progress: BulkProgress) => void,
): Promise<QuickReplyBulkOutcome> {
  if (names.length > BULK_CAP) {
    return { ok: 0, total: names.length, failed: [], cancelled: false, capped: true };
  }
  const options = onProgress === undefined ? {} : { onProgress };
  const result: BulkResult = await runBulk(names, (name) => deleteQuickReply(name), options);
  return {
    ok: result.ok.length,
    total: names.length,
    failed: result.failed.map((failure) => failure.key),
    cancelled: result.cancelled,
    capped: false,
  };
}

/** The plan's partial-failure copy, listing at most three failed names. */
export function quickReplyBulkCopy(outcome: QuickReplyBulkOutcome): string {
  if (outcome.capped) return `Select at most ${BULK_CAP} quick replies.`;
  if (outcome.failed.length === 0) {
    return `Deleted ${outcome.ok} of ${outcome.total} quick replies.`;
  }
  const shown = outcome.failed.slice(0, 3).map((name) => `"${name}"`).join(", ");
  const extra = outcome.failed.length > 3 ? ` (+${outcome.failed.length - 3})` : "";
  return `Deleted ${outcome.ok} of ${outcome.total} quick replies. Could not delete: ${shown}${extra}. Retry failed.`;
}
