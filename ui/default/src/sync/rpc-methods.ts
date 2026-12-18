import { ActionRequestStrictSchema } from '../contracts/wire.generated';
import type {
  Account,
  AccountResponse,
  AccountSessionsResponse,
  AdminAuditResponse,
  BundleImportResponse,
  ChatExtensionsResponse,
  ChatImageGroupDeleteResponse,
  ChatImageResponse,
  ChatLorebook,
  ChatLorebookEntry,
  ChatLorebookEntryResponse,
  ChatLorebookResponse,
  ChatLorebooksResponse,
  ChatRow,
  ChatRowResponse,
  ChatSearchResponse,
  ChatSettingsResponse,
  ChatStateResponse,
  CommandsResult,
  ConnectionsResponse,
  EntityMediaAssetResponse,
  EntityMediaListResponse,
  EntryRecord,
  ExtensionRecordView,
  InvitationResponse,
  JobResponse,
  JSONBundle,
  LorebookDetailResponse,
  LorebookEntriesResponse,
  LorebookEntryResponse,
  ModelsResponse,
  PartyResponse,
  PromptContextResponse,
  PromptPayloadResponse,
  PromptTokensResponse,
  ProvidersResponse,
  LookupResponse,
  SecretDTO,
  SecretResponse,
  SecretsResponse,
  SessionResponse,
  ShareDraftResponse,
  SharedFilesResponse,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  StarredListResponse,
  StarredNote,
  StarredResponse,
  StepUpResponse,
  TemplatesImportResponse,
  TemplatesResponse,
} from '../contracts/wire.generated';
import { getRoute, routePath } from '../contracts/endpoints';
import type { JsonObject, JsonValue } from '../contracts/common';
import {
  ApiError,
  ContractError,
  requestRaw,
  requestRoute,
  requestWithRawBody,
  uploadEntityMedia,
  uploadEntityMediaRaw,
} from './transport';
import type { RequestOptions } from './transport';
import { deleteMeta, db, isLiveJobState, META_UI_STATE_CURSOR } from './db';
import type { ExtensionDoc, ImageDoc, JobDoc } from './db';
import {
  applyChatList,
  clearProfileCaches,
  loadOlderImages,
  loadOlderRows,
  removeChatLocal,
  upsertChatInfo,
} from './resync';
import {
  createRecord,
  deleteRecord,
  fetchRecord,
  fetchRecordList,
  updateRecord,
} from './records-api';
import {
  chatBookKey,
  chatEntryRecordId,
  chatEntryScopePrefix,
  chatScopePrefix,
  getRecordDoc,
  listRecordDocs,
  listScopedRecordDocs,
  putRecord,
  putRecords,
  removeRecord,
  removeScopedRecords,
  replaceRecords,
  replaceScopedRecords,
  SINGLETON_RECORD_ID,
} from './records';
import {
  deleteUiStateNamespace,
  deleteUiStateRow,
  isPlainJsonObject,
  readUiState,
  writeUiStatePatch,
  writeUiStateValue,
} from './ui-state';
import type { UiStateAddress } from './ui-state';
import { enqueueIntent, enqueueIntentWithin } from './outbox';
import type { SyncStatus } from './worker-rpc';

export interface WorkerContext {
  /** Wait for the boot handshake to settle; returns current status. */
  ready(): Promise<SyncStatus>;
  getStatus(): SyncStatus;
  /** Re-run the auth status/account handshake and align feed/jobs/caches. */
  refreshAuth(opts?: { forceResync?: boolean }): Promise<void>;
  /** Schedule an outbox drain pass. */
  kickDrain(): void;
  /** Resync chat state and attach its running jobs. */
  openChat(chatId: string): Promise<ChatStateResponse>;
  /** Attach a background job stream (deduped per job id). */
  attachJob(jobId: string, chatId?: string | null): Promise<void>;
}

type Params = Record<string, unknown>;

function asParams(value: unknown): Params {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ContractError('params', 'RPC params must be an object');
  }
  return value as Params;
}

function reqString(p: Params, key: string): string {
  const value = p[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ContractError('params', `Missing string param "${key}"`);
  }
  return value;
}

function optString(p: Params, key: string): string | undefined {
  const value = p[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new ContractError('params', `Param "${key}" must be a string`);
  }
  return value;
}

function optNumber(p: Params, key: string): number | undefined {
  const value = p[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ContractError('params', `Param "${key}" must be a finite number`);
  }
  return value;
}

function optBody(p: Params): unknown {
  return p.body;
}

function reqBody(p: Params): unknown {
  if (!('body' in p) || p.body === undefined) {
    throw new ContractError('params', 'Missing "body" param');
  }
  return p.body;
}

function optRecord(p: Params, key: string): Record<string, unknown> | undefined {
  const value = p[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ContractError('params', `Param "${key}" must be an object`);
  }
  return value as Record<string, unknown>;
}

function stringRecord(value: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (!value) return out;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ContractError('params', 'Route params must be an object');
  }
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string' || typeof raw === 'number') out[key] = raw;
    else throw new ContractError('params', `Route param "${key}" must be string or number`);
  }
  return out;
}

function newId(prefix: string): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const random = c?.randomUUID
    ? c.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}:${random}`;
}

function zodIssuesToContract(error: {
  issues: Array<{ path: PropertyKey[]; message: string; code: string }>;
}): Array<{ path: string; message: string; code: string }> {
  return error.issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

async function mirrorSingleton(kind: string, data: unknown, id = SINGLETON_RECORD_ID): Promise<void> {
  await putRecord(kind, id, data);
}

// --- Action submission helpers ---------------------------------------------

export interface ActionSubmitResult {
  outboxSeq?: number;
  messageKey: string;
  group: string;
  idempotencyKey: string;
}

const ACTION_ROUTE_IDS = new Set([
  'chats.actions.submit',
  'characters.actions.submit',
  'universes.actions.submit',
  'guided.actions.submit',
]);

function defaultActionGroup(
  routeId: string,
  routeParams: Record<string, string | number>,
  chatId: string | undefined,
  actionType?: string,
): string {
  if (chatId) {
    // Cancel is applied immediately in its own group so the turn group's
    // inflight stream lock cannot delay it.
    if (actionType === 'cancel') return `chat:${chatId}:cancel`;
    return `chat:${chatId}:turn`;
  }
  if (routeId === 'guided.actions.submit') {
    return actionType === 'cancel' ? 'guided:cancel' : 'guided:actions';
  }
  if (routeId === 'characters.actions.submit') {
    return `character:${String(routeParams.id ?? 'unknown')}:actions`;
  }
  if (routeId === 'universes.actions.submit') {
    return `universe:${String(routeParams.id ?? 'unknown')}:actions`;
  }
  return `actions:${routeId}`;
}

interface ParsedActionEnvelope {
  type: string;
  payload: JsonObject;
}

function parseEnvelope(value: unknown): ParsedActionEnvelope {
  const parsed = ActionRequestStrictSchema.safeParse(value);
  if (!parsed.success) {
    throw new ContractError('params', 'Action envelope failed validation', {
      issues: zodIssuesToContract(parsed.error),
    });
  }
  if (!isPlainJsonObject(parsed.data.payload)) {
    throw new ContractError('params', 'Action payload must be a JSON object');
  }
  return { type: parsed.data.type, payload: parsed.data.payload as JsonObject };
}

async function submitActionIntent(
  ctx: WorkerContext,
  input: {
    routeId: string;
    routeParams: Record<string, string | number>;
    envelope: ParsedActionEnvelope;
    messageKey: string;
    group: string;
    chatId?: string;
  },
): Promise<ActionSubmitResult> {
  if (!ACTION_ROUTE_IDS.has(input.routeId)) {
    throw new ContractError('params', `Route "${input.routeId}" is not an action route`);
  }
  const route = getRoute(input.routeId);
  if (!route.stream) {
    throw new ContractError('params', `Route "${input.routeId}" is not a streaming action route`);
  }
  const path = routePath(input.routeId, input.routeParams);
  const row = await enqueueIntent({
    messageKey: input.messageKey,
    group: input.group,
    intentKind: 'action-stream',
    method: 'POST',
    path,
    actionType: input.envelope.type,
    payload: input.envelope.payload,
    chatId: input.chatId,
  });
  ctx.kickDrain();
  return {
    outboxSeq: row.seq,
    messageKey: row.messageKey,
    group: row.group,
    idempotencyKey: input.messageKey,
  };
}

function actionFields(params: Params): {
  routeId: string;
  routeParams: Record<string, string | number>;
  envelope: ParsedActionEnvelope;
  chatId?: string;
} {
  const routeId = reqString(params, 'routeId');
  if (!ACTION_ROUTE_IDS.has(routeId)) {
    throw new ContractError('params', `Unsupported action route "${routeId}"`);
  }
  const routeParams = stringRecord(params.params);
  const envelope = parseEnvelope(params.envelope);
  let chatId = optString(params, 'chatId');
  if (!chatId && routeId === 'chats.actions.submit') {
    const id = routeParams.id;
    if (typeof id === 'string') chatId = id;
    else if (typeof id === 'number') chatId = String(id);
  }
  if (!chatId && routeId === 'chats.actions.submit') {
    throw new ContractError('params', 'chats.actions.submit requires chatId / params.id');
  }
  return { routeId, routeParams, envelope, chatId };
}

// --- Job / chat mirror helpers ---------------------------------------------

async function mirrorJob(job: JobResponse): Promise<JobDoc> {
  const existing = await db.jobs.get(job.id);
  const doc: JobDoc = {
    ...job,
    chatId: job.chat_id ?? existing?.chatId ?? null,
    localUpdatedAt: Date.now(),
    artifacts: existing?.artifacts,
    outcome: existing?.outcome,
  };
  await db.jobs.put(doc);
  return doc;
}

async function mirrorSingleRow(row: ChatRow, chatId: string): Promise<ChatRow> {
  await db.rows.put({ ...row, chatId });
  return row;
}

/** Upsert one chat stage in the `chat_stages` mirror record (position/name sorted). */
async function applyStageMutation(
  chatId: string,
  stage: import('../contracts/wire.generated').ChatStage,
): Promise<void> {
  const doc = await getRecordDoc<import('../contracts/wire.generated').ChatStage[]>('chat_stages', chatId);
  const existing = Array.isArray(doc?.data) ? doc.data : [];
  const next = existing.filter((item) => item.stage !== stage.stage);
  next.push(stage);
  next.sort((a, b) => a.position - b.position || (a.stage < b.stage ? -1 : a.stage > b.stage ? 1 : 0));
  await putRecord('chat_stages', chatId, next);
}

async function mirrorSingleImage(
  image: ChatImageResponse,
  chatId: string,
): Promise<ChatImageResponse> {
  const doc: ImageDoc = {
    ...image,
    chatId,
    anchorTurnId: image.anchor_turn_id ?? undefined,
  };
  await db.images.put(doc);
  return image;
}

// --- Chat lorebook / starred record helpers --------------------------------

function scopedBookRecords(
  chatId: string,
  books: ChatLorebook[],
): Array<{ id: string; data: unknown }> {
  return books.map((book) => ({ id: chatBookKey(chatId, book.id), data: book }));
}

function scopedEntryRecords(
  chatId: string,
  bookId: string,
  entries: ChatLorebookEntry[],
): Array<{ id: string; data: unknown }> {
  return entries.map((entry) => ({ id: chatEntryRecordId(chatId, bookId, entry.id), data: entry }));
}

/** Authoritative chat book list: replace this chat's books and prune entries of vanished books. */
async function applyChatLorebookList(chatId: string, books: ChatLorebook[]): Promise<void> {
  await replaceScopedRecords(
    'chat_lorebook',
    chatScopePrefix(chatId),
    scopedBookRecords(chatId, books),
  );
  const bookIds = new Set(books.map((book) => book.id));
  const entryDocs = await listScopedRecordDocs<ChatLorebookEntry>(
    'chat_lorebook_entry',
    chatScopePrefix(chatId),
  );
  for (const doc of entryDocs) {
    const entry = doc.data as Partial<ChatLorebookEntry> | undefined;
    if (!entry || typeof entry.book_id !== 'string' || !bookIds.has(entry.book_id)) {
      await removeRecord('chat_lorebook_entry', doc.id);
    }
  }
}

/** Apply one book response: upsert the scoped book and (when present) replace its entries. */
async function applyChatLorebookDetail(chatId: string, res: ChatLorebookResponse): Promise<void> {
  const bookId = res.book.id;
  await putRecord('chat_lorebook', chatBookKey(chatId, bookId), res.book);
  if (res.entries !== undefined) {
    await replaceScopedRecords(
      'chat_lorebook_entry',
      chatEntryScopePrefix(chatId, bookId),
      scopedEntryRecords(chatId, bookId, res.entries),
    );
  }
}

async function removeChatLorebookLocal(chatId: string, bookId: string): Promise<void> {
  await removeRecord('chat_lorebook', chatBookKey(chatId, bookId));
  await removeScopedRecords('chat_lorebook_entry', chatEntryScopePrefix(chatId, bookId));
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.code === 'not_found');
}

function sortStarredNotes(notes: StarredNote[]): StarredNote[] {
  return [...notes].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Patch (or initialize from a list fetch) the cached starred list for one chat. */
async function patchCachedStarredNote(chatId: string, note: StarredNote): Promise<void> {
  const doc = await getRecordDoc<StarredListResponse>('starred', chatId);
  if (!doc) {
    try {
      const res = await requestRoute<StarredListResponse>('chats.starred.list', {
        params: { id: chatId },
      });
      const notes = sortStarredNotes([
        ...(res.notes ?? []).filter((existing) => existing.id !== note.id),
        note,
      ]);
      await putRecord('starred', chatId, { notes });
    } catch {
      await putRecord('starred', chatId, { notes: [note] });
    }
    return;
  }
  const notes = sortStarredNotes([
    ...(doc.data?.notes ?? []).filter((existing) => existing.id !== note.id),
    note,
  ]);
  await putRecord('starred', chatId, { notes });
}

async function removeCachedStarredNote(chatId: string, noteId: string): Promise<void> {
  const doc = await getRecordDoc<StarredListResponse>('starred', chatId);
  if (!doc) {
    try {
      const res = await requestRoute<StarredListResponse>('chats.starred.list', {
        params: { id: chatId },
      });
      await putRecord('starred', chatId, res);
    } catch {
      // Secondary refresh: keep no cache when unavailable.
    }
    return;
  }
  const notes = (doc.data?.notes ?? []).filter((existing) => existing.id !== noteId);
  await putRecord('starred', chatId, { notes });
}

/** Refresh a cached starred list from the server (no-op when none is cached). */
async function reconcileCachedStarred(chatId: string): Promise<void> {
  const doc = await getRecordDoc<StarredListResponse>('starred', chatId);
  if (!doc) return;
  const res = await requestRoute<StarredListResponse>('chats.starred.list', {
    params: { id: chatId },
  });
  await putRecord('starred', chatId, res);
}

async function refreshChatLorebooksFromServer(chatId: string): Promise<void> {
  const res = await requestRoute<ChatLorebooksResponse>('chats.lorebooks.list', {
    params: { id: chatId },
  });
  await applyChatLorebookList(chatId, res.books);
}

async function refreshChatLorebookBookFromServer(chatId: string, bookId: string): Promise<void> {
  const res = await requestRoute<ChatLorebookResponse>('chats.lorebooks.get', {
    params: { id: chatId, bookID: bookId },
  });
  await applyChatLorebookDetail(chatId, res);
}

// --- Dispatcher -------------------------------------------------------------

export type RpcHandler = (params: unknown, ctx: WorkerContext) => Promise<unknown>;

export function createRpcMethods(): (
  method: string,
  params: unknown,
  ctx: WorkerContext,
) => Promise<unknown> {
  return async (method: string, rawParams: unknown, ctx: WorkerContext): Promise<unknown> => {
    const p = asParams(rawParams);

    switch (method) {
      // --- Boot / auth / account -------------------------------------------
      case 'boot.status':
        return ctx.ready();
      case 'health.ping':
        return requestRoute('health.get');
      case 'capabilities.get':
        return requestRoute('capabilities.get');
      case 'auth.status': {
        await ctx.refreshAuth();
        return ctx.getStatus().authStatus;
      }
      case 'auth.account': {
        const res = await requestRoute<AccountResponse>('account.get');
        await putRecord('account', res.account.id, res.account);
        return res.account;
      }
      case 'auth.login': {
        const session = await requestRoute<SessionResponse>('auth.login', { body: reqBody(p) });
        await ctx.refreshAuth();
        return session;
      }
      case 'auth.logout': {
        const res = await requestRoute('auth.logout', { body: {} });
        await ctx.refreshAuth();
        return res;
      }
      case 'auth.setup': {
        const session = await requestRoute<SessionResponse>('auth.setup', { body: reqBody(p) });
        await ctx.refreshAuth();
        return session;
      }
      case 'auth.inviteAccept': {
        const session = await requestRoute<SessionResponse>('invitations.accept', {
          body: reqBody(p),
        });
        await ctx.refreshAuth();
        return session;
      }
      case 'auth.stepUp': {
        const res = await requestRoute<StepUpResponse>('auth.stepUp', { body: reqBody(p) });
        if (res.step_up === true) await ctx.refreshAuth();
        return res;
      }
      case 'auth.refresh': {
        const session = await requestRoute<SessionResponse>('auth.refresh', { body: {} });
        await ctx.refreshAuth();
        return session;
      }

      case 'account.get': {
        const res = await requestRoute<AccountResponse>('account.get');
        await putRecord('account', res.account.id, res.account);
        return res.account;
      }
      case 'account.password.change': {
        const res = await requestRoute('account.password.change', { body: reqBody(p) });
        await ctx.refreshAuth();
        return res;
      }
      case 'account.password.clear': {
        const res = await requestRoute('account.password.clear', { body: reqBody(p) });
        await ctx.refreshAuth();
        return res;
      }
      case 'account.sessions.list': {
        const res = await requestRoute<AccountSessionsResponse>('account.sessions.list');
        await replaceRecords(
          'session',
          res.sessions.map((session) => ({ id: session.id, data: session })),
        );
        return res;
      }
      case 'account.sessions.revoke': {
        const id = reqString(p, 'id');
        const res = await requestRoute<{ revoked: AccountSessionsResponse['sessions'][number] }>(
          'account.sessions.revoke',
          { params: { id }, body: {} },
        );
        await removeRecord('session', id);
        if (res.revoked.current) await ctx.refreshAuth();
        return res;
      }
      case 'account.sessions.revokeOthers':
        return requestRoute('account.sessions.revokeOthers', { body: {} });

      // --- Chats ------------------------------------------------------------
      case 'chats.list': {
        const res = await requestRoute<import('../contracts/wire.generated').ChatListResponse>(
          'chats.list',
        );
        await applyChatList(res.chats);
        return res;
      }
      case 'chats.create': {
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.create',
          { body: reqBody(p) },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      }
      case 'chats.get': {
        const id = reqString(p, 'id');
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.get',
          { params: { id } },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      }
      case 'chats.update': {
        const id = reqString(p, 'id');
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.update',
          { params: { id }, body: reqBody(p) },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      }
      case 'chats.delete': {
        const id = reqString(p, 'id');
        const res = await requestRoute('chats.delete', { params: { id }, body: reqBody(p) });
        await removeChatLocal(id);
        return res;
      }
      case 'chats.open':
        return ctx.openChat(reqString(p, 'id'));
      case 'resync.chat':
        return ctx.openChat(reqString(p, 'chatId'));
      case 'chats.loadOlderRows': {
        const chatId = reqString(p, 'chatId');
        return loadOlderRows(chatId, optNumber(p, 'beforePosition'), optNumber(p, 'limit'));
      }
      case 'chats.loadOlderImages': {
        const chatId = reqString(p, 'chatId');
        return loadOlderImages(chatId, optNumber(p, 'beforePosition'), optNumber(p, 'limit'));
      }
      case 'chats.imageBytes': {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const response = await requestRaw('chats.images.bytes', {
          params: { id: chatId, imageID: imageId },
        });
        const bytes = await response.arrayBuffer();
        return {
          bytes,
          contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        };
      }
      case 'images.update': {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageResponse>('chats.images.update', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        return mirrorSingleImage(res, chatId);
      }
      case 'images.move': {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageResponse>('chats.images.move', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        return mirrorSingleImage(res, chatId);
      }
      case 'images.anchor': {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageResponse>('chats.images.anchor', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        return mirrorSingleImage(res, chatId);
      }
      case 'images.delete': {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute('chats.images.delete', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        await db.images.delete([chatId, imageId]);
        return res;
      }
      case 'images.groupDelete': {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageGroupDeleteResponse>('chats.images.groupDelete', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        const keys: Array<[string, string]> = res.deleted_ids.map((id) => [chatId, id]);
        if (keys.length > 0) await db.images.bulkDelete(keys);
        return res;
      }
      case 'rows.update': {
        const chatId = reqString(p, 'chatId');
        const rowId = reqString(p, 'rowId');
        const res = await requestRoute<ChatRowResponse>('chats.rows.update', {
          params: { id: chatId, rowID: rowId },
          body: reqBody(p),
        });
        return mirrorSingleRow(res.row, chatId);
      }
      case 'rows.delete': {
        const chatId = reqString(p, 'chatId');
        const rowId = reqString(p, 'rowId');
        const res = await requestRoute('chats.rows.delete', {
          params: { id: chatId, rowID: rowId },
          body: reqBody(p),
        });
        await ctx.openChat(chatId);
        return res;
      }
      case 'rows.deleteRange': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute('chats.rows.deleteRange', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await ctx.openChat(chatId);
        return res;
      }
      case 'rows.move': {
        const chatId = reqString(p, 'chatId');
        const rowId = reqString(p, 'rowId');
        const res = await requestRoute<ChatRowResponse>('chats.rows.move', {
          params: { id: chatId, rowID: rowId },
          body: reqBody(p),
        });
        return mirrorSingleRow(res.row, chatId);
      }
      case 'chats.branch': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.branch',
          { params: { id: chatId }, body: reqBody(p) },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      }
      case 'chat.search': {
        const chatId = reqString(p, 'chatId');
        return requestRoute<ChatSearchResponse>('chats.search', {
          params: { id: chatId },
          query: optRecord(p, 'query') as RequestOptions['query'],
        });
      }
      case 'search.global': {
        return requestRoute<ChatSearchResponse>('search.global', {
          query: optRecord(p, 'query') as RequestOptions['query'],
        });
      }
      case 'chats.commands.run': {
        const chatId = reqString(p, 'chatId');
        const result = await requestRoute<CommandsResult>('chats.commands.run', {
          params: { id: chatId },
          body: reqBody(p),
        });
        if (result.kind === 'row_change' || result.kind === 'summary_write') {
          await ctx.openChat(chatId);
        } else if (result.kind === 'job_start') {
          const jobId = result.data?.job_id;
          if (typeof jobId === 'string' && jobId.length > 0) {
            await ctx.attachJob(jobId, chatId);
          }
        }
        return result;
      }
      case 'chats.starred.list': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<StarredListResponse>('chats.starred.list', {
          params: { id: chatId },
        });
        await putRecord('starred', chatId, res);
        return res;
      }
      case 'chats.starred.create': {
        const chatId = reqString(p, 'chatId');
        const body = reqBody(p);
        const res = await requestRoute<StarredResponse>('chats.starred.create', {
          params: { id: chatId },
          body,
        });
        await patchCachedStarredNote(chatId, res.note);
        // Quick notes (`entry_id === ''`) create/reuse the chat's Notes book
        // and entry server-side; mirror both sides into the chat lorebook cache.
        if (isPlainJsonObject(body) && body.entry_id === '') {
          try {
            await refreshChatLorebooksFromServer(chatId);
            if (res.note.lorebook_id) {
              await refreshChatLorebookBookFromServer(chatId, res.note.lorebook_id);
            }
          } catch {
            // Secondary chat-lorebook refresh: keep prior book cache; the
            // starred note write already committed.
          }
        }
        return res.note;
      }
      case 'chats.starred.update': {
        const chatId = reqString(p, 'chatId');
        const noteId = reqString(p, 'noteId');
        const res = await requestRoute<StarredResponse>('chats.starred.update', {
          params: { id: chatId, noteID: noteId },
          body: reqBody(p),
        });
        await patchCachedStarredNote(chatId, res.note);
        // Chat-scope note edits mutate the underlying chat entry; refresh that
        // book's cached records when the entry's book is known.
        if (res.note.book_scope === 'chat' && res.note.lorebook_id) {
          try {
            await refreshChatLorebookBookFromServer(chatId, res.note.lorebook_id);
          } catch {
            // Secondary chat-lorebook refresh: keep prior book cache; the
            // starred note write already committed.
          }
        }
        return res.note;
      }
      case 'chats.starred.delete': {
        const chatId = reqString(p, 'chatId');
        const noteId = reqString(p, 'noteId');
        const res = await requestRoute('chats.starred.delete', {
          params: { id: chatId, noteID: noteId },
          body: reqBody(p),
        });
        await removeCachedStarredNote(chatId, noteId);
        return res;
      }
      case 'chats.starred.reorder': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<StarredListResponse>('chats.starred.reorder', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await putRecord('starred', chatId, res);
        return res;
      }
      case 'chats.party.get': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<PartyResponse>('chats.party.get', {
          params: { id: chatId },
        });
        await putRecord('party', chatId, res.party);
        return res.party;
      }
      case 'chats.party.update': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<PartyResponse>('chats.party.put', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await putRecord('party', chatId, res.party);
        return res.party;
      }
      case 'chats.extensions.list': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatExtensionsResponse>('chats.extensions.list', {
          params: { id: chatId },
        });
        const now = Date.now();
        const docs: ExtensionDoc[] = res.records.map((rec: ExtensionRecordView) => ({
          chatId,
          extUid: rec.ext_uid,
          namespace: rec.namespace,
          entry: rec.entry,
          value: rec.value as JsonValue,
          revision: rec.revision,
          createdAt: rec.created_at,
          updatedAt: rec.updated_at,
          storedAt: now,
        }));
        await db.transaction('rw', db.extensions, async () => {
          await db.extensions.filter((doc) => doc.chatId === chatId).delete();
          if (docs.length > 0) await db.extensions.bulkPut(docs);
        });
        await putRecord('chat_extensions', chatId, { definitions: res.definitions });
        return res;
      }
      case 'chats.settings.get': {
        const chatId = reqString(p, 'chatId');
        return requestRoute<ChatSettingsResponse>('chats.settings.get', {
          params: { id: chatId },
        });
      }
      case 'chats.settings.update': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatSettingsResponse>('chats.settings.update', {
          params: { id: chatId },
          body: reqBody(p),
        });
        const chat = await db.chats.get(chatId);
        if (chat) await db.chats.put({ ...chat, settings: res.settings });
        return res.settings;
      }
      case 'chats.context.get': {
        const chatId = reqString(p, 'chatId');
        return requestRoute<PromptContextResponse>('chats.context.get', {
          params: { id: chatId },
        });
      }
      case 'chats.payload.preview': {
        const chatId = reqString(p, 'chatId');
        return requestRoute<PromptPayloadResponse>('chats.payload.preview', {
          params: { id: chatId },
          body: reqBody(p),
        });
      }
      case 'stages.select':
      case 'stages.remove': {
        const chatId = reqString(p, 'chatId');
        const stage = reqString(p, 'stage');
        const routeId = method === 'stages.select' ? 'chats.stages.select' : 'chats.stages.remove';
        const res = await requestRoute<import('../contracts/wire.generated').ChatStageResponse>(routeId, {
          params: { id: chatId, stage },
          body: reqBody(p),
        });
        await applyStageMutation(chatId, res.stage);
        if (res.row) await mirrorSingleRow(res.row, chatId);
        return res.stage;
      }
      case 'stages.flush': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<import('../contracts/wire.generated').ChatStagesResponse>(
          'chats.stages.flush',
          { params: { id: chatId }, body: {} },
        );
        await putRecord('chat_stages', chatId, res.stages);
        return res.stages;
      }
      // Chat lorebooks (records scoped per chat/book; entries load via get).
      case 'chats.lorebooks.list': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatLorebooksResponse>('chats.lorebooks.list', {
          params: { id: chatId },
        });
        await applyChatLorebookList(chatId, res.books);
        return { items: res.books };
      }
      case 'chats.lorebooks.create': {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatLorebookResponse>('chats.lorebooks.create', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await putRecord('chat_lorebook', chatBookKey(chatId, res.book.id), res.book);
        return res.book;
      }
      case 'chats.lorebooks.get': {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<ChatLorebookResponse>('chats.lorebooks.get', {
          params: { id: chatId, bookID: bookId },
        });
        await applyChatLorebookDetail(chatId, res);
        return res;
      }
      case 'chats.lorebooks.update': {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<ChatLorebookResponse>('chats.lorebooks.update', {
          params: { id: chatId, bookID: bookId },
          body: reqBody(p),
        });
        await putRecord('chat_lorebook', chatBookKey(chatId, res.book.id), res.book);
        return res.book;
      }
      case 'chats.lorebooks.delete': {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        let res: unknown;
        try {
          res = await requestRoute('chats.lorebooks.delete', {
            params: { id: chatId, bookID: bookId },
            body: reqBody(p),
          });
        } catch (err) {
          if (!isNotFoundError(err)) throw err;
          await removeChatLorebookLocal(chatId, bookId);
          return {};
        }
        await removeChatLorebookLocal(chatId, bookId);
        return res;
      }
      case 'chats.lorebooks.entries.create': {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<ChatLorebookEntryResponse>(
          'chats.lorebooks.entries.create',
          { params: { id: chatId, bookID: bookId }, body: reqBody(p) },
        );
        await putRecord(
          'chat_lorebook_entry',
          chatEntryRecordId(chatId, bookId, res.entry.id),
          res.entry,
        );
        return res.entry;
      }
      case 'chats.lorebooks.entries.update': {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        const entryId = reqString(p, 'entryId');
        const res = await requestRoute<ChatLorebookEntryResponse>(
          'chats.lorebooks.entries.update',
          { params: { id: chatId, bookID: bookId, entryID: entryId }, body: reqBody(p) },
        );
        await putRecord(
          'chat_lorebook_entry',
          chatEntryRecordId(chatId, bookId, res.entry.id),
          res.entry,
        );
        // Entry spec edits sync chat-scope starred notes server-side; refresh
        // a cached starred list when one exists.
        try {
          await reconcileCachedStarred(chatId);
        } catch {
          // Secondary reconciliation: keep prior starred cache; the entry
          // write above already committed.
        }
        return res.entry;
      }
      case 'chats.lorebooks.entries.delete': {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        const entryId = reqString(p, 'entryId');
        const recordId = chatEntryRecordId(chatId, bookId, entryId);
        let res: unknown;
        try {
          res = await requestRoute('chats.lorebooks.entries.delete', {
            params: { id: chatId, bookID: bookId, entryID: entryId },
            body: reqBody(p),
          });
        } catch (err) {
          if (!isNotFoundError(err)) throw err;
          await removeRecord('chat_lorebook_entry', recordId);
          return {};
        }
        await removeRecord('chat_lorebook_entry', recordId);
        return res;
      }

      // --- Actions / jobs ---------------------------------------------------
      case 'action.submit': {
        const fields = actionFields(p);
        const messageKey =
          optString(p, 'idempotencyKey') ??
          optString(p, 'messageKey') ??
          newId(`action:${fields.envelope.type}`);
        const group =
          optString(p, 'group') ??
          defaultActionGroup(
            fields.routeId,
            fields.routeParams,
            fields.chatId,
            fields.envelope.type,
          );
        return submitActionIntent(ctx, {
          routeId: fields.routeId,
          routeParams: fields.routeParams,
          envelope: fields.envelope,
          messageKey,
          group,
          chatId: fields.chatId,
        });
      }
      case 'action.cancel': {
        const chatId = reqString(p, 'chatId');
        const messageKey =
          optString(p, 'idempotencyKey') ?? `chat:${chatId}:cancel:${newId('cancel')}`;
        return submitActionIntent(ctx, {
          routeId: 'chats.actions.submit',
          routeParams: { id: chatId },
          envelope: { type: 'cancel', payload: {} },
          messageKey,
          group: optString(p, 'group') ?? `chat:${chatId}:cancel`,
          chatId,
        });
      }
      case 'action.stopAndSend': {
        const chatId = reqString(p, 'chatId');
        const sendEnvelope = parseEnvelope(p.send);
        if (sendEnvelope.type === 'cancel') {
          throw new ContractError('params', 'stopAndSend send action cannot be cancel');
        }
        // Cancel runs immediately in its own group (preempts the active turn
        // stream); the successor send queues behind the active turn row.
        const sendGroup = optString(p, 'group') ?? `chat:${chatId}:turn`;
        const cancelGroup = optString(p, 'cancelGroup') ?? `chat:${chatId}:cancel`;
        const cancelKey =
          optString(p, 'cancelIdempotencyKey') ?? `chat:${chatId}:cancel:${newId('cancel')}`;
        const sendKey =
          optString(p, 'sendIdempotencyKey') ?? newId(`action:${sendEnvelope.type}`);
        const path = routePath('chats.actions.submit', { id: chatId });
        const pair = await db.transaction('rw', db.outbox, async () => {
          const cancel = await enqueueIntentWithin({
            messageKey: cancelKey,
            group: cancelGroup,
            intentKind: 'action-stream',
            method: 'POST',
            path,
            actionType: 'cancel',
            payload: {},
            chatId,
          });
          const send = await enqueueIntentWithin({
            messageKey: sendKey,
            group: sendGroup,
            intentKind: 'action-stream',
            method: 'POST',
            path,
            actionType: sendEnvelope.type,
            payload: sendEnvelope.payload,
            chatId,
          });
          return { cancel, send };
        });
        ctx.kickDrain();
        return {
          cancel: {
            outboxSeq: pair.cancel.seq,
            messageKey: pair.cancel.messageKey,
            group: cancelGroup,
            idempotencyKey: cancelKey,
          },
          send: {
            outboxSeq: pair.send.seq,
            messageKey: pair.send.messageKey,
            group: sendGroup,
            idempotencyKey: sendKey,
          },
        };
      }
      case 'jobs.get': {
        const jobId = reqString(p, 'jobId');
        const job = await requestRoute<JobResponse>('jobs.get', { params: { jobID: jobId } });
        await mirrorJob(job);
        return job;
      }
      case 'jobs.attach': {
        const jobId = reqString(p, 'jobId');
        const job = await requestRoute<JobResponse>('jobs.get', { params: { jobID: jobId } });
        const doc = await mirrorJob(job);
        if (isLiveJobState(job.state)) {
          await ctx.attachJob(jobId, doc.chatId);
        }
        return job;
      }

      // --- Records ----------------------------------------------------------
      case 'records.list': {
        const kind = reqString(p, 'kind');
        const query = optRecord(p, 'query');
        const items = await fetchRecordList(kind, query as RequestOptions['query']);
        return { items };
      }
      case 'records.get': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        return fetchRecord(kind, id, optRecord(p, 'params') ? stringRecord(p.params) : {});
      }
      case 'records.create': {
        const kind = reqString(p, 'kind');
        return createRecord(kind, reqBody(p), optRecord(p, 'params') ? stringRecord(p.params) : {});
      }
      case 'records.update': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        return updateRecord(
          kind,
          id,
          reqBody(p),
          optRecord(p, 'params') ? stringRecord(p.params) : {},
        );
      }
      case 'records.delete': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        return deleteRecord(
          kind,
          id,
          p.body,
          optRecord(p, 'params') ? stringRecord(p.params) : {},
        );
      }
      // --- UI state ---------------------------------------------------------
      case 'uiState.read': {
        const scopes = p.scopes;
        const selectors = p.selectors;
        const res = await readUiState({
          scopes: Array.isArray(scopes) ? scopes.map(String) : undefined,
          selectors: Array.isArray(selectors)
            ? (selectors as Array<{ namespace: string; keys?: string[] }>)
            : undefined,
          replace: p.replace === undefined ? true : Boolean(p.replace),
        });
        return res;
      }
      case 'uiState.write': {
        const address: UiStateAddress = {
          namespace: reqString(p, 'namespace'),
          key: reqString(p, 'key'),
          scope: optString(p, 'scope'),
        };
        const op = reqString(p, 'op');
        const schemaVersion = optNumber(p, 'schemaVersion');
        const overwrite = p.overwrite === true ? true : undefined;
        let result;
        if (op === 'patch') {
          if (!isPlainJsonObject(p.patch)) {
            throw new ContractError('params', 'uiState.write patch requires an object "patch"');
          }
          result = await writeUiStatePatch(address, p.patch, {
            schemaVersion,
            overwrite,
          });
        } else if (op === 'value') {
          if (!('value' in p)) {
            throw new ContractError('params', 'uiState.write value requires "value"');
          }
          result = await writeUiStateValue(address, p.value as JsonValue, {
            schemaVersion,
            overwrite,
          });
        } else {
          throw new ContractError('params', `Unknown uiState.write op "${op}"`);
        }
        ctx.kickDrain();
        return result;
      }
      case 'uiState.delete': {
        const namespace = reqString(p, 'namespace');
        const key = optString(p, 'key');
        const scope = optString(p, 'scope');
        const outbox = key
          ? await deleteUiStateRow({ namespace, key, scope })
          : await deleteUiStateNamespace(namespace, scope ?? 'ui');
        ctx.kickDrain();
        return { outbox };
      }

      // --- Providers --------------------------------------------------------
      case 'providers.connections.list':
        return {
          items: await fetchRecordList('connection', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'providers.connections.get':
        return fetchRecord('connection', reqString(p, 'id'));
      case 'providers.connections.create':
        return createRecord('connection', reqBody(p));
      case 'providers.connections.update':
        return updateRecord('connection', reqString(p, 'id'), reqBody(p));
      case 'providers.connections.delete':
        return deleteRecord('connection', reqString(p, 'id'), reqBody(p));
      case 'providers.connections.test': {
        const id = reqString(p, 'id');
        return requestRoute('connections.test', {
          params: { id },
          body: optBody(p) ?? {},
        });
      }
      case 'providers.apis.list':
        return {
          items: await fetchRecordList('api', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'providers.apis.get':
        return fetchRecord('api', reqString(p, 'id'));
      case 'providers.apis.create':
        return createRecord('api', reqBody(p));
      case 'providers.apis.update':
        return updateRecord('api', reqString(p, 'id'), reqBody(p));
      case 'providers.apis.delete':
        return deleteRecord('api', reqString(p, 'id'), reqBody(p));
      case 'providers.apis.test': {
        const id = reqString(p, 'id');
        return requestRoute('apis.test', {
          params: { id },
          body: optBody(p) ?? {},
        });
      }
      case 'providers.apis.connections.list': {
        const apiId = reqString(p, 'apiId');
        return requestRoute<ConnectionsResponse>('apis.connections.list', {
          params: { id: apiId },
        });
      }
      case 'providers.apis.models.list': {
        const apiId = reqString(p, 'apiId');
        const res = await requestRoute<ModelsResponse>('apis.models.list', {
          params: { id: apiId },
        });
        await mirrorSingleton('models', res, apiId);
        return res;
      }
      case 'providers.apis.providers.list': {
        const apiId = reqString(p, 'apiId');
        return requestRoute<ProvidersResponse>('apis.providers.list', {
          params: { id: apiId },
        });
      }
      case 'providers.secrets.list': {
        const res = await requestRoute<SecretsResponse>('secrets.list');
        await replaceRecords(
          'secret',
          res.secrets.map((secret: SecretDTO) => ({ id: secret.name, data: secret })),
        );
        return { items: res.secrets };
      }
      case 'providers.secrets.put': {
        const name = reqString(p, 'name');
        const res = await requestRoute<SecretResponse>('secrets.put', {
          params: { name },
          body: reqBody(p),
        });
        await putRecord('secret', res.secret.name, res.secret);
        return res.secret;
      }
      case 'providers.secrets.delete': {
        const name = reqString(p, 'name');
        const res = await requestRoute('secrets.delete', {
          params: { name },
          body: {},
        });
        await removeRecord('secret', name);
        return res;
      }
      case 'providers.models.lookup': {
        const query = optRecord(p, 'query');
        return requestRoute<LookupResponse>('models.lookup', {
          query: query as RequestOptions['query'],
        });
      }

      // --- Profile / defaults / prompting -----------------------------------
      case 'profile.config.get': {
        const res = await requestRoute<import('../contracts/wire.generated').ProfileConfigResponse>(
          'profile.config.get',
        );
        await mirrorSingleton('profile_config', res);
        return res;
      }
      case 'profile.config.patch': {
        const res = await requestRoute<import('../contracts/wire.generated').ProfileConfigResponse>(
          'profile.config.patch',
          { body: reqBody(p) },
        );
        await mirrorSingleton('profile_config', res);
        return res;
      }
      case 'profile.effective.get': {
        const res = await requestRoute<import('../contracts/wire.generated').ProfileEffectiveResponse>(
          'profile.effective.get',
        );
        await mirrorSingleton('profile_effective', res);
        return res;
      }
      case 'profile.regex.get': {
        const res = await requestRoute<import('../contracts/wire.generated').ProfileRegexResponse>(
          'profile.regex.get',
        );
        await mirrorSingleton('profile_regex', res);
        return res;
      }
      case 'profile.regex.put': {
        const res = await requestRoute<import('../contracts/wire.generated').ProfileRegexResponse>(
          'profile.regex.put',
          { body: reqBody(p) },
        );
        await mirrorSingleton('profile_regex', res);
        return res;
      }
      case 'profile.reset': {
        const res = await requestRoute('profile.reset', { body: reqBody(p) });
        await clearProfileCaches();
        await deleteMeta(META_UI_STATE_CURSOR);
        await ctx.refreshAuth({ forceResync: true });
        return res;
      }
      case 'profile.seeds.apply': {
        const res = await requestRoute('profile.seeds.apply', { body: {} });
        return res;
      }
      case 'profile.seeds.skip': {
        const res = await requestRoute('profile.seeds.skip', { body: {} });
        return res;
      }
      case 'profile.seeds.reimport': {
        const res = await requestRoute<import('../contracts/wire.generated').SeedsReimportResponse>(
          'profile.seeds.reimport',
          { body: reqBody(p) },
        );
        await mirrorSingleton('profile_config', {
          revision: res.revision,
          values: res.values,
        });
        return res;
      }
      case 'defaults.get': {
        const res = await requestRoute<import('../contracts/wire.generated').DefaultsResponse>(
          'defaults.get',
        );
        await mirrorSingleton('defaults', res);
        return res;
      }
      case 'prompting.tokens': {
        return requestRoute<PromptTokensResponse>('prompting.tokens', { body: reqBody(p) });
      }
      case 'scroll.shares': {
        return requestRoute<ShareDraftResponse>('scroll.shares', { body: reqBody(p) });
      }

      // --- Guided -----------------------------------------------------------
      case 'guided.get': {
        const res = await requestRoute<import('../contracts/wire.generated').GuidedCatalogResponse>(
          'guided.get',
        );
        await mirrorSingleton('guided', res);
        return res;
      }
      case 'guided.preview':
        return requestRoute('guided.preview', { body: reqBody(p) });
      case 'guided.card': {
        const payload = reqBody(p);
        const envelope = parseEnvelope({ type: 'card', payload });
        const messageKey = optString(p, 'idempotencyKey') ?? newId('guided:card');
        return submitActionIntent(ctx, {
          routeId: 'guided.actions.submit',
          routeParams: {},
          envelope,
          messageKey,
          group: optString(p, 'group') ?? 'guided:actions',
        });
      }
      case 'guided.cancel': {
        const messageKey = optString(p, 'idempotencyKey') ?? newId('guided:cancel');
        return submitActionIntent(ctx, {
          routeId: 'guided.actions.submit',
          routeParams: {},
          envelope: { type: 'cancel', payload: {} },
          messageKey,
          group: optString(p, 'group') ?? 'guided:cancel',
        });
      }

      // --- Library ----------------------------------------------------------
      case 'library.universes.list':
        return {
          items: await fetchRecordList('universe', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'library.universes.get':
        return fetchRecord('universe', reqString(p, 'id'));
      case 'library.universes.create':
        return createRecord('universe', reqBody(p));
      case 'library.universes.update':
        return updateRecord('universe', reqString(p, 'id'), reqBody(p));
      case 'library.universes.delete':
        return deleteRecord('universe', reqString(p, 'id'), reqBody(p));
      case 'library.universes.media.list': {
        const id = reqString(p, 'id');
        const res = await requestRoute<EntityMediaListResponse>('universes.media.list', {
          params: { id },
        });
        return res.assets;
      }
      case 'library.characters.list':
        return {
          items: await fetchRecordList('character', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'library.characters.get':
        return fetchRecord('character', reqString(p, 'id'));
      case 'library.characters.create':
        return createRecord('character', reqBody(p));
      case 'library.characters.update':
        return updateRecord('character', reqString(p, 'id'), reqBody(p));
      case 'library.characters.delete':
        return deleteRecord('character', reqString(p, 'id'), reqBody(p));
      case 'library.characters.media.list': {
        const id = reqString(p, 'id');
        const res = await requestRoute<EntityMediaListResponse>('characters.media.list', {
          params: { id },
        });
        return res.assets;
      }
      case 'library.lorebooks.list':
        return {
          items: await fetchRecordList('lorebook', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'library.lorebooks.get': {
        const id = reqString(p, 'id');
        const res = await fetchRecord<LorebookDetailResponse>('lorebook', id);
        if (res && Array.isArray(res.entries)) {
          await putRecords(
            'lorebook_entry',
            res.entries.map((entry) => ({ id: entry.id, data: entry })),
          );
        }
        return res;
      }
      case 'library.lorebooks.create':
        return createRecord('lorebook', reqBody(p));
      case 'library.lorebooks.update':
        return updateRecord('lorebook', reqString(p, 'id'), reqBody(p));
      case 'library.lorebooks.delete':
        return deleteRecord('lorebook', reqString(p, 'id'), reqBody(p));
      case 'library.lorebooks.entries.list': {
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<LorebookEntriesResponse>('lorebooks.entries.list', {
          params: { id: bookId },
        });
        const ids = new Set(res.entries.map((entry) => entry.id));
        const existing = await listRecordDocs<EntryRecord>('lorebook_entry');
        for (const doc of existing) {
          const entry = doc.data;
          if (entry && entry.book_id === bookId && !ids.has(doc.id)) {
            await removeRecord('lorebook_entry', doc.id);
          }
        }
        await putRecords(
          'lorebook_entry',
          res.entries.map((entry) => ({ id: entry.id, data: entry })),
        );
        return { items: res.entries };
      }
      case 'library.lorebooks.entries.create': {
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<LorebookEntryResponse>('lorebooks.entries.create', {
          params: { id: bookId },
          body: reqBody(p),
        });
        await putRecord('lorebook_entry', res.entry.id, res.entry);
        return res.entry;
      }
      case 'library.lorebooks.entries.update': {
        const bookId = reqString(p, 'bookId');
        const entryId = reqString(p, 'entryId');
        const res = await requestRoute<LorebookEntryResponse>('lorebooks.entries.update', {
          params: { id: bookId, entryId },
          body: reqBody(p),
        });
        await putRecord('lorebook_entry', res.entry.id, res.entry);
        return res.entry;
      }
      case 'library.lorebooks.entries.reorder': {
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<LorebookEntriesResponse>('lorebooks.entries.reorder', {
          params: { id: bookId },
          body: reqBody(p),
        });
        await putRecords(
          'lorebook_entry',
          res.entries.map((entry) => ({ id: entry.id, data: entry })),
        );
        return { items: res.entries };
      }
      case 'library.lorebooks.entries.delete': {
        const bookId = reqString(p, 'bookId');
        const entryId = reqString(p, 'entryId');
        const res = await requestRoute('lorebooks.entries.delete', {
          params: { id: bookId, entryId },
          body: reqBody(p),
        });
        await removeRecord('lorebook_entry', entryId);
        return res;
      }
      case 'library.promptbook.list':
        return {
          items: await fetchRecordList('promptbook', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'library.promptbook.get':
        return fetchRecord('promptbook', reqString(p, 'id'));
      case 'library.promptbook.create':
        return createRecord('promptbook', reqBody(p));
      case 'library.promptbook.update':
        return updateRecord('promptbook', reqString(p, 'id'), reqBody(p));
      case 'library.promptbook.delete':
        return deleteRecord('promptbook', reqString(p, 'id'), reqBody(p));
      case 'library.quickReplies.list':
        return {
          items: await fetchRecordList('quick_reply', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'library.quickReplies.get':
        return fetchRecord('quick_reply', reqString(p, 'id'));
      case 'library.quickReplies.create':
        return createRecord('quick_reply', reqBody(p));
      case 'library.quickReplies.update':
        return updateRecord('quick_reply', reqString(p, 'id'), reqBody(p));
      case 'library.quickReplies.delete':
        return deleteRecord('quick_reply', reqString(p, 'id'), reqBody(p));
      case 'library.quickReplies.reorder': {
        const res = await requestRoute<import('../contracts/wire.generated').QuickRepliesResponse>(
          'quickReplies.reorder',
          { body: reqBody(p) },
        );
        await replaceRecords(
          'quick_reply',
          res.entries.map((entry) => ({ id: entry.id, data: entry })),
        );
        return { items: res.entries };
      }
      case 'library.templates.list':
        return requestRoute<TemplatesResponse>('library.templates.list');
      case 'library.sillyTavern.preview':
      case 'library.sillyTavern.import': {
        const data = p.data;
        if (
          !(data instanceof ArrayBuffer) &&
          !ArrayBuffer.isView(data) &&
          typeof data !== 'string'
        ) {
          throw new ContractError('params', `${method} requires binary data`);
        }
        const query: Record<string, string> = {};
        for (const key of ['mode', 'lorebook', 'name']) {
          const value = optString(p, key);
          if (value !== undefined && value !== '') query[key] = value;
        }
        return requestWithRawBody<SillyTavernPreviewResponse | SillyTavernImportResponse>(method, {
          query: Object.keys(query).length > 0 ? query : undefined,
          body: data as BodyInit,
          contentType: optString(p, 'contentType'),
        });
      }
      case 'library.templates.import':
        return requestRoute<TemplatesImportResponse>('library.templates.import', {
          body: reqBody(p),
        });
      case 'library.bundles.import':
        return requestRoute<BundleImportResponse>('bundles.import', { body: reqBody(p) });
      case 'library.bundles.export': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        return requestRoute<JSONBundle>('bundles.export', { params: { kind, id } });
      }
      case 'library.bundles.exportArchive': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const response = await requestRaw('bundles.archive.export', { params: { kind, id } });
        const bytes = await response.arrayBuffer();
        return { bytes, contentType: response.headers.get('content-type') ?? 'application/zstd' };
      }
      case 'library.bundles.importArchive': {
        const mode = optString(p, 'mode');
        const data = p.data;
        if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data) && typeof data !== 'string') {
          throw new ContractError('params', 'library.bundles.importArchive requires binary data');
        }
        return requestWithRawBody<BundleImportResponse>('bundles.importArchive', {
          query: mode ? { mode } : undefined,
          body: data as BodyInit,
          contentType: optString(p, 'contentType') ?? 'application/zstd',
        });
      }
      case 'library.shared.list': {
        const root = optString(p, 'root');
        const scope = root ?? 'public';
        const res = await requestRoute<SharedFilesResponse>('shared.files.list', {
          query: root ? { root } : undefined,
        });
        await replaceScopedRecords(
          'shared',
          `${scope}:`,
          res.files.map((file) => ({ id: `${scope}:${file.name}`, data: file })),
        );
        return { items: res.files };
      }
      case 'library.shared.download': {
        const name = reqString(p, 'name');
        const root = optString(p, 'root');
        const response = await requestRaw('shared.files.download', {
          params: { name },
          query: root ? { root } : undefined,
        });
        const bytes = await response.arrayBuffer();
        return {
          bytes,
          contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        };
      }

      // --- Entity media -----------------------------------------------------
      case 'media.upload': {
        const kind = reqString(p, 'kind');
        if (kind !== 'characters' && kind !== 'universes') {
          throw new ContractError('params', `Unknown media entity kind "${kind}"`);
        }
        const id = reqString(p, 'id');
        const bytes = p.bytes;
        if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes) && !(typeof Blob !== 'undefined' && bytes instanceof Blob)) {
          throw new ContractError('params', 'media.upload requires file bytes');
        }
        const tags = Array.isArray(p.tags) ? p.tags.map(String) : undefined;
        const note = optString(p, 'note');
        if (p.raw === true) {
          return uploadEntityMediaRaw(kind, id, {
            data: bytes as Blob | ArrayBuffer | Uint8Array,
            contentType: optString(p, 'contentType'),
            tags,
            note,
          });
        }
        const mime = optString(p, 'mime') ?? 'application/octet-stream';
        const blob =
          typeof Blob !== 'undefined' && bytes instanceof Blob
            ? bytes
            : new Blob([bytes as BlobPart], { type: mime });
        const fieldRaw = optString(p, 'field');
        const field = fieldRaw === 'image' ? 'image' : 'file';
        return uploadEntityMedia(kind, id, {
          file: blob,
          filename: optString(p, 'filename') ?? 'image',
          tags,
          note,
          field,
        });
      }
      case 'media.update': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const assetId = reqString(p, 'assetId');
        return requestRoute<EntityMediaAssetResponse>(`${kind}.media.update`, {
          params: { id, assetID: assetId },
          body: reqBody(p),
        });
      }
      case 'media.delete': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const assetId = reqString(p, 'assetId');
        return requestRoute(`${kind}.media.delete`, {
          params: { id, assetID: assetId },
          body: reqBody(p),
        });
      }
      case 'media.bytes': {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const assetId = reqString(p, 'assetId');
        const response = await requestRaw(`${kind}.media.bytes`, {
          params: { id, assetID: assetId },
        });
        const bytes = await response.arrayBuffer();
        return {
          bytes,
          contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        };
      }

      // --- Admin ------------------------------------------------------------
      case 'admin.accounts.list': {
        const res = await requestRoute<import('../contracts/wire.generated').AccountsResponse>(
          'admin.accounts.list',
        );
        await replaceRecords(
          'account',
          res.accounts.map((account: Account) => ({ id: account.id, data: account })),
        );
        return { items: res.accounts };
      }
      case 'admin.accounts.create': {
        const res = await requestRoute<AccountResponse>('admin.accounts.create', {
          body: reqBody(p),
        });
        await putRecord('account', res.account.id, res.account);
        // Derived auth flags/user count and the actor's password can change in
        // the same transaction (actor_password); refresh the worker status.
        await ctx.refreshAuth();
        return res.account;
      }
      case 'admin.accounts.update': {
        const id = reqString(p, 'id');
        const res = await requestRoute<AccountResponse>('admin.accounts.update', {
          params: { id },
          body: reqBody(p),
        });
        await putRecord('account', res.account.id, res.account);
        await ctx.refreshAuth();
        return res.account;
      }
      case 'admin.accounts.delete': {
        const id = reqString(p, 'id');
        const res = await requestRoute('admin.accounts.delete', {
          params: { id },
          body: reqBody(p),
        });
        await removeRecord('account', id);
        await ctx.refreshAuth();
        return res;
      }
      case 'admin.accounts.invite': {
        const id = reqString(p, 'id');
        return requestRoute<InvitationResponse>('admin.accounts.invitations.create', {
          params: { id },
          body: {},
        });
      }
      case 'admin.audit.list': {
        const res = await requestRoute<AdminAuditResponse>('admin.audit.list', {
          query: optRecord(p, 'query') as RequestOptions['query'],
        });
        await putRecord('admin_audit', SINGLETON_RECORD_ID, { items: res.events });
        return { items: res.events };
      }
      case 'admin.systemConfig.get': {
        const res = await requestRoute<import('../contracts/wire.generated').SystemConfigResponse>(
          'admin.systemConfig.get',
        );
        await mirrorSingleton('system_config', res);
        return res;
      }
      case 'admin.systemConfig.update': {
        const res = await requestRoute<import('../contracts/wire.generated').SystemConfigPatchResponse>(
          'admin.systemConfig.update',
          { body: reqBody(p) },
        );
        await mirrorSingleton('system_config', res);
        return res;
      }
      case 'admin.status.get':
        return requestRoute('admin.status.get');
      case 'admin.restart':
        return requestRoute('admin.restart', { body: {} });
      case 'admin.relisten':
        return requestRoute('admin.relisten', { body: {} });
      case 'admin.sessions.kickAll':
        return requestRoute('admin.sessions.kickAll', { body: {} });
      case 'admin.keys.rotate':
        return requestRoute('admin.keys.rotate', { body: {} });
      case 'admin.companion.control': {
        const action = reqString(p, 'action');
        return requestRoute('admin.companion.control', {
          params: { action },
          body: {},
        });
      }
      case 'admin.backups.list':
        return {
          items: await fetchRecordList('backup', optRecord(p, 'query') as RequestOptions['query']),
        };
      case 'admin.backups.get': {
        const name = reqString(p, 'id');
        const res = await fetchRecord<import('../contracts/wire.generated').BackupDetailResponse>(
          'backup',
          name,
        );
        await putRecord('backup_detail', name, res);
        return res;
      }
      case 'admin.backups.create':
        return createRecord('backup', {});
      case 'admin.backups.delete': {
        const name = reqString(p, 'id');
        const res = await deleteRecord('backup', name);
        await removeRecord('backup_detail', name);
        return res;
      }
      case 'admin.backups.restore': {
        const name = reqString(p, 'id');
        const res = await requestRoute<import('../contracts/wire.generated').RestoreStagedResponse>(
          'admin.backups.restore',
          {
            params: { name },
            body: {},
          },
        );
        await putRecord('backup_restore', SINGLETON_RECORD_ID, {
          pending: true,
          restore: res.pending,
        });
        return res;
      }
      case 'admin.backups.pending.get': {
        const res = await requestRoute<import('../contracts/wire.generated').PendingBackupResponse>(
          'admin.backups.pending.get',
        );
        await putRecord('backup_restore', SINGLETON_RECORD_ID, res);
        return res;
      }

      default:
        throw new ContractError('route', `Unknown RPC method "${method}"`);
    }
  };
}

export async function deleteOutboxRow(row: { seq?: number }): Promise<void> {
  if (row.seq !== undefined) await db.outbox.delete(row.seq);
}
