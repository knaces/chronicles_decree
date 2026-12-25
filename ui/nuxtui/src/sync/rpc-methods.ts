import { ActionRequestStrictSchema, ChatSchema } from '../contracts/wire.generated';
import type {
  Account,
  AccountResponse,
  AccountSessionsResponse,
  AdminAuditResponse,
  BundleImportResponse,
  ChatExpressionsResponse,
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
  ConnectionDTO,
  DefaultsResponse,
  EntityMediaAssetResponse,
  EntityMediaListResponse,
  EntryRecord,
  ExtensionRecordView,
  InvitationResponse,
  JSONBundle,
  LorebookDetailResponse,
  LorebookEntriesResponse,
  LorebookEntryResponse,
  ModelsResponse,
  PartyResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexResponse,
  PromptContextResponse,
  PromptPayloadResponse,
  PromptTokensResponse,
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
import { LIBRARY_ENTITY_KINDS } from '../shared/entity-kinds';
import { prefixedId } from '../shared/ids';
import { isPlainJsonObject } from '../shared/json';
import {
  ApiError,
  ContractError,
  requestRaw,
  requestRoute,
  requestWithRawBody,
  uploadEntityMedia,
  uploadEntityMediaBulk,
  uploadEntityMediaRaw,
} from './transport';
import type { RequestOptions } from './transport';
import { META_ACCOUNT, db, deleteMeta } from './db';
import type { ExtensionDoc, ImageDoc } from './db';
import {
  applyChatList,
  loadOlderImages,
  loadOlderRows,
  removeChatLocal,
  resetLocalMirror,
  upsertChatInfo,
} from './resync';
import {
  createRecord,
  deleteRecord,
  fetchRecord,
  fetchRecordList,
  setFavorite,
  duplicateRecord,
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
import { readUiState } from './ui-state';
import { enqueueIntent, enqueueIntentWithin, enqueueStopIntent } from './outbox';
import { RPC_METHOD_IDS, type RpcMethodId } from './rpc-contract';
import type { SyncStatus } from './worker-rpc';

export interface WorkerContext {
  /** Wait for the boot handshake to settle; returns current status. */
  ready(): Promise<SyncStatus>;
  getStatus(): SyncStatus;
  /**
   * Single-flight auth status/account handshake that aligns feed/jobs/caches;
   * concurrent callers await the final status and refresh errors reject callers
   * after being recorded in status.error.
   */
  refreshAuth(opts?: { forceResync?: boolean }): Promise<void>;
  /** Schedule an outbox drain pass. */
  kickDrain(): void;
  /** Resync chat state and attach its running jobs. */
  openChat(chatId: string): Promise<ChatStateResponse>;
  /** Attach a background job stream (deduped per job id). */
  attachJob(jobId: string, chatId?: string | null): Promise<void>;
  /**
   * Stop worker-owned job tasks/streams for a chat being deleted and await
   * their settlement before local chat cleanup runs.
   */
  onChatDeleted(chatId: string): Promise<void>;
  /** Announce a deleted chat to every peer UI port after cleanup attempts. */
  notifyChatDeleted(chatId: string): void;
  /** Record a failed follow-up (cleanup, mirror re-read) without rejecting the RPC. */
  reportCleanupError(error: unknown): Promise<void> | void;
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

/** Chat settings whose change rewrites or appends a greeting row on the server. */
const GREETING_SETTING_KEYS = new Set(['greetings', 'greeting_index', 'universe_id', 'scenario']);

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

/** Fetch one singleton document into the mirror. */
async function readSingleton<T>(kind: string, routeId: string): Promise<T> {
  const res = await requestRoute<T>(routeId);
  await mirrorSingleton(kind, res);
  return res;
}

async function readSecrets(): Promise<SecretDTO[]> {
  const res = await requestRoute<SecretsResponse>('secrets.list');
  await replaceRecords(
    'secret',
    res.secrets.map((secret) => ({ id: secret.name, data: secret })),
  );
  return res.secrets;
}

const readConfig = () => readSingleton<ProfileConfigResponse>('profile_config', 'profile.config.get');
const readEffective = () =>
  readSingleton<ProfileEffectiveResponse>('profile_effective', 'profile.effective.get');
const readRegex = () => readSingleton<ProfileRegexResponse>('profile_regex', 'profile.regex.get');
const readDefaults = () => readSingleton<DefaultsResponse>('defaults', 'defaults.get');
/** Connections carry a cache identity derived from their API and its secret. */
const readConnections = () => fetchRecordList<ConnectionDTO>('connection');

/**
 * Re-read documents that a mutation changed on the server besides its own
 * response. The mutation already succeeded, so a failed read is only recorded.
 */
async function rereadMirror(
  ctx: WorkerContext,
  ...reads: Array<() => Promise<unknown>>
): Promise<void> {
  for (const result of await Promise.allSettled(reads.map((read) => read()))) {
    if (result.status === 'rejected') await ctx.reportCleanupError(result.reason);
  }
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
  // An owner's cancel never waits behind the generation it cancels.
  const lane = actionType === 'cancel' ? 'cancel' : 'actions';
  if (routeId === 'characters.actions.submit') {
    return `character:${String(routeParams.id ?? 'unknown')}:${lane}`;
  }
  if (routeId === 'universes.actions.submit') {
    return `universe:${String(routeParams.id ?? 'unknown')}:${lane}`;
  }
  return `actions:${routeId}`;
}

interface ParsedActionEnvelope {
  type: string;
  payload: JsonObject;
}

function cancelPayload(actionId: string | undefined): JsonObject {
  return actionId ? { action_id: actionId } : {};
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

async function mirrorSingleRow(row: ChatRow, chatId: string): Promise<ChatRow> {
  await db.rows.put({ ...row, chatId });
  return row;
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

/** Adopt the server's conflict `current` chat summary into the mirror when present. */
async function adoptChatConflictCurrent(chatId: string, error: unknown): Promise<void> {
  if (!(error instanceof ApiError) || error.status !== 409 || error.current === undefined) return;
  const parsed = ChatSchema.safeParse(error.current);
  if (!parsed.success || parsed.data.id !== chatId) return;
  try {
    await upsertChatInfo(parsed.data);
  } catch {
    // Secondary conflict recovery: keep the original error authoritative.
  }
}

/**
 * Idempotent local cleanup after the server chat delete succeeded (or 404):
 * every step is isolated so one failure never skips remaining cleanup or
 * rejects the RPC after server success; failures surface via status error.
 */
async function runChatDeleteCleanup(ctx: WorkerContext, chatId: string): Promise<void> {
  const failures: unknown[] = [];
  try {
    await ctx.onChatDeleted(chatId);
  } catch (err) {
    failures.push(err);
  }
  try {
    await removeChatLocal(chatId);
  } catch (err) {
    failures.push(err);
  }
  for (const failure of failures) {
    try {
      await ctx.reportCleanupError(failure);
    } catch {
      // Reporting is best-effort; the server deletion already succeeded.
    }
  }
  try {
    ctx.notifyChatDeleted(chatId);
  } catch {
    // Peer notification is best-effort; alive peers also observe Dexie removal.
  }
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

async function applyVariantRoute(
  routeId: 'chats.rows.variants.select' | 'chats.rows.variants.remove',
  p: Params,
): Promise<ChatRow> {
  const chatId = reqString(p, 'chatId');
  const res = await requestRoute<ChatRowResponse>(routeId, {
    params: { id: chatId, rowID: reqString(p, 'rowId') },
    body: reqBody(p),
  });
  return mirrorSingleRow(res.row, chatId);
}

async function applySillyTavernRoute(
  routeId: 'library.sillyTavern.preview' | 'library.sillyTavern.import',
  p: Params,
): Promise<SillyTavernPreviewResponse | SillyTavernImportResponse> {
  const data = p.data;
  if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data) && typeof data !== 'string') {
    throw new ContractError('params', `${routeId} requires binary data`);
  }
  const query: Record<string, string> = {};
  for (const key of ['mode', 'lorebook', 'name']) {
    const value = optString(p, key);
    if (value !== undefined && value !== '') query[key] = value;
  }
  return requestWithRawBody<SillyTavernPreviewResponse | SillyTavernImportResponse>(routeId, {
    query: Object.keys(query).length > 0 ? query : undefined,
    body: data as BodyInit,
    contentType: optString(p, 'contentType'),
  });
}

// --- Dispatcher -------------------------------------------------------------

export type RpcHandler = (params: Params, ctx: WorkerContext) => Promise<unknown>;

const rpcMethodHandlers = {
      'boot.status': async (p, ctx) => {
        return ctx.ready();
      },
      'health.ping': async (p, ctx) => {
        return requestRoute('health.get');
      },
      'auth.status': async (p, ctx) => {
        await ctx.refreshAuth();
        return ctx.getStatus().authStatus;
      },
      'auth.login': async (p, ctx) => {
        const session = await requestRoute<SessionResponse>('auth.login', { body: reqBody(p) });
        await ctx.refreshAuth();
        return session;
      },
      'auth.logout': async (p, ctx) => {
        const res = await requestRoute('auth.logout', { body: {} });
        await resetLocalMirror();
        await deleteMeta(META_ACCOUNT);
        await ctx.refreshAuth();
        return res;
      },
      'auth.setup': async (p, ctx) => {
        const session = await requestRoute<SessionResponse>('auth.setup', { body: reqBody(p) });
        await ctx.refreshAuth();
        return session;
      },
      'auth.inviteAccept': async (p, ctx) => {
        const session = await requestRoute<SessionResponse>('invitations.accept', {
          body: reqBody(p),
        });
        await ctx.refreshAuth();
        return session;
      },
      'auth.stepUp': async (p, ctx) => {
        const res = await requestRoute<StepUpResponse>('auth.stepUp', { body: reqBody(p) });
        if (res.step_up === true) await ctx.refreshAuth();
        return res;
      },
      'account.get': async (p, ctx) => {
        const res = await requestRoute<AccountResponse>('account.get');
        await putRecord('account', res.account.id, res.account);
        return res.account;
      },
      'account.profile.update': async (p) => {
        const res = await requestRoute<AccountResponse>('account.profile.update', {
          body: reqBody(p),
        });
        await putRecord('account', res.account.id, res.account);
        return res.account;
      },
      'account.password.change': async (p, ctx) => {
        const res = await requestRoute('account.password.change', { body: reqBody(p) });
        await ctx.refreshAuth();
        return res;
      },
      'account.password.clear': async (p, ctx) => {
        const res = await requestRoute('account.password.clear', { body: reqBody(p) });
        await ctx.refreshAuth();
        return res;
      },
      'account.sessions.list': async (p, ctx) => {
        const res = await requestRoute<AccountSessionsResponse>('account.sessions.list');
        await replaceRecords(
          'session',
          res.sessions.map((session) => ({ id: session.id, data: session })),
        );
        return res;
      },
      'account.sessions.revoke': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute<{ revoked: AccountSessionsResponse['sessions'][number] }>(
          'account.sessions.revoke',
          { params: { id }, body: {} },
        );
        await removeRecord('session', id);
        if (res.revoked.current) await ctx.refreshAuth();
        return res;
      },
      'account.sessions.revokeOthers': async (p, ctx) => {
        return requestRoute('account.sessions.revokeOthers', { body: {} });
      },
      'chats.list': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').ChatListResponse>(
          'chats.list',
        );
        await applyChatList(res.chats);
        return res;
      },
      'chats.create': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.create',
          { body: reqBody(p) },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      },
      'chats.get': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.get',
          { params: { id } },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      },
      'chats.update': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.update',
          { params: { id }, body: reqBody(p) },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      },
      'chats.delete': async (p, ctx) => {
        const id = reqString(p, 'id');
        let res: unknown = {};
        try {
          res = await requestRoute('chats.delete', { params: { id }, body: reqBody(p) });
        } catch (err) {
          if (!isNotFoundError(err)) {
            await adoptChatConflictCurrent(id, err);
            throw err;
          }
          // Server chat already gone: cleanup is still required and idempotent.
          res = {};
        }
        await runChatDeleteCleanup(ctx, id);
        return res;
      },
      'chats.open': async (p, ctx) => {
        return ctx.openChat(reqString(p, 'id'));
      },
      'resync.chat': async (p, ctx) => {
        return ctx.openChat(reqString(p, 'chatId'));
      },
      'chats.loadOlderRows': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return loadOlderRows(chatId, optNumber(p, 'beforePosition'), optNumber(p, 'limit'));
      },
      'chats.loadOlderImages': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return loadOlderImages(chatId, optNumber(p, 'beforePosition'), optNumber(p, 'limit'));
      },
      'images.update': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageResponse>('chats.images.update', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        return mirrorSingleImage(res, chatId);
      },
      'images.move': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageResponse>('chats.images.move', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        return mirrorSingleImage(res, chatId);
      },
      'images.anchor': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageResponse>('chats.images.anchor', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        return mirrorSingleImage(res, chatId);
      },
      'images.delete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute('chats.images.delete', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        await db.images.delete([chatId, imageId]);
        return res;
      },
      'images.groupDelete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const res = await requestRoute<ChatImageGroupDeleteResponse>('chats.images.groupDelete', {
          params: { id: chatId, imageID: imageId },
          body: reqBody(p),
        });
        const keys: Array<[string, string]> = res.deleted_ids.map((id) => [chatId, id]);
        if (keys.length > 0) await db.images.bulkDelete(keys);
        return res;
      },
      'rows.update': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const rowId = reqString(p, 'rowId');
        const res = await requestRoute<ChatRowResponse>('chats.rows.update', {
          params: { id: chatId, rowID: rowId },
          body: reqBody(p),
        });
        return mirrorSingleRow(res.row, chatId);
      },
      'rows.delete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const rowId = reqString(p, 'rowId');
        const res = await requestRoute('chats.rows.delete', {
          params: { id: chatId, rowID: rowId },
          body: reqBody(p),
        });
        await ctx.openChat(chatId);
        return res;
      },
      'rows.deleteRange': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute('chats.rows.deleteRange', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await ctx.openChat(chatId);
        return res;
      },
      'rows.move': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const rowId = reqString(p, 'rowId');
        const res = await requestRoute<ChatRowResponse>('chats.rows.move', {
          params: { id: chatId, rowID: rowId },
          body: reqBody(p),
        });
        return mirrorSingleRow(res.row, chatId);
      },
      'rows.variants.select': async (p) => applyVariantRoute('chats.rows.variants.select', p),
      'rows.variants.remove': async (p) => applyVariantRoute('chats.rows.variants.remove', p),
      'chats.branch': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<import('../contracts/wire.generated').ChatResponse>(
          'chats.branch',
          { params: { id: chatId }, body: reqBody(p) },
        );
        await upsertChatInfo(res.chat);
        return res.chat;
      },
      'chats.search': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return requestRoute<ChatSearchResponse>('chats.search', {
          params: { id: chatId },
          query: optRecord(p, 'query') as RequestOptions['query'],
        });
      },
      'search.global': async (p, ctx) => {
        return requestRoute<ChatSearchResponse>('search.global', {
          query: optRecord(p, 'query') as RequestOptions['query'],
        });
      },
      // Ephemeral presence intent: direct fire-and-forget POST (204), never
      // outbox -- a replayed stale intent would falsely claim user activity.
      'chats.cacheIntent': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return requestRoute('chats.cacheIntent', {
          params: { id: chatId },
          body: reqBody(p),
        });
      },
      // Browser compression lease protocol: thin validated-RPC delegations to
      // the session claim/write/release routes (no outbox, no mirror writes).
      'compression.claim': async (p, ctx) => {
        return requestRoute('compression.claim', { body: reqBody(p) });
      },
      'compression.write': async (p, ctx) => {
        return requestRoute('compression.write', { body: reqBody(p) });
      },
      'compression.preview': async (p, ctx) => {
        return requestRoute('compression.preview', { body: reqBody(p) });
      },
      'compression.release': async (p, ctx) => {
        return requestRoute('compression.release', { body: reqBody(p) });
      },
      'chats.commands.run': async (p, ctx) => {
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
      },
      'chats.starred.list': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<StarredListResponse>('chats.starred.list', {
          params: { id: chatId },
        });
        await putRecord('starred', chatId, res);
        return res;
      },
      'chats.starred.create': async (p, ctx) => {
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
      },
      'chats.starred.update': async (p, ctx) => {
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
      },
      'chats.starred.delete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const noteId = reqString(p, 'noteId');
        const res = await requestRoute('chats.starred.delete', {
          params: { id: chatId, noteID: noteId },
          body: reqBody(p),
        });
        await removeCachedStarredNote(chatId, noteId);
        return res;
      },
      'chats.starred.reorder': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<StarredListResponse>('chats.starred.reorder', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await putRecord('starred', chatId, res);
        return res;
      },
      'chats.expressions.list': async (p) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatExpressionsResponse>('chats.expressions.list', {
          params: { id: chatId },
        });
        await putRecord('chat_expressions', chatId, res);
        return res;
      },
      'chats.party.get': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<PartyResponse>('chats.party.get', {
          params: { id: chatId },
        });
        await putRecord('party', chatId, res.party);
        return res.party;
      },
      'chats.party.update': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<PartyResponse>('chats.party.put', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await putRecord('party', chatId, res.party);
        // The server renames an opening greeting that is still the only row.
        if ((await db.rows.where({ chatId }).count()) <= 1) await ctx.openChat(chatId);
        return res.party;
      },
      'chats.extensions.list': async (p, ctx) => {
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
      },
      'chats.settings.update': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const body = reqBody(p) as { patch?: Record<string, unknown>; clear?: string[] };
        const res = await requestRoute<ChatSettingsResponse>('chats.settings.update', {
          params: { id: chatId },
          body,
        });
        const chat = await db.chats.get(chatId);
        if (chat) await db.chats.put({ ...chat, settings: res.settings });
        // These settings rewrite or append a greeting row server-side.
        const keys = [...Object.keys(body.patch ?? {}), ...(body.clear ?? [])];
        if (keys.some((key) => GREETING_SETTING_KEYS.has(key))) await ctx.openChat(chatId);
        return res.settings;
      },
      'chats.context.get': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return requestRoute<PromptContextResponse>('chats.context.get', {
          params: { id: chatId },
        });
      },
      'chats.usage.get': async (p) =>
        requestRoute<import('../contracts/wire.generated').UsageOverview>('chats.usage.get', {
          params: { id: reqString(p, 'chatId') },
        }),
      'chats.usage.call': async (p) =>
        requestRoute<import('../contracts/wire.generated').UsageDetail>('chats.usage.call', {
          params: { id: reqString(p, 'chatId'), call: reqString(p, 'callId') },
        }),
      'publicLinks.list': async () =>
        requestRoute<import('../contracts/wire.generated').PublicLinksResponse>('publicLinks.list'),
      'publicLinks.create': async (p) =>
        requestRoute<import('../contracts/wire.generated').PublicLinkCreatedResponse>(
          'publicLinks.create',
          { body: reqBody(p) },
        ),
      'publicLinks.revoke': async (p) =>
        requestRoute('publicLinks.revoke', { params: { id: reqString(p, 'id') } }),
      'usage.other': async () =>
        requestRoute<import('../contracts/wire.generated').UsageOverview>('usage.other'),
      'usage.otherCall': async (p) =>
        requestRoute<import('../contracts/wire.generated').UsageDetail>('usage.other.call', {
          params: { call: reqString(p, 'callId') },
        }),
      'usage.summary': async () =>
        requestRoute<import('../contracts/wire.generated').UsageSummaryResponse>('usage.summary'),
      'chats.payload.preview': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return requestRoute<PromptPayloadResponse>('chats.payload.preview', {
          params: { id: chatId },
          body: reqBody(p),
        });
      },
      'chats.lorebooks.list': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatLorebooksResponse>('chats.lorebooks.list', {
          params: { id: chatId },
        });
        await applyChatLorebookList(chatId, res.books);
        return { items: res.books };
      },
      'chats.lorebooks.create': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatLorebookResponse>('chats.lorebooks.create', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await putRecord('chat_lorebook', chatBookKey(chatId, res.book.id), res.book);
        return res.book;
      },
      'chats.lorebooks.export': async (p) => {
        return requestRoute('chats.lorebooks.export', {
          params: { id: reqString(p, 'chatId'), bookID: reqString(p, 'bookId') },
        });
      },
      'chats.lorebooks.get': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<ChatLorebookResponse>('chats.lorebooks.get', {
          params: { id: chatId, bookID: bookId },
        });
        await applyChatLorebookDetail(chatId, res);
        return res;
      },
      'chats.lorebooks.update': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<ChatLorebookResponse>('chats.lorebooks.update', {
          params: { id: chatId, bookID: bookId },
          body: reqBody(p),
        });
        await putRecord('chat_lorebook', chatBookKey(chatId, res.book.id), res.book);
        return res.book;
      },
      'chats.lorebooks.delete': async (p, ctx) => {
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
      },
      'chats.lorebooks.entries.create': async (p, ctx) => {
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
      },
      'chats.lorebooks.entries.update': async (p, ctx) => {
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
      },
      'chats.lorebooks.entries.delete': async (p, ctx) => {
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
      },
      'action.submit': async (p, ctx) => {
        const fields = actionFields(p);
        const messageKey =
          optString(p, 'idempotencyKey') ??
          optString(p, 'messageKey') ??
          prefixedId(`action:${fields.envelope.type}`);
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
      },
      'action.cancel': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const messageKey =
          optString(p, 'idempotencyKey') ?? `chat:${chatId}:cancel:${prefixedId('cancel')}`;
        const group = optString(p, 'group') ?? `chat:${chatId}:cancel`;
        const row = await enqueueStopIntent({
          chatId,
          cancel: {
            messageKey,
            group,
            intentKind: 'action-stream',
            method: 'POST',
            path: routePath('chats.actions.submit', { id: chatId }),
            actionType: 'cancel',
            payload: cancelPayload(optString(p, 'actionId')),
            chatId,
          },
        });
        ctx.kickDrain();
        return { outboxSeq: row?.seq, messageKey, group, idempotencyKey: messageKey };
      },
      'action.stopAndSend': async (p, ctx) => {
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
          optString(p, 'cancelIdempotencyKey') ?? `chat:${chatId}:cancel:${prefixedId('cancel')}`;
        const sendKey =
          optString(p, 'sendIdempotencyKey') ?? prefixedId(`action:${sendEnvelope.type}`);
        const path = routePath('chats.actions.submit', { id: chatId });
        const pair = await db.transaction('rw', db.outbox, async () => {
          const cancel = await enqueueIntentWithin({
            messageKey: cancelKey,
            group: cancelGroup,
            intentKind: 'action-stream',
            method: 'POST',
            path,
            actionType: 'cancel',
            payload: cancelPayload(optString(p, 'actionId')),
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
      },
      'uiState.read': async (p, ctx) => {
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
      },
      'providers.connections.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('connection', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'providers.connections.get': async (p, ctx) => {
        return fetchRecord('connection', reqString(p, 'id'));
      },
      'providers.connections.create': async (p, ctx) => {
        return createRecord('connection', reqBody(p));
      },
      'providers.connections.update': async (p, ctx) => {
        return updateRecord('connection', reqString(p, 'id'), reqBody(p));
      },
      'providers.connections.delete': async (p, ctx) => {
        return deleteRecord('connection', reqString(p, 'id'), reqBody(p));
      },
      'providers.connections.test': async (p, ctx) => {
        const id = reqString(p, 'id');
        return requestRoute('connections.test', {
          params: { id },
          body: optBody(p) ?? {},
        });
      },
      'providers.apis.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('api', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'providers.apis.get': async (p, ctx) => {
        return fetchRecord('api', reqString(p, 'id'));
      },
      'providers.apis.create': async (p, ctx) => {
        const res = await createRecord('api', reqBody(p));
        await rereadMirror(ctx, readConnections);
        return res;
      },
      'providers.apis.update': async (p, ctx) => {
        const res = await updateRecord('api', reqString(p, 'id'), reqBody(p));
        await rereadMirror(ctx, readConnections);
        return res;
      },
      'providers.apis.delete': async (p, ctx) => {
        const res = await deleteRecord('api', reqString(p, 'id'), reqBody(p));
        await rereadMirror(ctx, readConnections);
        return res;
      },
      'providers.apis.test': async (p, ctx) => {
        const id = reqString(p, 'id');
        return requestRoute('apis.test', {
          params: { id },
          body: optBody(p) ?? {},
        });
      },
      'providers.apis.models.list': async (p, ctx) => {
        const apiId = reqString(p, 'apiId');
        const res = await requestRoute<ModelsResponse>('apis.models.list', {
          params: { id: apiId },
        });
        await mirrorSingleton('models', res, apiId);
        return res;
      },
      'providers.secrets.list': async () => {
        return { items: await readSecrets() };
      },
      'providers.secrets.put': async (p, ctx) => {
        const name = reqString(p, 'name');
        const res = await requestRoute<SecretResponse>('secrets.put', {
          params: { name },
          body: reqBody(p),
        });
        await putRecord('secret', res.secret.name, res.secret);
        await rereadMirror(ctx, readConnections);
        return res.secret;
      },
      'providers.secrets.delete': async (p, ctx) => {
        const name = reqString(p, 'name');
        const res = await requestRoute('secrets.delete', {
          params: { name },
          body: {},
        });
        await removeRecord('secret', name);
        await rereadMirror(ctx, readConnections);
        return res;
      },
      'providers.models.lookup': async (p, ctx) => {
        const query = optRecord(p, 'query');
        return requestRoute<LookupResponse>('models.lookup', {
          query: query as RequestOptions['query'],
        });
      },
      'profile.config.get': async () => readConfig(),
      'profile.config.patch': async (p, ctx) => {
        const res = await requestRoute<ProfileConfigResponse>('profile.config.patch', {
          body: reqBody(p),
        });
        await mirrorSingleton('profile_config', res);
        await rereadMirror(ctx, readEffective, readDefaults);
        return res;
      },
      'profile.effective.get': async () => readEffective(),
      'profile.regex.get': async () => readRegex(),
      'profile.regex.put': async (p, ctx) => {
        const res = await requestRoute<ProfileRegexResponse>(
          'profile.regex.put',
          { body: reqBody(p) },
        );
        await mirrorSingleton('profile_regex', res);
        return res;
      },
      'profile.reset': async (p, ctx) => {
        const res = await requestRoute('profile.reset', { body: reqBody(p) });
        await resetLocalMirror();
        await ctx.refreshAuth({ forceResync: true });
        // Every open window is showing records of the wiped mirror.
        await rereadMirror(
          ctx,
          readConfig,
          readEffective,
          readRegex,
          readDefaults,
          readSecrets,
          readConnections,
          () => fetchRecordList('api'),
          ...LIBRARY_ENTITY_KINDS.map((kind) => () => fetchRecordList(kind)),
        );
        return res;
      },
      'profile.seeds.apply': async (p, ctx) => {
        const res = await requestRoute('profile.seeds.apply', { body: {} });
        return res;
      },
      'profile.seeds.skip': async (p, ctx) => {
        const res = await requestRoute('profile.seeds.skip', { body: {} });
        return res;
      },
      'profile.seeds.reimport': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').SeedsReimportResponse>(
          'profile.seeds.reimport',
          { body: reqBody(p) },
        );
        await mirrorSingleton('profile_config', {
          revision: res.revision,
          values: res.values,
        });
        return res;
      },
      'defaults.get': async () => readDefaults(),
      'prompting.tokens': async (p, ctx) => {
        return requestRoute<PromptTokensResponse>('prompting.tokens', { body: reqBody(p) });
      },
      'scroll.shares': async (p, ctx) => {
        return requestRoute<ShareDraftResponse>('scroll.shares', { body: reqBody(p) });
      },
      'guided.get': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').GuidedCatalogResponse>(
          'guided.get',
        );
        await mirrorSingleton('guided', res);
        return res;
      },
      'guided.preview': async (p, ctx) => {
        return requestRoute('guided.preview', { body: reqBody(p) });
      },
      'guided.card': async (p, ctx) => {
        const payload = reqBody(p);
        const envelope = parseEnvelope({ type: 'card', payload });
        const messageKey = optString(p, 'idempotencyKey') ?? prefixedId('guided:card');
        return submitActionIntent(ctx, {
          routeId: 'guided.actions.submit',
          routeParams: {},
          envelope,
          messageKey,
          group: optString(p, 'group') ?? 'guided:actions',
        });
      },
      'guided.cancel': async (p, ctx) => {
        const messageKey = optString(p, 'idempotencyKey') ?? prefixedId('guided:cancel');
        return submitActionIntent(ctx, {
          routeId: 'guided.actions.submit',
          routeParams: {},
          envelope: { type: 'cancel', payload: cancelPayload(optString(p, 'actionId')) },
          messageKey,
          group: optString(p, 'group') ?? 'guided:cancel',
        });
      },
      'library.universes.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('universe', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'library.universes.get': async (p, ctx) => {
        return fetchRecord('universe', reqString(p, 'id'));
      },
      'library.universes.create': async (p, ctx) => {
        return createRecord('universe', reqBody(p));
      },
      'library.universes.update': async (p, ctx) => {
        return updateRecord('universe', reqString(p, 'id'), reqBody(p));
      },
      'library.universes.delete': async (p, ctx) => {
        return deleteRecord('universe', reqString(p, 'id'), reqBody(p));
      },
      'library.universes.media.list': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute<EntityMediaListResponse>('universes.media.list', {
          params: { id },
        });
        return res.assets;
      },
      'library.characters.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('character', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'library.characters.get': async (p, ctx) => {
        return fetchRecord('character', reqString(p, 'id'));
      },
      'library.characters.create': async (p, ctx) => {
        return createRecord('character', reqBody(p));
      },
      'library.characters.update': async (p, ctx) => {
        return updateRecord('character', reqString(p, 'id'), reqBody(p));
      },
      'library.characters.delete': async (p, ctx) => {
        return deleteRecord('character', reqString(p, 'id'), reqBody(p));
      },
      'library.characters.media.list': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute<EntityMediaListResponse>('characters.media.list', {
          params: { id },
        });
        return res.assets;
      },
      'library.lorebooks.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('lorebook', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'library.lorebooks.get': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await fetchRecord<LorebookDetailResponse>('lorebook', id);
        if (res && Array.isArray(res.entries)) {
          await putRecords(
            'lorebook_entry',
            res.entries.map((entry) => ({ id: entry.id, data: entry })),
          );
        }
        return res;
      },
      'library.lorebooks.create': async (p, ctx) => {
        return createRecord('lorebook', reqBody(p));
      },
      'library.lorebooks.update': async (p, ctx) => {
        return updateRecord('lorebook', reqString(p, 'id'), reqBody(p));
      },
      'library.lorebooks.delete': async (p, ctx) => {
        return deleteRecord('lorebook', reqString(p, 'id'), reqBody(p));
      },
      'library.lorebooks.entries.list': async (p, ctx) => {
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
      },
      'library.lorebooks.entries.create': async (p, ctx) => {
        const bookId = reqString(p, 'bookId');
        const res = await requestRoute<LorebookEntryResponse>('lorebooks.entries.create', {
          params: { id: bookId },
          body: reqBody(p),
        });
        await putRecord('lorebook_entry', res.entry.id, res.entry);
        return res.entry;
      },
      'library.lorebooks.entries.update': async (p, ctx) => {
        const bookId = reqString(p, 'bookId');
        const entryId = reqString(p, 'entryId');
        const res = await requestRoute<LorebookEntryResponse>('lorebooks.entries.update', {
          params: { id: bookId, entryId },
          body: reqBody(p),
        });
        await putRecord('lorebook_entry', res.entry.id, res.entry);
        return res.entry;
      },
      'library.lorebooks.entries.reorder': async (p, ctx) => {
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
      },
      'library.lorebooks.entries.delete': async (p, ctx) => {
        const bookId = reqString(p, 'bookId');
        const entryId = reqString(p, 'entryId');
        const res = await requestRoute('lorebooks.entries.delete', {
          params: { id: bookId, entryId },
          body: reqBody(p),
        });
        await removeRecord('lorebook_entry', entryId);
        return res;
      },
      'library.promptbook.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('promptbook', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'library.promptbook.get': async (p, ctx) => {
        return fetchRecord('promptbook', reqString(p, 'id'));
      },
      'library.promptbook.create': async (p, ctx) => {
        return createRecord('promptbook', reqBody(p));
      },
      'library.promptbook.update': async (p, ctx) => {
        return updateRecord('promptbook', reqString(p, 'id'), reqBody(p));
      },
      'library.promptbook.delete': async (p, ctx) => {
        return deleteRecord('promptbook', reqString(p, 'id'), reqBody(p));
      },
      'library.quickReplies.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('quick_reply', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'library.quickReplies.get': async (p, ctx) => {
        return fetchRecord('quick_reply', reqString(p, 'id'));
      },
      'library.quickReplies.create': async (p, ctx) => {
        return createRecord('quick_reply', reqBody(p));
      },
      'library.quickReplies.update': async (p, ctx) => {
        return updateRecord('quick_reply', reqString(p, 'id'), reqBody(p));
      },
      'library.quickReplies.delete': async (p, ctx) => {
        return deleteRecord('quick_reply', reqString(p, 'id'), reqBody(p));
      },
      'library.quickReplies.reorder': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').QuickRepliesResponse>(
          'quickReplies.reorder',
          { body: reqBody(p) },
        );
        await replaceRecords(
          'quick_reply',
          res.entries.map((entry) => ({ id: entry.id, data: entry })),
        );
        return { items: res.entries };
      },
      'library.duplicate': async (p) => {
        return { entity: await duplicateRecord(reqString(p, 'kind'), reqString(p, 'id')) };
      },
      'library.favorite.set': async (p) => {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const favorite = p.favorite === true;
        await setFavorite(kind, id, favorite);
        return { favorite };
      },
      'library.templates.list': async (p, ctx) => {
        return requestRoute<TemplatesResponse>('library.templates.list');
      },
      'library.sillyTavern.preview': async (p, ctx) => {
        return applySillyTavernRoute('library.sillyTavern.preview', p);
      },
      'library.sillyTavern.import': async (p, ctx) => {
        return applySillyTavernRoute('library.sillyTavern.import', p);
      },
      'library.templates.import': async (p, ctx) => {
        return requestRoute<TemplatesImportResponse>('library.templates.import', {
          body: reqBody(p),
        });
      },
      'library.bundles.import': async (p, ctx) => {
        const body = reqBody(p) as { bundle?: { kind?: string } };
        const res = await requestRoute<BundleImportResponse>('bundles.import', { body });
        // The library reads its collections again; connections are mirrored here.
        if (body.bundle?.kind === 'connection') {
          await rereadMirror(ctx, () => fetchRecordList('api'), readConnections);
        }
        return res;
      },
      'library.bundles.export': async (p, ctx) => {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        return requestRoute<JSONBundle>('bundles.export', { params: { kind, id } });
      },
      'library.bundles.exportArchive': async (p, ctx) => {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const response = await requestRaw('bundles.archive.export', { params: { kind, id } });
        const bytes = await response.arrayBuffer();
        return { bytes, contentType: response.headers.get('content-type') ?? 'application/zstd' };
      },
      'library.bundles.importArchive': async (p, ctx) => {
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
      },
      'library.shared.list': async (p, ctx) => {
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
      },
      'library.shared.upload': async (p) => {
        const data = p.data;
        if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) {
          throw new ContractError('params', 'library.shared.upload requires binary data');
        }
        return requestWithRawBody('shared.files.upload', {
          params: { name: reqString(p, 'name') },
          query: { root: reqString(p, 'root'), ...(p.overwrite === true ? { overwrite: 'true' } : {}) },
          body: data as BodyInit,
          contentType: 'application/octet-stream',
        });
      },
      'library.shared.export': async (p) => {
        return requestRoute('shared.files.export', { body: reqBody(p) });
      },
      'library.shared.delete': async (p) => {
        return requestRoute('shared.files.delete', {
          params: { name: reqString(p, 'name') },
          query: { root: reqString(p, 'root') },
          body: {},
        });
      },
      'library.shared.import': async (p, ctx) => {
        const res = await requestRoute<BundleImportResponse>('shared.files.import', {
          params: { name: reqString(p, 'name') },
          query: { root: reqString(p, 'root'), mode: reqString(p, 'mode') },
          body: {},
        });
        // The import may have written any library entity or connection.
        await rereadMirror(
          ctx,
          () => fetchRecordList('api'),
          readConnections,
          ...LIBRARY_ENTITY_KINDS.map((kind) => () => fetchRecordList(kind)),
        );
        return res;
      },
      'media.upload': async (p, ctx) => {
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
      },
      'media.bulk': async (p) => {
        const kind = reqString(p, 'kind');
        if (kind !== 'characters' && kind !== 'universes') {
          throw new ContractError('params', `Unknown media entity kind "${kind}"`);
        }
        const id = reqString(p, 'id');
        const files = Array.isArray(p.files) ? p.files : [];
        if (files.length === 0) throw new ContractError('params', 'media.bulk requires files');
        const res = await uploadEntityMediaBulk(kind, id, {
          files: files.map((entry) => {
            const item = entry as { bytes: ArrayBuffer; mime?: string; filename?: string };
            return {
              file: new Blob([item.bytes], { type: item.mime || 'application/octet-stream' }),
              filename: item.filename,
            };
          }),
          tags: Array.isArray(p.tags) ? p.tags.map(String) : undefined,
          note: optString(p, 'note'),
        });
        return res.assets;
      },
      'media.tags': async (p) => {
        const res = await requestRoute<EntityMediaListResponse>(`${reqString(p, 'kind')}.media.tags`, {
          params: { id: reqString(p, 'id') },
          body: reqBody(p),
        });
        return res.assets;
      },
      'media.reorder': async (p) => {
        const res = await requestRoute<EntityMediaListResponse>(
          `${reqString(p, 'kind')}.media.reorder`,
          { params: { id: reqString(p, 'id') }, body: reqBody(p) },
        );
        return res.assets;
      },
      'media.update': async (p, ctx) => {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const assetId = reqString(p, 'assetId');
        return requestRoute<EntityMediaAssetResponse>(`${kind}.media.update`, {
          params: { id, assetID: assetId },
          body: reqBody(p),
        });
      },
      'media.delete': async (p, ctx) => {
        const kind = reqString(p, 'kind');
        const id = reqString(p, 'id');
        const assetId = reqString(p, 'assetId');
        return requestRoute(`${kind}.media.delete`, {
          params: { id, assetID: assetId },
          body: reqBody(p),
        });
      },
      'admin.accounts.list': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').AccountsResponse>(
          'admin.accounts.list',
        );
        await replaceRecords(
          'account',
          res.accounts.map((account: Account) => ({ id: account.id, data: account })),
        );
        return { items: res.accounts };
      },
      'admin.accounts.create': async (p, ctx) => {
        const res = await requestRoute<AccountResponse>('admin.accounts.create', {
          body: reqBody(p),
        });
        await putRecord('account', res.account.id, res.account);
        // Derived auth flags/user count and the actor's password can change in
        // the same transaction (actor_password); refresh the worker status.
        await ctx.refreshAuth();
        return res.account;
      },
      'admin.accounts.update': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute<AccountResponse>('admin.accounts.update', {
          params: { id },
          body: reqBody(p),
        });
        await putRecord('account', res.account.id, res.account);
        await ctx.refreshAuth();
        return res.account;
      },
      'admin.accounts.delete': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute('admin.accounts.delete', {
          params: { id },
          body: reqBody(p),
        });
        await removeRecord('account', id);
        await ctx.refreshAuth();
        return res;
      },
      'admin.accounts.invite': async (p, ctx) => {
        const id = reqString(p, 'id');
        return requestRoute<InvitationResponse>('admin.accounts.invitations.create', {
          params: { id },
          body: {},
        });
      },
      'admin.audit.list': async (p, ctx) => {
        const res = await requestRoute<AdminAuditResponse>('admin.audit.list', {
          query: optRecord(p, 'query') as RequestOptions['query'],
        });
        await putRecord('admin_audit', SINGLETON_RECORD_ID, { items: res.events });
        return { items: res.events };
      },
      'admin.systemConfig.get': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').SystemConfigResponse>(
          'admin.systemConfig.get',
        );
        await mirrorSingleton('system_config', res);
        return res;
      },
      'admin.systemConfig.update': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').SystemConfigPatchResponse>(
          'admin.systemConfig.update',
          { body: reqBody(p) },
        );
        await mirrorSingleton('system_config', res);
        // The effective profile carries the server compression switch.
        await rereadMirror(ctx, readEffective);
        return res;
      },
      'admin.status.get': async (p, ctx) => {
        return requestRoute('admin.status.get');
      },
      'admin.restart': async (p, ctx) => {
        return requestRoute('admin.restart', { body: {} });
      },
      'admin.relisten': async (p, ctx) => {
        return requestRoute('admin.relisten', { body: {} });
      },
      'admin.sessions.kickAll': async (p, ctx) => {
        return requestRoute('admin.sessions.kickAll', { body: {} });
      },
      'admin.keys.rotate': async (p, ctx) => {
        return requestRoute('admin.keys.rotate', { body: {} });
      },
      'admin.companion.control': async (p, ctx) => {
        const action = reqString(p, 'action');
        return requestRoute('admin.companion.control', {
          params: { action },
          body: {},
        });
      },
      'admin.backups.list': async (p, ctx) => {
        return {
          items: await fetchRecordList('backup', optRecord(p, 'query') as RequestOptions['query']),
        };
      },
      'admin.backups.get': async (p, ctx) => {
        const name = reqString(p, 'id');
        const res = await fetchRecord<import('../contracts/wire.generated').BackupDetailResponse>(
          'backup',
          name,
        );
        await putRecord('backup_detail', name, res);
        return res;
      },
      'admin.backups.create': async (p, ctx) => {
        return createRecord('backup', {});
      },
      'admin.backups.delete': async (p, ctx) => {
        const name = reqString(p, 'id');
        const res = await deleteRecord('backup', name);
        await removeRecord('backup_detail', name);
        return res;
      },
      'admin.backups.restore': async (p, ctx) => {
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
      },
      'admin.backups.applyRestore': async () => {
        return requestRoute('admin.backups.pending.apply', { body: {} });
      },
      'admin.backups.cancelRestore': async () => {
        await requestRoute('admin.backups.pending.cancel', { body: {} });
        await putRecord('backup_restore', SINGLETON_RECORD_ID, { pending: false });
        return {};
      },
      'admin.backups.databases': async (p) => {
        return requestRoute('admin.backups.databases', {
          query: p.check === true ? { check: 'true' } : undefined,
        });
      },
      'admin.backups.pending.get': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').PendingBackupResponse>(
          'admin.backups.pending.get',
        );
        await putRecord('backup_restore', SINGLETON_RECORD_ID, res);
        return res;
      },
} satisfies Record<RpcMethodId, RpcHandler>;

const rpcMethodMap: ReadonlyMap<string, RpcHandler> = new Map(
  RPC_METHOD_IDS.map((id): [string, RpcHandler] => [id, rpcMethodHandlers[id]]),
);

export function createRpcMethods(): (
  method: string,
  params: unknown,
  ctx: WorkerContext,
) => Promise<unknown> {
  return async (method: string, rawParams: unknown, ctx: WorkerContext): Promise<unknown> => {
    const p = asParams(rawParams);
    const handler = rpcMethodMap.get(method);
    if (!handler) {
      throw new ContractError('route', `Unknown RPC method "${method}"`);
    }
    return handler(p, ctx);
  };
}

export async function deleteOutboxRow(row: { seq?: number }): Promise<void> {
  if (row.seq !== undefined) await db.outbox.delete(row.seq);
}
