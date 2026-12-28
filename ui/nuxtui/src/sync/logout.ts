// What logging out has to do besides ending the session: send or keep what the
// person typed, and know when nobody used the app for longer than the profile
// allows. The worker owns the order; windows only record activity.
import type { JsonObject } from '../contracts/common';
import type { Account, UIStateRow } from '../contracts/wire.generated';
import { isPlainJsonObject } from '../shared/json';
import { idleLimitMs } from '../shared/idle';
import { META_ACCOUNT, META_LAST_ACTIVE, db, getMeta } from './db';
import type { OutboxRow } from './outbox';
import { joinDraft } from './outbox';
import { ApiError, requestRoute } from './transport';

/** Work that logging out would lose. */
export interface LogoutLeftovers {
  /** Messages and changes the server did not get. */
  unsent: number;
  /** Chats with typed text that could not be kept on the server. */
  drafts: number;
  /** Documents being turned into lorebook entries. */
  documents: number;
}

/**
 * Drafts wait on the server under a UI id of their own, so no signed-in window
 * takes them for its settings.
 */
const KEPT_DRAFTS = { ui: 'nuxtui-kept', namespace: 'chat', key: 'drafts' } as const;

/** Whether the server never got this row and still could. */
function isUnsent(row: OutboxRow): boolean {
  return row.state !== 'done' && !row.reached && !row.jobId;
}

/** Rows that are still on their way; a failed one waits for the person. */
export async function sendingCount(): Promise<number> {
  return (await db.outbox.toArray()).filter((row) => row.state !== 'failed' && isUnsent(row)).length;
}

export async function leftovers(): Promise<LogoutLeftovers> {
  const [rows, documents] = await Promise.all([db.outbox.toArray(), db.documentRuns.count()]);
  const typed = rows.filter((row) => row.intentKind !== 'uistate-put' && row.intentKind !== 'uistate-patch');
  return { unsent: typed.filter(isUnsent).length, drafts: 0, documents };
}

/** Put the typed text of every chat on the server; returns how many were kept. */
export async function keepDrafts(signal?: AbortSignal): Promise<number> {
  const drafts = (await db.drafts.toArray()).filter((draft) => draft.text.trim() !== '');
  if (drafts.length === 0) return 0;
  const chats: JsonObject = Object.fromEntries(drafts.map((draft) => [draft.chatId, draft.text]));
  await requestRoute<UIStateRow>('uiState.rowPut', {
    params: KEPT_DRAFTS,
    body: { value: { chats }, revision: 0, schema_version: 1, overwrite: true },
    signal,
  });
  return drafts.length;
}

/** Take the kept drafts back; nothing stays on the server. */
export async function forgetKeptDrafts(signal?: AbortSignal): Promise<void> {
  await requestRoute('uiState.rowDelete', { params: KEPT_DRAFTS, body: {}, signal });
}

/** After a sign-in into an empty browser: the drafts go back to their chats. */
export async function restoreKeptDrafts(signal?: AbortSignal): Promise<void> {
  let row: UIStateRow;
  try {
    row = await requestRoute<UIStateRow>('uiState.rowGet', { params: KEPT_DRAFTS, signal });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return;
    throw err;
  }
  const chats = isPlainJsonObject(row.value) && isPlainJsonObject(row.value.chats) ? row.value.chats : {};
  await db.transaction('rw', db.drafts, async () => {
    for (const [chatId, text] of Object.entries(chats)) {
      if (typeof text !== 'string' || text === '') continue;
      const key = `chat:${chatId}`;
      const typed = (await db.drafts.get(key))?.text ?? '';
      await db.drafts.put({ key, chatId, text: joinDraft(typed, text), updatedAt: Date.now() });
    }
  });
  await forgetKeptDrafts(signal);
}

/**
 * How the time limit of the profile stands: `limit` 0 without one, `at` when
 * someone last used a window. A session that already ended still has kept
 * drafts here, so its profile counts too (`META_ACCOUNT`).
 */
export async function idleTime(account?: Account | null): Promise<{ limit: number; at?: number; over: boolean }> {
  const limit = idleLimitMs(account ?? (await getMeta<Account>(META_ACCOUNT)));
  const at = limit > 0 ? await getMeta<number>(META_LAST_ACTIVE) : undefined;
  return { limit, at, over: at !== undefined && Date.now() - at >= limit };
}
