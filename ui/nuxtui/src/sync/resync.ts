import type { Table } from 'dexie';
import { stageMemberId } from '../shared/jobs';
import { requestRoute } from './transport';
import type {
  Chat,
  ChatImageResponse,
  ChatImagesResponse,
  ChatRow,
  ChatRowsResponse,
  ChatSettings,
  ChatStateResponse,
  JobResponse,
} from '../contracts/wire.generated';
import {
  META_ACCOUNT,
  META_AUTH_STATUS,
  META_CAPABILITIES,
  META_SYNC_STATUS,
  META_LAST_BOOT_ERROR,
  META_LAST_VIEWED,
  META_RESTORE_ID,
  META_BROWSER_ID,
  META_KEPT_DRAFTS_DUE,
  META_WORKER_HEARTBEAT,
  chatLastSeqKey,
  clearMirrorDataTables,
  clearServerCopy,
  db,
  isLiveJobState,
  jobChatKey,
  jobMembersKey,
  jobCursorKey,
  mirroredRow,
  mirrorTables,
} from './db';
import type { ChatDoc, ImageDoc, JobDoc, RowDoc } from './db';
import { chatChanges, noteChatChange } from './chat-changes';
import { withdrawQueueWithin } from './outbox';
import { partyMetaKeys } from './party-conductor';
import type { OutboxRow } from './outbox';
import { parseUiStatePath } from './ui-state';

// Snapshot-first reconciliation: GET /chats/{id}/state replaces the canonical
// chat window in one Dexie transaction; older history/images page via REST
// upserts only (never deletes rows outside the paged response).

export async function fetchChatState(
  chatId: string,
  limit?: number,
): Promise<ChatStateResponse> {
  return requestRoute<ChatStateResponse>('chats.state', {
    params: { id: chatId },
    query: limit !== undefined ? { limit } : undefined,
  });
}

export function emptyChatSettings(now = Date.now()): ChatSettings {
  return { values: {}, revision: 0, updated_at: now };
}

function toChatDoc(state: ChatStateResponse, existing: ChatDoc | undefined, now: number): ChatDoc {
  return {
    ...state.chat,
    settings: state.settings,
    has_more_rows: state.has_more_rows,
    has_more_images: state.has_more_images,
    synced_at: now,
  };
}

function toRowDoc(chatId: string, row: ChatRow): RowDoc {
  return { ...row, chatId };
}

function toImageDoc(chatId: string, image: ChatImageResponse): ImageDoc {
  return {
    ...image,
    chatId,
    anchorTurnId: image.anchor_turn_id ?? undefined,
  };
}

function toJobDoc(
  job: JobResponse,
  chatId: string | null,
  now: number,
  existing?: JobDoc,
): JobDoc {
  return {
    ...job,
    chatId: job.chat_id ?? existing?.chatId ?? chatId,
    localUpdatedAt: now,
    artifacts: existing?.artifacts,
  };
}

/**
 * Snapshot replace: chat summary/settings, newest rows/images page, grouped
 * actions record, running job views; drops rows/images inside the snapshot's
 * replacement window that are no longer present, preserving older paged
 * history/images outside the window (unless the snapshot is complete). Drops
 * stale live docs for inactive jobs. Older history that the snapshot does not
 * touch is dropped too: messages between the two would be missing with no way to
 * load them. Returns false, with nothing written, once `isCurrent` says no.
 */
export async function replaceChatFromSnapshot(
  state: ChatStateResponse,
  isCurrent: () => boolean = () => true,
): Promise<boolean> {
  const now = Date.now();
  const chatId = state.chat.id;
  const existingChat = await db.chats.get(chatId);
  const chatDoc = toChatDoc(state, existingChat, now);
  const rowDocs = state.rows.map((row) => toRowDoc(chatId, row));
  const rowIds = new Set(state.rows.map((row) => row.id));
  const rowBoundary =
    state.rows.length > 0 ? Math.min(...state.rows.map((row) => row.position)) : null;
  const imageDocs = state.images.map((image) => toImageDoc(chatId, image));
  const imageIds = new Set(state.images.map((image) => image.id));
  const imageBoundary =
    state.images.length > 0 ? Math.min(...state.images.map((image) => image.position)) : null;
  const activeIds = new Set(state.jobs.map((job) => job.id));

  return db.transaction(
    'rw',
    [db.chats, db.rows, db.images, db.jobs, db.live, db.meta, db.records],
    async () => {
      if (!isCurrent()) return false;
      noteChatChange(chatId); // a page of older history read before this is behind it
      await db.chats.put(chatDoc);

      const existingRows = await db.rows.filter((row) => row.chatId === chatId).toArray();
      const connected = existingRows.some((row) => rowIds.has(row.id));
      const staleRowKeys = existingRows
        .filter((row) => {
          if (rowIds.has(row.id)) return false;
          // Complete snapshot (no older rows beyond the page) replaces history.
          if (!state.has_more_rows) return true;
          // Preserve paged older rows strictly older than the snapshot window.
          if (rowBoundary === null) return false;
          return !connected || row.position >= rowBoundary;
        })
        .map((row) => [chatId, row.id] as [string, string]);
      if (staleRowKeys.length > 0) await db.rows.bulkDelete(staleRowKeys);
      const known = new Map(existingRows.map((row) => [row.id, row]));
      if (rowDocs.length > 0) await db.rows.bulkPut(rowDocs.map((row) => mirroredRow(row, known.get(row.id))));

      const existingImages = await db.images.filter((image) => image.chatId === chatId).toArray();
      const imagesConnected = existingImages.some((image) => imageIds.has(image.id));
      const staleImageKeys = existingImages
        .filter((image) => {
          if (imageIds.has(image.id)) return false;
          if (!state.has_more_images || imageBoundary === null) return true;
          return !imagesConnected || image.position >= imageBoundary;
        })
        .map((image) => [chatId, image.id] as [string, string]);
      if (staleImageKeys.length > 0) await db.images.bulkDelete(staleImageKeys);
      if (imageDocs.length > 0) await db.images.bulkPut(imageDocs);

      const existingJobs = await db.jobs.where('chatId').equals(chatId).toArray();
      const existingById = new Map(existingJobs.map((job) => [job.id, job]));
      for (const job of state.jobs) {
        const existing = existingById.get(job.id);
        await db.jobs.put(toJobDoc(job, chatId, now, existing));
      }
      const staleActiveJobIds = existingJobs
        .filter((job) => isLiveJobState(job.state) && !activeIds.has(job.id))
        .map((job) => job.id);
      if (staleActiveJobIds.length > 0) await db.jobs.bulkDelete(staleActiveJobIds);

      const liveDocs = await db.live.filter((doc) => doc.chatId === chatId).toArray();
      const staleLiveIds = liveDocs
        .filter((doc) => !activeIds.has(doc.jobId))
        .map((doc) => doc.jobId);
      for (const doc of liveDocs) {
        const members = doc.stages.map(stageMemberId).filter(Boolean);
        if (activeIds.has(doc.jobId) || members.length === 0) continue;
        await db.meta.put({ key: jobMembersKey(doc.jobId), value: members, updatedAt: now });
      }
      if (staleLiveIds.length > 0) await db.live.bulkDelete(staleLiveIds);
      const staleJobIds = new Set([...staleActiveJobIds, ...staleLiveIds]);
      for (const staleJobId of staleJobIds) {
        await db.meta.delete(jobCursorKey(staleJobId));
        await db.meta.delete(jobChatKey(staleJobId));
      }

      // Actions are part of the snapshot.
      await db.records.put({
        kind: 'chat_actions',
        id: chatId,
        data: state.actions,
        updatedAt: now,
      });
      return true;
    },
  );
}

/**
 * Read the chat again. A message or reply that arrived while the snapshot was on
 * its way may be missing from it, so then it is read once more.
 */
export async function resyncChat(chatId: string, limit?: number): Promise<ChatStateResponse> {
  for (;;) {
    const before = chatChanges(chatId);
    const state = await fetchChatState(chatId, limit);
    if (await replaceChatFromSnapshot(state, () => chatChanges(chatId) === before)) return state;
  }
}

/**
 * Read a page and store it in one transaction. What changed in the chat while
 * the page was on its way may be older in it, so then it is read once more.
 */
async function storePage<T>(
  chatId: string,
  tables: Table[],
  read: () => Promise<T>,
  store: (page: T) => Promise<void>,
): Promise<T> {
  for (;;) {
    const before = chatChanges(chatId);
    const page = await read();
    const stored = await db.transaction('rw', tables, async () => {
      if (chatChanges(chatId) !== before) return false;
      await store(page);
      return true;
    });
    if (stored) return page;
  }
}

/** Page older rows; upserts into `rows` only (never deletes). */
export async function loadOlderRows(
  chatId: string,
  beforePosition?: number,
  limit = 40,
): Promise<ChatRowsResponse> {
  const query: Record<string, string | number> = { limit };
  if (beforePosition !== undefined) query.before_position = beforePosition;
  return storePage(
    chatId,
    [db.rows, db.chats],
    () => requestRoute<ChatRowsResponse>('chats.rows.list', { params: { id: chatId }, query }),
    async (page) => {
      await db.rows.bulkPut(page.rows.map((row) => toRowDoc(chatId, row)));
      await db.chats.update(chatId, { has_more_rows: page.has_more });
    },
  );
}

/**
 * Read the stored messages older than the snapshot again and replace them page
 * by page: a delete or move among them also renumbers the turns that follow.
 */
export async function rereadOlderRows(chatId: string, snapshotStart: number): Promise<void> {
  const stored = await db.rows.filter((row) => row.chatId === chatId).toArray();
  const oldest = Math.min(...stored.map((row) => row.position));
  let before = snapshotStart;
  while (oldest < before) {
    const end = before;
    let start = 0;
    const page = await storePage(
      chatId,
      [db.rows, db.chats],
      () =>
        requestRoute<ChatRowsResponse>('chats.rows.list', {
          params: { id: chatId },
          query: { limit: 200, before_position: end },
        }),
      async ({ rows, has_more }) => {
        start = has_more ? Math.min(...rows.map((row) => row.position)) : 0;
        await db.rows
          .filter((row) => row.chatId === chatId && row.position >= start && row.position < end)
          .delete();
        await db.rows.bulkPut(rows.map((row) => toRowDoc(chatId, row)));
        await db.chats.update(chatId, { has_more_rows: has_more });
      },
    );
    if (!page.has_more) return;
    before = start;
  }
}

/** Page older images; upserts into `images` only (never deletes). */
export async function loadOlderImages(
  chatId: string,
  beforePosition?: number,
  limit = 40,
): Promise<ChatImagesResponse> {
  const query: Record<string, string | number> = { limit };
  if (beforePosition !== undefined) query.before_position = beforePosition;
  return storePage(
    chatId,
    [db.images, db.chats],
    () => requestRoute<ChatImagesResponse>('chats.images.list', { params: { id: chatId }, query }),
    async (page) => {
      await db.images.bulkPut(page.images.map((image) => toImageDoc(chatId, image)));
      await db.chats.update(chatId, { has_more_images: page.has_more });
    },
  );
}

function outboxRowBelongsToChat(row: OutboxRow, chatId: string, chatScope: string): boolean {
  if (row.chatId === chatId) return true;
  if (row.group.startsWith(`chat:${chatId}:`)) return true;
  const parsed = parseUiStatePath(row.path);
  return parsed !== null && parsed.scope === chatScope;
}

/**
 * Remove every local mirror row associated with a deleted chat: chat docs,
 * rows/images/jobs/live, drafts, extensions, records (including scoped chat
 * lorebooks), per-chat meta (`chatLastSeq`, job cursors/chat mappings),
 * chat-scoped `uiState` rows, and chat outbox rows (chat actions/meta plus
 * ui-state intents addressing `chat:<id>`). Other chats and the default `ui`
 * scope are preserved.
 */
export async function removeChatLocal(chatId: string): Promise<void> {
  const chatScope = `chat:${chatId}`;
  await db.transaction(
    'rw',
    [
      db.chats,
      db.rows,
      db.images,
      db.jobs,
      db.live,
      db.drafts,
      db.extensions,
      db.records,
      db.meta,
      db.uiState,
      db.outbox,
    ],
    async () => {
      const chatJobs = await db.jobs.where('chatId').equals(chatId).toArray();
      const chatLive = await db.live.filter((doc) => doc.chatId === chatId).toArray();
      const chatOutbox = await db.outbox
        .filter((row) => outboxRowBelongsToChat(row, chatId, chatScope))
        .toArray();
      const jobIds = new Set<string>();
      for (const job of chatJobs) jobIds.add(job.id);
      for (const doc of chatLive) jobIds.add(doc.jobId);
      for (const row of chatOutbox) {
        if (row.jobId) jobIds.add(row.jobId);
      }

      await db.chats.delete(chatId);
      await db.rows.filter((row) => row.chatId === chatId).delete();
      await db.images.filter((image) => image.chatId === chatId).delete();
      if (chatJobs.length > 0) await db.jobs.bulkDelete(chatJobs.map((job) => job.id));
      await db.live.filter((doc) => doc.chatId === chatId || jobIds.has(doc.jobId)).delete();
      await db.drafts.delete(`chat:${chatId}`);
      await db.extensions.filter((doc) => doc.chatId === chatId).delete();
      for (const kind of ['chat_actions', 'chat_expressions', 'chat_extensions', 'chat_lorebook', 'chat_music', 'party', 'starred']) {
        await db.records.delete([kind, chatId]);
      }
      const metaKeys = [chatLastSeqKey(chatId), ...partyMetaKeys(chatId)];
      for (const jobId of jobIds) {
        metaKeys.push(jobCursorKey(jobId), jobChatKey(jobId));
      }
      await db.meta.bulkDelete(metaKeys);

      const scopedUiState = await db.uiState
        .filter((row) => row.scope === chatScope)
        .toArray();
      if (scopedUiState.length > 0) {
        await db.uiState.bulkDelete(
          scopedUiState.map((row) => [row.ui, row.namespace, row.key, row.scope] as [
            string,
            string,
            string,
            string,
          ]),
        );
      }

      const outboxSeqs = chatOutbox
        .map((row) => row.seq)
        .filter((seq): seq is number => seq !== undefined);
      if (outboxSeqs.length > 0) await db.outbox.bulkDelete(outboxSeqs);
    },
  );
}

/** Upsert one chat info row (from list/create/update/branch responses). */
export async function upsertChatInfo(chat: Chat): Promise<void> {
  const existing = await db.chats.get(chat.id);
  const now = Date.now();
  const next: ChatDoc = {
    ...chat,
    settings: existing?.settings ?? emptyChatSettings(now),
    has_more_rows: existing?.has_more_rows ?? false,
    has_more_images: existing?.has_more_images ?? false,
    synced_at: existing?.synced_at ?? 0,
  };
  await db.chats.put(next);
}

/** Replace chat list summaries while preserving open chat settings snapshots. */
export async function applyChatList(chats: Chat[]): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.chats, async () => {
    const existing = await db.chats.toArray();
    const existingById = new Map(existing.map((chat) => [chat.id, chat]));
    const keepIds = new Set(chats.map((chat) => chat.id));
    const staleIds = existing.filter((chat) => !keepIds.has(chat.id)).map((chat) => chat.id);
    if (staleIds.length > 0) await db.chats.bulkDelete(staleIds);
    const docs: ChatDoc[] = chats.map((chat) => {
      const prior = existingById.get(chat.id);
      return {
        ...chat,
        settings: prior?.settings ?? emptyChatSettings(now),
        has_more_rows: prior?.has_more_rows ?? false,
        has_more_images: prior?.has_more_images ?? false,
        synced_at: prior?.synced_at ?? 0,
      };
    });
    if (docs.length > 0) await db.chats.bulkPut(docs);
  });
}

/**
 * Runtime/meta keys preserved by a profile mirror reset: capabilities
 * are boot-owned; auth/sync status mirrors are written by the
 * worker around the reset so liveQuery consumers see a coherent next status.
 */
const RESET_PRESERVED_META_KEYS = new Set([
  META_CAPABILITIES,
  META_AUTH_STATUS,
  META_ACCOUNT,
  META_SYNC_STATUS,
  META_WORKER_HEARTBEAT,
  META_LAST_VIEWED,
  META_LAST_BOOT_ERROR,
  META_RESTORE_ID,
  META_BROWSER_ID,
  META_KEPT_DRAFTS_DUE,
]);

/**
 * Single-owner local mirror reset: clears every profile-scoped table and every
 * other meta key (ui-state cursor/hydrated, job cursors/chat mappings, ...),
 * keeping only runtime boot/auth/status meta. Everything rebuilds from the
 * server on next auth. `keepUnsent` spares drafts and pending outbox rows, for
 * the same account signing in again; sign-out, an account switch and a profile
 * reset drop them. `restored` (the server's data was replaced) keeps unsent
 * messages as drafts only.
 */
export async function resetLocalMirror({
  keepUnsent = false,
  restored = false,
} = {}): Promise<void> {
  await db.transaction('rw', mirrorTables(), async () => {
    await (keepUnsent ? clearServerCopy() : clearMirrorDataTables());
    if (keepUnsent && restored) await withdrawQueueWithin();
    const metaRows = await db.meta.toArray();
    const staleKeys = metaRows
      .map((row) => row.key)
      .filter((key) => !RESET_PRESERVED_META_KEYS.has(key));
    if (staleKeys.length > 0) await db.meta.bulkDelete(staleKeys);
  });
}
