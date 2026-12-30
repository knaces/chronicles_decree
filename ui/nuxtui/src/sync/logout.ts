// What logging out has to do besides ending the session: send or keep what the
// person typed, and know when nobody used the app for longer than the profile
// allows. The worker owns the order; windows only record activity.
import type { JsonObject } from '../contracts/common';
import type { Account, UIStateReadResponse, UIStateRow } from '../contracts/wire.generated';
import { randomToken } from '../shared/ids';
import { isPlainJsonObject } from '../shared/json';
import { idleLimitMs } from '../shared/idle';
import { UI_ID } from '../shared/ui-id';
import { META_ACCOUNT, META_BROWSER_ID, META_KEPT_DRAFTS_DUE, META_LAST_ACTIVE, db, eachOtherDatabase, getMeta, setMeta } from './db';
import type { DraftDoc } from './db';
import type { OutboxRow } from './outbox';
import { joinDraft } from './outbox';
import { requestRoute } from './transport';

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
 * takes them for its settings. Each browser has a row of its own, so a log out
 * on another device cannot replace it, and gets back only what was typed in it.
 */
const KEPT_DRAFTS = { ui: `${UI_ID}-kept`, namespace: 'chat' } as const;

/** A browser that nobody signed in to for as long as a sign-in lasts has no use for its drafts. */
const KEPT_DRAFTS_MS = 30 * 24 * 60 * 60_000;

async function keptDraftsRow(): Promise<{ ui: string; namespace: string; key: string }> {
  let id = await getMeta<string>(META_BROWSER_ID);
  if (!id) await setMeta(META_BROWSER_ID, (id = randomToken()));
  return { ...KEPT_DRAFTS, key: id };
}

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
  const left = { unsent: typed.filter(isUnsent).length, drafts: 0, documents };
  // Only the other interface itself could send or keep its own.
  await eachOtherDatabase(async (other) => {
    const read = async <T>(table: string): Promise<T[]> =>
      other.tables.some(({ name }) => name === table) ? other.table<T>(table).toArray() : [];
    const intent = ({ intentKind }: OutboxRow): boolean => !String(intentKind).startsWith('uistate-');
    left.unsent += (await read<OutboxRow>('outbox')).filter((row) => intent(row) && isUnsent(row)).length;
    left.drafts += (await read<DraftDoc>('drafts')).filter(({ text }) => String(text ?? '').trim() !== '').length;
    left.documents += (await read('documentRuns')).length;
  });
  return left;
}

/** Empty what other interfaces kept in this browser; each keeps its name for its drafts on the server. */
export async function clearOtherDatabases(): Promise<void> {
  await eachOtherDatabase(async (other) => {
    for (const table of other.tables) {
      if (table.name === 'meta') await table.where(':id').notEqual(META_BROWSER_ID).delete();
      else await table.clear();
    }
  });
}

/** Put the typed text of every chat on the server; returns how many were kept. */
export async function keepDrafts(signal?: AbortSignal): Promise<number> {
  // Not read since the last log out: they would be replaced below.
  if (await getMeta<boolean>(META_KEPT_DRAFTS_DUE)) await restoreKeptDrafts(signal);
  const drafts = (await db.drafts.toArray()).filter((draft) => draft.text.trim() !== '');
  if (drafts.length === 0) return 0;
  const chats: JsonObject = Object.fromEntries(drafts.map((draft) => [draft.chatId, draft.text]));
  await requestRoute<UIStateRow>('uiState.rowPut', {
    params: await keptDraftsRow(),
    body: { value: { chats }, revision: 0, schema_version: 1, overwrite: true },
    signal,
  });
  return drafts.length;
}

/** Take this browser's kept drafts back; nothing of them stays on the server. */
export async function forgetKeptDrafts(signal?: AbortSignal): Promise<void> {
  await requestRoute('uiState.rowDelete', { params: await keptDraftsRow(), body: {}, signal });
}

/** After a sign-in into an empty browser: the drafts go back to their chats. */
export async function restoreKeptDrafts(signal?: AbortSignal): Promise<void> {
  const { key: own } = await keptDraftsRow();
  const { rows } = await requestRoute<UIStateReadResponse>('uiState.read', {
    body: { ui: KEPT_DRAFTS.ui, select: { [KEPT_DRAFTS.namespace]: [] } },
    signal,
  });
  const row = rows.find(({ key }) => key === own);
  const chats = isPlainJsonObject(row?.value) && isPlainJsonObject(row.value.chats) ? row.value.chats : {};
  await db.transaction('rw', db.drafts, db.meta, async () => {
    await db.meta.delete(META_KEPT_DRAFTS_DUE);
    for (const [chatId, text] of Object.entries(chats)) {
      if (typeof text !== 'string' || text === '') continue;
      const key = `chat:${chatId}`;
      const typed = (await db.drafts.get(key))?.text ?? '';
      await db.drafts.put({ key, chatId, text: joinDraft(typed, text), updatedAt: Date.now() });
    }
  });
  const done = rows.filter(({ key, updated_at }) => key === own || Date.now() - updated_at > KEPT_DRAFTS_MS);
  for (const { key } of done) {
    await requestRoute('uiState.rowDelete', { params: { ...KEPT_DRAFTS, key }, body: {}, signal });
  }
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
