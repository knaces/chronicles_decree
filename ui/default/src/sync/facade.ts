import { liveQuery } from 'dexie';
import { Observable, distinctUntilChanged, map } from 'rxjs';
import { UI_OWNER_ID } from '../contracts/uistate';
import type { EmptyResponse, JsonObject, JsonValue } from '../contracts/common';
import type {
  AcceptInvitationRequestStrict,
  Account,
  AccountSessionsResponse,
  AdminAuditEvent,
  AdminOpsAcceptedResponse,
  APIDTO,
  AuthStatusResponse,
  Backup,
  BackupDetailResponse,
  Book,
  BookInputStrict,
  BundleImportRequestStrict,
  BundleImportResponse,
  CapabilitiesResponse,
  Card,
  CardInputStrict,
  ChangePasswordRequestStrict,
  CharacterUpdateRequestStrict,
  ClearPasswordRequestStrict,
  Chat,
  ChatBranchRequestStrict,
  ChatCreateRequestStrict,
  ChatDeleteRequestStrict,
  ChatExtensionsResponse,
  ChatImageAnchorRequestStrict,
  ChatImageGroupDeleteResponse,
  ChatImageMoveNeighbor,
  ChatImageMoveRequestStrict,
  ChatImageResponse,
  ChatImageUpdateRequestStrict,
  ChatImagesResponse,
  ChatLorebook,
  ChatLorebookCreateRequestStrict,
  ChatLorebookDeleteRequestStrict,
  ChatLorebookEntry,
  ChatLorebookEntryCreateRequestStrict,
  ChatLorebookEntryDeleteRequestStrict,
  ChatLorebookEntryUpdateRequestStrict,
  ChatLorebookResponse,
  ChatLorebookUpdateRequestStrict,
  ChatLorebooksResponse,
  ChatRow,
  ChatRowDeleteRangeRequestStrict,
  ChatRowDeleteRequestStrict,
  ChatRowEditRequestStrict,
  ChatRowMoveRequestStrict,
  ChatRowsResponse,
  ChatSearchResponse,
  ChatSettings,
  ChatSettingsPatchRequestStrict,
  ChatStage,
  ChatStageIndexRequestStrict,
  ChatStateResponse,
  ChatUpdateRequestStrict,
  CommandsResult,
  CompanionActionResponse,
  ConnectionDTO,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  CreateAccountRequestStrict,
  DeleteAccountRequestStrict,
  DeleteRequestStrict,
  EntityMediaAssetResponse,
  EntityMediaUpdateRequestStrict,
  EntryInputStrict,
  EntryRecord,
  FileInfo,
  GuidedCatalogResponse,
  GuidedPreviewRequestStrict,
  GuidedPreviewResponse,
  HealthResponse,
  InvitationResponse,
  JobResponse,
  JSONBundle,
  KickAllSessionsResponse,
  LibraryDeleteRequestStrict,
  LoginRequestStrict,
  LookupResponse,
  LorebookDetailResponse,
  LorebookEntriesReorderRequestStrict,
  LorebookEntryUpdateRequestStrict,
  LorebookUpdateRequestStrict,
  ModelsResponse,
  Party,
  PartyPutRequestStrict,
  PendingBackupResponse,
  ProfileConfigPatchRequestStrict,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexPutRequestStrict,
  ProfileRegexResponse,
  ProfileResetRequestStrict,
  ProfileResetResponse,
  PromptCommandsRequestStrict,
  PromptContextResponse,
  PromptPayloadRequestStrict,
  PromptPayloadResponse,
  PromptTokensRequestStrict,
  PromptTokensResponse,
  PromptbookEntry,
  PromptbookInputStrict,
  PromptbookUpdateRequestStrict,
  ProvidersResponse,
  PutSecretRequestStrict,
  QuickReply,
  QuickReplyReorderRequestStrict,
  QuickReplyUpdateRequestStrict,
  QuickreplyInputStrict,
  RestoreStagedResponse,
  RotateSigningKeyResponse,
  SecretDTO,
  SessionResponse,
  SetupRequestStrict,
  ShareDraftRequestStrict,
  ShareDraftResponse,
  Sheet,
  SheetInputStrict,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  StarredCreateRequestStrict,
  StarredDeleteRequestStrict,
  StarredListResponse,
  StarredNote,
  StarredPatchRequestStrict,
  StarredReorderRequestStrict,
  StepUpRequestStrict,
  StepUpResponse,
  SyscontrolStatus,
  SystemConfigPatchRequestStrict,
  SystemConfigPatchResponse,
  SystemConfigResponse,
  TemplatesImportRequestStrict,
  TemplatesImportResponse,
  TemplatesResponse,
  TestConnectionResponse,
  UIStateReadResponse,
  UIStateRow,
  UniverseUpdateRequestStrict,
  UpdateAccountRequestStrict,
} from '../contracts/wire.generated';
import type {
  ChatDoc,
  DraftDoc,
  ExtensionDoc,
  ImageDoc,
  JobDoc,
  LiveDoc,
  RecordDoc,
  RowDoc,
  UiStateDoc,
} from './db';
import { db, META_SYNC_STATUS, META_UI_STATE_HYDRATED } from './db';
import {
  deleteUiStateNamespace as localDeleteUiStateNamespace,
  deleteUiStateRow as localDeleteUiStateRow,
  writeUiStatePatch as localWriteUiStatePatch,
  writeUiStateValue as localWriteUiStateValue,
} from './ui-state';
import type {
  UiStateAddress,
  UiStateReadOptions,
  UiStateWriteOptions,
  UiStateWriteResult,
} from './ui-state';
import {
  discardFailed as outboxDiscardFailed,
  retryFailed as outboxRetryFailed,
} from './outbox';
import {
  connectWorkerClient,
  getWorkerClient,
  isSharedWorkerSupported,
} from './worker-client';
import type { ActionSubmitResult } from './rpc-methods';
import type { RpcRequest, SyncStatus } from './worker-rpc';
import type { RecordKind } from './records';
import type { QueryValue } from './transport';
import type { ActionRouteId } from './transport';

// Facade consumed by Pinia stores: typed RPC intents, local optimistic drafts /
// UI-state writes + outbox nudges, and cold/lazy RxJS observables over Dexie
// liveQuery. Never imports stores/views/components/design.

function rpc<T>(method: string, params?: unknown): Promise<T> {
  return getWorkerClient().rpc<T>(method, params);
}

function nudgeOutbox(): void {
  if (!isSharedWorkerSupported()) return;
  connectWorkerClient().nudgeOutbox();
}

/**
 * Outbox coverage: chat/owner actions (`action-stream` intents) and UI-state
 * writes (optimistic `uistate-patch`/`uistate-put` plus UI-state deletes) are
 * enqueued through the outbox. Read-only snapshots and immediate-response CRUD
 * RPCs (records/library/profile/admin/media/commands) are validated direct
 * requests for now; routing them through the outbox requires a result-wait
 * contract and is tracked for follow-up.
 */
async function retryFailedOutbox(seq: number): Promise<boolean> {
  const retried = await outboxRetryFailed(seq);
  if (retried) nudgeOutbox();
  return retried;
}

/** Permanently remove a failed outbox row (unblocks its group), then kick drain. */
async function discardFailedOutbox(seq: number): Promise<boolean> {
  const discarded = await outboxDiscardFailed(seq);
  if (discarded) nudgeOutbox();
  return discarded;
}

function randomToken(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// --- Observables ------------------------------------------------------------

function fromLiveQuery<T>(querier: () => T | Promise<T>): Observable<T> {
  return new Observable<T>((subscriber) => {
    const subscription = liveQuery(querier).subscribe({
      next(value) {
        subscriber.next(value);
      },
      error(err) {
        subscriber.error(err);
      },
    });
    return () => {
      subscription.unsubscribe();
    };
  });
}

function sameMetaValue<T>(a: T | undefined, b: T | undefined): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined || b === undefined) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function compareRowDocs(a: RowDoc, b: RowDoc): number {
  if (a.position !== b.position) return a.position - b.position;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareImageDocs(a: ImageDoc, b: ImageDoc): number {
  if (a.position !== b.position) return a.position - b.position;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function observeChats(): Observable<ChatDoc[]> {
  return fromLiveQuery(async () => {
    const chats = await db.chats.toArray();
    return chats.sort((a, b) => {
      if (a.updated_at !== b.updated_at) return b.updated_at - a.updated_at;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  });
}

function observeChat(chatId: string): Observable<ChatDoc | undefined> {
  return fromLiveQuery(() => db.chats.get(chatId)).pipe(
    distinctUntilChanged(
      (a, b) =>
        a === b ||
        (a !== undefined &&
          b !== undefined &&
          a.updated_at === b.updated_at &&
          a.revision === b.revision &&
          a.synced_at === b.synced_at &&
          a.settings.revision === b.settings.revision &&
          a.settings.updated_at === b.settings.updated_at),
    ),
  );
}

function observeChatRows(chatId: string): Observable<RowDoc[]> {
  return fromLiveQuery(async () => {
    const rows = await db.rows
      .where('[chatId+position]')
      .between([chatId, -Infinity], [chatId, Infinity], true, true)
      .toArray();
    return rows.sort(compareRowDocs);
  });
}

function observeChatImages(chatId: string): Observable<ImageDoc[]> {
  return fromLiveQuery(async () => {
    const images = await db.images
      .where('[chatId+position]')
      .between([chatId, -Infinity], [chatId, Infinity], true, true)
      .toArray();
    return images.sort(compareImageDocs);
  });
}

function observeLive(jobId: string): Observable<LiveDoc | undefined> {
  return fromLiveQuery(() => db.live.get(jobId)).pipe(
    distinctUntilChanged(
      (a, b) => a === b || (a !== undefined && b !== undefined && a.updatedAt === b.updatedAt),
    ),
  );
}

function observeLiveForChat(chatId: string): Observable<LiveDoc[]> {
  return fromLiveQuery(async () => {
    const docs = await db.live.filter((doc) => doc.chatId === chatId).toArray();
    return docs.sort((a, b) => a.createdAt - b.createdAt || (a.jobId < b.jobId ? -1 : 1));
  });
}

function observeJobs(): Observable<JobDoc[]> {
  return fromLiveQuery(async () => {
    const jobs = await db.jobs.toArray();
    return jobs.sort((a, b) => b.localUpdatedAt - a.localUpdatedAt);
  });
}

function observeChatJobs(chatId: string): Observable<JobDoc[]> {
  return fromLiveQuery(async () => {
    const jobs = await db.jobs.where('chatId').equals(chatId).toArray();
    return jobs.sort((a, b) => b.localUpdatedAt - a.localUpdatedAt);
  });
}

function observeJob(jobId: string): Observable<JobDoc | undefined> {
  return fromLiveQuery(() => db.jobs.get(jobId)).pipe(
    distinctUntilChanged(
      (a, b) =>
        a === b || (a !== undefined && b !== undefined && a.localUpdatedAt === b.localUpdatedAt),
    ),
  );
}

function observeOutbox() {
  return fromLiveQuery(() => db.outbox.orderBy('seq').toArray());
}

function observeOutboxGroup(group: string) {
  return fromLiveQuery(() => db.outbox.filter((row) => row.group === group).sortBy('seq'));
}

function observeUiState(namespace?: string): Observable<UiStateDoc[]> {
  return fromLiveQuery(async () => {
    const rows = await db.uiState.filter((row) => row.ui === UI_OWNER_ID).toArray();
    const filtered = namespace ? rows.filter((row) => row.namespace === namespace) : rows;
    return filtered.sort(
      (a, b) =>
        a.namespace.localeCompare(b.namespace) ||
        a.key.localeCompare(b.key) ||
        a.scope.localeCompare(b.scope),
    );
  });
}

function observeUiStateRow(
  namespace: string,
  key: string,
  scope = 'ui',
): Observable<UiStateDoc | undefined> {
  return fromLiveQuery(() => db.uiState.get([UI_OWNER_ID, namespace, key, scope])).pipe(
    distinctUntilChanged(
      (a, b) =>
        a === b ||
        (a !== undefined &&
          b !== undefined &&
          a.revision === b.revision &&
          a.schemaVersion === b.schemaVersion &&
          a.pending === b.pending &&
          a.updatedAt === b.updatedAt &&
          sameMetaValue(a.value, b.value)),
    ),
  );
}

function observeRecords<T = unknown>(kind: RecordKind): Observable<RecordDoc<T>[]> {
  return fromLiveQuery(async () => {
    const docs = (await db.records.where('kind').equals(kind).toArray()) as RecordDoc<T>[];
    return docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  });
}

function observeRecord<T = unknown>(
  kind: RecordKind,
  id: string,
): Observable<RecordDoc<T> | undefined> {
  return fromLiveQuery(
    async () => (await db.records.get([kind, id])) as RecordDoc<T> | undefined,
  ).pipe(
    distinctUntilChanged(
      (a, b) => a === b || (a !== undefined && b !== undefined && a.updatedAt === b.updatedAt),
    ),
  );
}

function observeExtensions(chatId: string): Observable<ExtensionDoc[]> {
  return fromLiveQuery(async () => {
    const docs = await db.extensions.filter((doc) => doc.chatId === chatId).toArray();
    return docs.sort(
      (a, b) =>
        a.extUid.localeCompare(b.extUid) ||
        a.namespace.localeCompare(b.namespace) ||
        a.entry.localeCompare(b.entry),
    );
  });
}

function observeMeta<T>(key: string): Observable<T | undefined> {
  return fromLiveQuery(async () => {
    const row = await db.meta.get(key);
    return row ? (row.value as T) : undefined;
  }).pipe(distinctUntilChanged((a, b) => sameMetaValue(a, b)));
}

/** True while the worker's initial UI-state hydration marker is present and numeric. */
function observeUiStateHydrated(): Observable<boolean> {
  return observeMeta<number>(META_UI_STATE_HYDRATED).pipe(
    map((value) => typeof value === 'number'),
  );
}

function observeDraft(chatId: string): Observable<DraftDoc | undefined> {
  return fromLiveQuery(() => db.drafts.get(`chat:${chatId}`)).pipe(
    distinctUntilChanged(
      (a, b) =>
        a === b ||
        (a !== undefined && b !== undefined && a.text === b.text && a.updatedAt === b.updatedAt),
    ),
  );
}

// --- Drafts (local-only) ----------------------------------------------------

function draftKey(chatId: string): string {
  return `chat:${chatId}`;
}

async function setDraft(chatId: string, text: string): Promise<void> {
  await db.drafts.put({ key: draftKey(chatId), chatId, text, updatedAt: Date.now() });
}

async function getDraftDoc(chatId: string): Promise<DraftDoc | undefined> {
  return db.drafts.get(draftKey(chatId));
}

async function getDraft(chatId: string): Promise<string> {
  const doc = await db.drafts.get(draftKey(chatId));
  return doc?.text ?? '';
}

async function clearDraft(chatId: string): Promise<void> {
  await db.drafts.delete(draftKey(chatId));
}

// --- UI-state (optimistic local + outbox nudge) -----------------------------

async function readUiState(options: UiStateReadOptions = {}): Promise<UIStateReadResponse> {
  return rpc<UIStateReadResponse>('uiState.read', {
    scopes: options.scopes,
    selectors: options.selectors,
    replace: options.replace ?? true,
  });
}

async function writeUiStateValue(
  address: UiStateAddress,
  value: JsonValue,
  options?: UiStateWriteOptions,
): Promise<UiStateWriteResult> {
  const result = await localWriteUiStateValue(address, value, options);
  nudgeOutbox();
  return result;
}

async function writeUiStatePatch(
  address: UiStateAddress,
  patch: JsonObject,
  options?: UiStateWriteOptions,
): Promise<UiStateWriteResult> {
  const result = await localWriteUiStatePatch(address, patch, options);
  nudgeOutbox();
  return result;
}

async function deleteUiStateRow(address: UiStateAddress) {
  const result = await localDeleteUiStateRow(address);
  nudgeOutbox();
  return result;
}

async function deleteUiStateNamespace(namespace: string, scope?: string) {
  const result = await localDeleteUiStateNamespace(namespace, scope);
  nudgeOutbox();
  return result;
}

// --- Actions ----------------------------------------------------------------

export interface ChatActionOptions {
  idempotencyKey?: string;
  clientIntentId?: string;
  group?: string;
}

async function submitChatAction(
  chatId: string,
  type: string,
  payload: JsonObject = {},
  options: ChatActionOptions = {},
): Promise<ActionSubmitResult> {
  const intentId = options.clientIntentId ?? randomToken();
  const effectiveType = type === 'cancel' ? 'cancel' : type;
  const idempotencyKey =
    options.idempotencyKey ??
    (type === 'cancel'
      ? `chat:${chatId}:cancel:${intentId}`
      : `chat:${chatId}:${type}:${intentId}`);
  return rpc<ActionSubmitResult>('action.submit', {
    routeId: 'chats.actions.submit',
    params: { id: chatId },
    envelope: { type, payload },
    idempotencyKey,
    group:
      options.group ??
      (effectiveType === 'cancel' ? `chat:${chatId}:cancel` : `chat:${chatId}:turn`),
    chatId,
  });
}

function sendChat(chatId: string, payload: JsonObject = {}, options: ChatActionOptions = {}) {
  return submitChatAction(chatId, 'send', payload, options);
}

function regenerateChat(chatId: string, payload: JsonObject = {}, options: ChatActionOptions = {}) {
  return submitChatAction(chatId, 'regenerate', payload, options);
}

function continueChat(chatId: string, payload: JsonObject = {}, options: ChatActionOptions = {}) {
  return submitChatAction(chatId, 'continue', payload, options);
}

function partyChat(chatId: string, payload: JsonObject = {}, options: ChatActionOptions = {}) {
  return submitChatAction(chatId, 'party', payload, options);
}

function imageChat(chatId: string, payload: JsonObject = {}, options: ChatActionOptions = {}) {
  return submitChatAction(chatId, 'image', payload, options);
}

function imageRegenerateChat(
  chatId: string,
  payload: JsonObject = {},
  options: ChatActionOptions = {},
) {
  return submitChatAction(chatId, 'image.regenerate', payload, options);
}

function stopChat(chatId: string, options: ChatActionOptions = {}): Promise<ActionSubmitResult> {
  const intentId = options.clientIntentId ?? randomToken();
  return rpc<ActionSubmitResult>('action.cancel', {
    chatId,
    idempotencyKey: options.idempotencyKey ?? `chat:${chatId}:cancel:${intentId}`,
    // Cancel is applied immediately in its own group, preempting the turn lock.
    group: options.group ?? `chat:${chatId}:cancel`,
  });
}

function stopAndSendChat(
  chatId: string,
  payload: JsonObject,
  options: ChatActionOptions = {},
): Promise<{ cancel: ActionSubmitResult; send: ActionSubmitResult }> {
  const intentId = options.clientIntentId ?? randomToken();
  const sendKey = options.idempotencyKey ?? `chat:${chatId}:send:${intentId}`;
  const cancelKey = `chat:${chatId}:cancel:${intentId}`;
  return rpc('action.stopAndSend', {
    chatId,
    send: { type: 'send', payload },
    sendIdempotencyKey: sendKey,
    cancelIdempotencyKey: cancelKey,
    group: options.group ?? `chat:${chatId}:turn`,
    cancelGroup: `chat:${chatId}:cancel`,
  });
}

function submitAction(
  routeId: ActionRouteId,
  routeParams: Record<string, string | number>,
  envelope: { type: string; payload: JsonObject },
  options: ChatActionOptions & { chatId?: string } = {},
): Promise<ActionSubmitResult> {
  return rpc<ActionSubmitResult>('action.submit', {
    routeId,
    params: routeParams,
    envelope,
    idempotencyKey: options.idempotencyKey ?? `action:${envelope.type}:${randomToken()}`,
    group: options.group,
    chatId: options.chatId,
  });
}

function characterImage(
  characterId: string,
  payload: JsonObject = {},
  options: ChatActionOptions = {},
): Promise<ActionSubmitResult> {
  return submitAction('characters.actions.submit', { id: characterId }, { type: 'image.generate', payload }, options);
}

function universeImage(
  universeId: string,
  payload: JsonObject = {},
  options: ChatActionOptions = {},
): Promise<ActionSubmitResult> {
  return submitAction('universes.actions.submit', { id: universeId }, { type: 'image.generate', payload }, options);
}

function guidedCancel(options: ChatActionOptions = {}): Promise<ActionSubmitResult> {
  return rpc<ActionSubmitResult>('guided.cancel', {
    idempotencyKey: options.idempotencyKey,
    group: options.group,
  });
}

// --- Records ----------------------------------------------------------------

async function listRecords<T = unknown>(
  kind: RecordKind,
  query?: Record<string, QueryValue | QueryValue[]>,
): Promise<T[]> {
  const res = await rpc<{ items: T[] }>('records.list', { kind, query });
  return res.items;
}

function getRecord<T = unknown>(
  kind: RecordKind,
  id: string,
  params?: Record<string, string | number>,
): Promise<T> {
  return rpc<T>('records.get', { kind, id, params });
}

function createRecord<T = unknown>(
  kind: RecordKind,
  body: unknown,
  params?: Record<string, string | number>,
): Promise<T> {
  return rpc<T>('records.create', { kind, body, params });
}

function updateRecord<T = unknown>(
  kind: RecordKind,
  id: string,
  body: unknown,
  params?: Record<string, string | number>,
): Promise<T> {
  return rpc<T>('records.update', { kind, id, body, params });
}

function deleteRecord<T = unknown>(
  kind: RecordKind,
  id: string,
  body?: unknown,
  params?: Record<string, string | number>,
): Promise<T> {
  return rpc<T>('records.delete', { kind, id, body, params });
}

// --- Chats / rows / jobs wrappers ------------------------------------------

function queryOf(
  query?: Record<string, string | number | boolean | null | undefined>,
): Record<string, QueryValue | QueryValue[]> | undefined {
  return query;
}

const chatLorebooksApi = {
  list: (chatId: string): Promise<ChatLorebook[]> =>
    rpc<{ items: ChatLorebook[] }>('chats.lorebooks.list', { chatId }).then((res) => res.items),
  get: (chatId: string, bookId: string): Promise<ChatLorebookResponse> =>
    rpc('chats.lorebooks.get', { chatId, bookId }),
  create: (chatId: string, body: ChatLorebookCreateRequestStrict): Promise<ChatLorebook> =>
    rpc('chats.lorebooks.create', { chatId, body }),
  update: (
    chatId: string,
    bookId: string,
    body: ChatLorebookUpdateRequestStrict,
  ): Promise<ChatLorebook> =>
    rpc('chats.lorebooks.update', { chatId, bookId, body }),
  delete: (
    chatId: string,
    bookId: string,
    body: ChatLorebookDeleteRequestStrict,
  ): Promise<EmptyResponse> =>
    rpc('chats.lorebooks.delete', { chatId, bookId, body }),
  entries: {
    create: (
      chatId: string,
      bookId: string,
      body: ChatLorebookEntryCreateRequestStrict,
    ): Promise<ChatLorebookEntry> =>
      rpc('chats.lorebooks.entries.create', { chatId, bookId, body }),
    update: (
      chatId: string,
      bookId: string,
      entryId: string,
      body: ChatLorebookEntryUpdateRequestStrict,
    ): Promise<ChatLorebookEntry> =>
      rpc('chats.lorebooks.entries.update', { chatId, bookId, entryId, body }),
    delete: (
      chatId: string,
      bookId: string,
      entryId: string,
      body: ChatLorebookEntryDeleteRequestStrict,
    ): Promise<EmptyResponse> =>
      rpc('chats.lorebooks.entries.delete', { chatId, bookId, entryId, body }),
  },
};

const chatsApi = {
  list: (): Promise<{ chats: Chat[] }> => rpc('chats.list'),
  create: (body: ChatCreateRequestStrict): Promise<Chat> => rpc('chats.create', { body }),
  get: (id: string): Promise<Chat> => rpc('chats.get', { id }),
  update: (id: string, body: ChatUpdateRequestStrict): Promise<Chat> =>
    rpc('chats.update', { id, body }),
  delete: (id: string, body: ChatDeleteRequestStrict): Promise<EmptyResponse> =>
    rpc('chats.delete', { id, body }),
  open: (id: string): Promise<ChatStateResponse> => rpc('chats.open', { id }),
  resync: (chatId: string): Promise<ChatStateResponse> => rpc('resync.chat', { chatId }),
  loadOlderRows: (
    chatId: string,
    beforePosition?: number,
    limit?: number,
  ): Promise<ChatRowsResponse> =>
    rpc('chats.loadOlderRows', { chatId, beforePosition, limit }),
  loadOlderImages: (
    chatId: string,
    beforePosition?: number,
    limit?: number,
  ): Promise<ChatImagesResponse> =>
    rpc('chats.loadOlderImages', { chatId, beforePosition, limit }),
  updateRow: (
    chatId: string,
    rowId: string,
    body: ChatRowEditRequestStrict,
  ): Promise<ChatRow> => rpc('rows.update', { chatId, rowId, body }),
  deleteRow: (
    chatId: string,
    rowId: string,
    body: ChatRowDeleteRequestStrict,
  ): Promise<EmptyResponse> => rpc('rows.delete', { chatId, rowId, body }),
  deleteRowsRange: (
    chatId: string,
    body: ChatRowDeleteRangeRequestStrict,
  ): Promise<EmptyResponse> => rpc('rows.deleteRange', { chatId, body }),
  moveRow: (
    chatId: string,
    rowId: string,
    body: ChatRowMoveRequestStrict,
  ): Promise<ChatRow> => rpc('rows.move', { chatId, rowId, body }),
  branch: (chatId: string, body: ChatBranchRequestStrict): Promise<Chat> =>
    rpc('chats.branch', { chatId, body }),
  search: (
    chatId: string,
    query: Record<string, string | number | boolean | null | undefined>,
  ): Promise<ChatSearchResponse> => rpc('chats.search', { chatId, query: queryOf(query) }),
  searchGlobal: (
    query: Record<string, string | number | boolean | null | undefined>,
  ): Promise<ChatSearchResponse> => rpc('search.global', { query: queryOf(query) }),
  runCommand: (chatId: string, body: PromptCommandsRequestStrict): Promise<CommandsResult> =>
    rpc('chats.commands.run', { chatId, body }),
  starredList: (chatId: string): Promise<StarredListResponse> =>
    rpc('chats.starred.list', { chatId }),
  starredCreate: (
    chatId: string,
    body: StarredCreateRequestStrict,
  ): Promise<StarredNote> => rpc('chats.starred.create', { chatId, body }),
  starredUpdate: (
    chatId: string,
    noteId: string,
    body: StarredPatchRequestStrict,
  ): Promise<StarredNote> => rpc('chats.starred.update', { chatId, noteId, body }),
  starredDelete: (
    chatId: string,
    noteId: string,
    body: StarredDeleteRequestStrict,
  ): Promise<EmptyResponse> => rpc('chats.starred.delete', { chatId, noteId, body }),
  starredReorder: (
    chatId: string,
    body: StarredReorderRequestStrict,
  ): Promise<StarredListResponse> => rpc('chats.starred.reorder', { chatId, body }),
  partyGet: (chatId: string): Promise<Party> => rpc('chats.party.get', { chatId }),
  partyUpdate: (chatId: string, body: PartyPutRequestStrict): Promise<Party> =>
    rpc('chats.party.update', { chatId, body }),
  extensionsList: (chatId: string): Promise<ChatExtensionsResponse> =>
    rpc('chats.extensions.list', { chatId }),
  getSettings: async (chatId: string): Promise<ChatSettings> => {
    const res = await rpc<{ settings: ChatSettings }>('chats.settings.get', { chatId });
    return res.settings;
  },
  updateSettings: (
    chatId: string,
    body: ChatSettingsPatchRequestStrict,
  ): Promise<ChatSettings> =>
    rpc('chats.settings.update', { chatId, body }),
  contextPreview: (chatId: string): Promise<PromptContextResponse> =>
    rpc('chats.context.get', { chatId }),
  payloadPreview: (
    chatId: string,
    body: PromptPayloadRequestStrict,
  ): Promise<PromptPayloadResponse> => rpc('chats.payload.preview', { chatId, body }),
  selectStage: (
    chatId: string,
    stage: string,
    body: ChatStageIndexRequestStrict,
  ): Promise<ChatStage> => rpc('stages.select', { chatId, stage, body }),
  removeStageCandidate: (
    chatId: string,
    stage: string,
    body: ChatStageIndexRequestStrict,
  ): Promise<ChatStage> => rpc('stages.remove', { chatId, stage, body }),
  flushStages: (chatId: string): Promise<ChatStage[]> => rpc('stages.flush', { chatId }),
  imageBytes: async (chatId: string, imageId: string): Promise<Blob> => {
    const res = await rpc<{ bytes: ArrayBuffer; contentType: string }>('chats.imageBytes', {
      chatId,
      imageId,
    });
    return new Blob([res.bytes], { type: res.contentType });
  },
  updateImage: (
    chatId: string,
    imageId: string,
    body: ChatImageUpdateRequestStrict,
  ): Promise<ChatImageResponse> => rpc('images.update', { chatId, imageId, body }),
  deleteImage: (
    chatId: string,
    imageId: string,
    body: LibraryDeleteRequestStrict,
  ): Promise<EmptyResponse> => rpc('images.delete', { chatId, imageId, body }),
  deleteImageGroup: (
    chatId: string,
    imageId: string,
    body: LibraryDeleteRequestStrict,
  ): Promise<ChatImageGroupDeleteResponse> =>
    rpc('images.groupDelete', { chatId, imageId, body }),
  moveImage: (
    chatId: string,
    imageId: string,
    body: ChatImageMoveRequestStrict,
  ): Promise<ChatImageResponse> => rpc('images.move', { chatId, imageId, body }),
  reanchorImage: (
    chatId: string,
    imageId: string,
    body: ChatImageAnchorRequestStrict,
  ): Promise<ChatImageResponse> => rpc('images.anchor', { chatId, imageId, body }),
  lorebooks: chatLorebooksApi,
};

// --- Providers / profile / settings / guided / library / admin / account ---

const providersApi = {
  connections: {
    list: async (
      query?: Record<string, QueryValue | QueryValue[]>,
    ): Promise<ConnectionDTO[]> =>
      (await rpc<{ items: ConnectionDTO[] }>('providers.connections.list', { query })).items,
    get: async (id: string): Promise<ConnectionDTO> =>
      (await rpc<{ connection: ConnectionDTO }>('providers.connections.get', { id })).connection,
    create: async (body: ConnectionInputStrict): Promise<ConnectionDTO> =>
      (await rpc<{ connection: ConnectionDTO }>('providers.connections.create', { body }))
        .connection,
    update: async (
      id: string,
      body: ConnectionPatchRequestStrict,
    ): Promise<ConnectionDTO> =>
      (await rpc<{ connection: ConnectionDTO }>('providers.connections.update', { id, body }))
        .connection,
    delete: (id: string, body: DeleteRequestStrict): Promise<EmptyResponse> =>
      rpc('providers.connections.delete', { id, body }),
    test: (id: string): Promise<TestConnectionResponse> =>
      rpc('providers.connections.test', { id }),
  },
  apis: {
    list: async (): Promise<APIDTO[]> =>
      (await rpc<{ items: APIDTO[] }>('providers.apis.list')).items,
    get: async (id: string): Promise<APIDTO> =>
      (await rpc<{ api: APIDTO }>('providers.apis.get', { id })).api,
    create: async (body: import('../contracts/wire.generated').APIInputStrict): Promise<APIDTO> =>
      (await rpc<{ api: APIDTO }>('providers.apis.create', { body })).api,
    update: async (
      id: string,
      body: import('../contracts/wire.generated').APIPatchRequestStrict,
    ): Promise<APIDTO> =>
      (await rpc<{ api: APIDTO }>('providers.apis.update', { id, body })).api,
    delete: (id: string, body: DeleteRequestStrict): Promise<EmptyResponse> =>
      rpc('providers.apis.delete', { id, body }),
    test: (apiId: string): Promise<TestConnectionResponse> =>
      rpc('providers.apis.test', { id: apiId }),
    connections: async (apiId: string): Promise<ConnectionDTO[]> =>
      (await rpc<{ connections: ConnectionDTO[] }>('providers.apis.connections.list', { apiId }))
        .connections,
    models: (apiId: string): Promise<ModelsResponse> =>
      rpc('providers.apis.models.list', { apiId }),
    providers: (apiId: string): Promise<ProvidersResponse> =>
      rpc('providers.apis.providers.list', { apiId }),
  },
  secrets: {
    list: async (): Promise<SecretDTO[]> =>
      (await rpc<{ items: SecretDTO[] }>('providers.secrets.list')).items,
    put: (name: string, body: PutSecretRequestStrict): Promise<SecretDTO> =>
      rpc('providers.secrets.put', { name, body }),
    delete: (name: string): Promise<EmptyResponse> =>
      rpc('providers.secrets.delete', { name }),
  },
  models: {
    lookup: (
      query: Record<string, string | number | boolean | null | undefined>,
    ): Promise<LookupResponse> => rpc('providers.models.lookup', { query: queryOf(query) }),
  },
};

const profileApi = {
  config: {
    get: (): Promise<ProfileConfigResponse> => rpc('profile.config.get'),
    patch: (body: ProfileConfigPatchRequestStrict): Promise<ProfileConfigResponse> =>
      rpc('profile.config.patch', { body }),
  },
  effective: {
    get: (): Promise<ProfileEffectiveResponse> => rpc('profile.effective.get'),
  },
  regex: {
    get: (): Promise<ProfileRegexResponse> => rpc('profile.regex.get'),
    put: (body: ProfileRegexPutRequestStrict): Promise<ProfileRegexResponse> =>
      rpc('profile.regex.put', { body }),
  },
  reset: (body: ProfileResetRequestStrict): Promise<ProfileResetResponse> =>
    rpc('profile.reset', { body }),
  seeds: {
    apply: () => rpc('profile.seeds.apply'),
    skip: () => rpc('profile.seeds.skip'),
    reimport: (body: import('../contracts/wire.generated').SeedsReimportRequestStrict) =>
      rpc('profile.seeds.reimport', { body }),
  },
};

const defaultsApi = {
  get: () => rpc('defaults.get'),
};

const promptedTokensApi = {
  count: (body: PromptTokensRequestStrict): Promise<PromptTokensResponse> =>
    rpc('prompting.tokens', { body }),
};

const settingsApi = {
  tokens: promptedTokensApi,
};

const guidedApi = {
  get: (): Promise<GuidedCatalogResponse> => rpc('guided.get'),
  preview: (body: GuidedPreviewRequestStrict): Promise<GuidedPreviewResponse> =>
    rpc('guided.preview', { body }),
  card: (payload: GuidedCardPayload, idempotencyKey?: string): Promise<ActionSubmitResult> =>
    rpc('guided.card', { body: payload, idempotencyKey }),
  cancel: (idempotencyKey?: string): Promise<ActionSubmitResult> =>
    rpc('guided.cancel', { idempotencyKey }),
};

export interface GuidedCardPayload {
  kind: string;
  brief: string;
  template?: string;
  schema?: string;
  connection_id?: string;
  context?: string;
}

const libraryApi = {
  universes: {
    list: async (): Promise<Card[]> =>
      (await rpc<{ items: Card[] }>('library.universes.list')).items,
    get: async (id: string): Promise<Card> =>
      (await rpc<{ universe: Card }>('library.universes.get', { id })).universe,
    create: async (body: CardInputStrict): Promise<Card> =>
      (await rpc<{ universe: Card }>('library.universes.create', { body })).universe,
    update: async (id: string, body: UniverseUpdateRequestStrict): Promise<Card> =>
      (await rpc<{ universe: Card }>('library.universes.update', { id, body })).universe,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      rpc('library.universes.delete', { id, body }),
    media: {
      list: (id: string): Promise<EntityMediaAssetResponse[]> =>
        rpc('library.universes.media.list', { id }),
    },
  },
  characters: {
    list: async (): Promise<Sheet[]> =>
      (await rpc<{ items: Sheet[] }>('library.characters.list')).items,
    get: async (id: string): Promise<Sheet> =>
      (await rpc<{ character: Sheet }>('library.characters.get', { id })).character,
    create: async (body: SheetInputStrict): Promise<Sheet> =>
      (await rpc<{ character: Sheet }>('library.characters.create', { body })).character,
    update: async (id: string, body: CharacterUpdateRequestStrict): Promise<Sheet> =>
      (await rpc<{ character: Sheet }>('library.characters.update', { id, body })).character,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      rpc('library.characters.delete', { id, body }),
    media: {
      list: (id: string): Promise<EntityMediaAssetResponse[]> =>
        rpc('library.characters.media.list', { id }),
    },
  },
  lorebooks: {
    list: async (): Promise<Book[]> =>
      (await rpc<{ items: Book[] }>('library.lorebooks.list')).items,
    get: (id: string): Promise<LorebookDetailResponse> =>
      rpc('library.lorebooks.get', { id }),
    create: async (body: BookInputStrict): Promise<Book> =>
      (await rpc<{ lorebook: Book }>('library.lorebooks.create', { body })).lorebook,
    update: async (id: string, body: LorebookUpdateRequestStrict): Promise<Book> =>
      (await rpc<{ lorebook: Book }>('library.lorebooks.update', { id, body })).lorebook,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      rpc('library.lorebooks.delete', { id, body }),
    entries: {
      list: async (bookId: string): Promise<EntryRecord[]> =>
        (await rpc<{ items: EntryRecord[] }>('library.lorebooks.entries.list', { bookId })).items,
      create: (bookId: string, body: EntryInputStrict): Promise<EntryRecord> =>
        rpc('library.lorebooks.entries.create', { bookId, body }),
      update: (
        bookId: string,
        entryId: string,
        body: LorebookEntryUpdateRequestStrict,
      ): Promise<EntryRecord> =>
        rpc('library.lorebooks.entries.update', { bookId, entryId, body }),
      reorder: async (
        bookId: string,
        body: LorebookEntriesReorderRequestStrict,
      ): Promise<EntryRecord[]> =>
        (await rpc<{ items: EntryRecord[] }>('library.lorebooks.entries.reorder', { bookId, body }))
          .items,
      delete: (
        bookId: string,
        entryId: string,
        body: LibraryDeleteRequestStrict,
      ): Promise<EmptyResponse> =>
        rpc('library.lorebooks.entries.delete', { bookId, entryId, body }),
    },
  },
  promptbook: {
    list: async (): Promise<PromptbookEntry[]> =>
      (await rpc<{ items: PromptbookEntry[] }>('library.promptbook.list')).items,
    get: async (id: string): Promise<PromptbookEntry> =>
      (await rpc<{ entry: PromptbookEntry }>('library.promptbook.get', { id })).entry,
    create: async (body: PromptbookInputStrict): Promise<PromptbookEntry> =>
      (await rpc<{ entry: PromptbookEntry }>('library.promptbook.create', { body })).entry,
    update: async (
      id: string,
      body: PromptbookUpdateRequestStrict,
    ): Promise<PromptbookEntry> =>
      (await rpc<{ entry: PromptbookEntry }>('library.promptbook.update', { id, body })).entry,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      rpc('library.promptbook.delete', { id, body }),
  },
  quickReplies: {
    list: async (): Promise<QuickReply[]> =>
      (await rpc<{ items: QuickReply[] }>('library.quickReplies.list')).items,
    get: async (id: string): Promise<QuickReply> =>
      (await rpc<{ entry: QuickReply }>('library.quickReplies.get', { id })).entry,
    create: async (body: QuickreplyInputStrict): Promise<QuickReply> =>
      (await rpc<{ entry: QuickReply }>('library.quickReplies.create', { body })).entry,
    update: async (id: string, body: QuickReplyUpdateRequestStrict): Promise<QuickReply> =>
      (await rpc<{ entry: QuickReply }>('library.quickReplies.update', { id, body })).entry,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      rpc('library.quickReplies.delete', { id, body }),
    reorder: async (body: QuickReplyReorderRequestStrict): Promise<QuickReply[]> =>
      (await rpc<{ items: QuickReply[] }>('library.quickReplies.reorder', { body })).items,
  },
  templates: {
    list: (): Promise<TemplatesResponse> => rpc('library.templates.list'),
    import: (body: TemplatesImportRequestStrict): Promise<TemplatesImportResponse> =>
      rpc('library.templates.import', { body }),
  },
  shared: {
    list: async (root?: string): Promise<FileInfo[]> =>
      (await rpc<{ items: FileInfo[] }>('library.shared.list', { root })).items,
    download: async (name: string, root?: string): Promise<Blob> => {
      const res = await rpc<{ bytes: ArrayBuffer; contentType: string }>('library.shared.download', {
        name,
        root,
      });
      return new Blob([res.bytes], { type: res.contentType });
    },
  },
  bundles: {
    importBundle: (body: BundleImportRequestStrict): Promise<BundleImportResponse> =>
      rpc('library.bundles.import', { body }),
    exportBundle: (kind: string, id: string): Promise<JSONBundle> =>
      rpc('library.bundles.export', { kind, id }),
    exportArchive: async (kind: string, id: string): Promise<Blob> => {
      const res = await rpc<{ bytes: ArrayBuffer; contentType: string }>(
        'library.bundles.exportArchive',
        { kind, id },
      );
      return new Blob([res.bytes], { type: res.contentType });
    },
    importArchive: async (
      data: Blob | ArrayBuffer | Uint8Array,
      mode?: string,
      contentType?: string,
    ): Promise<BundleImportResponse> => {
      const payload = typeof Blob !== 'undefined' && data instanceof Blob ? await data.arrayBuffer() : data;
      return rpc('library.bundles.importArchive', {
        data: payload,
        mode,
        contentType: contentType ?? (typeof Blob !== 'undefined' && data instanceof Blob ? data.type || undefined : undefined),
      });
    },
  },
  sillyTavern: {
    preview: async (
      data: Blob | ArrayBuffer | Uint8Array,
      contentType?: string,
      opts: SillyTavernImportOptions = {},
    ): Promise<SillyTavernPreviewResponse> => {
      const payload =
        typeof Blob !== 'undefined' && data instanceof Blob ? await data.arrayBuffer() : data;
      return rpc('library.sillyTavern.preview', {
        data: payload,
        contentType:
          contentType ??
          (typeof Blob !== 'undefined' && data instanceof Blob ? data.type || undefined : undefined),
        mode: opts.mode,
        lorebook: opts.lorebook,
        name: opts.name,
      });
    },
    import: async (
      data: Blob | ArrayBuffer | Uint8Array,
      contentType?: string,
      opts: SillyTavernImportOptions = {},
    ): Promise<SillyTavernImportResponse> => {
      const payload =
        typeof Blob !== 'undefined' && data instanceof Blob ? await data.arrayBuffer() : data;
      return rpc('library.sillyTavern.import', {
        data: payload,
        contentType:
          contentType ??
          (typeof Blob !== 'undefined' && data instanceof Blob ? data.type || undefined : undefined),
        mode: opts.mode,
        lorebook: opts.lorebook,
        name: opts.name,
      });
    },
  },
};

export interface SillyTavernImportOptions {
  mode?: string;
  lorebook?: string;
  name?: string;
}

const adminApi = {
  accounts: {
    list: async (
      query?: Record<string, QueryValue | QueryValue[]>,
    ): Promise<Account[]> =>
      (await rpc<{ items: Account[] }>('admin.accounts.list', { query })).items,
    create: (body: CreateAccountRequestStrict): Promise<Account> =>
      rpc('admin.accounts.create', { body }),
    update: (id: string, body: UpdateAccountRequestStrict): Promise<Account> =>
      rpc('admin.accounts.update', { id, body }),
    delete: (id: string, body: DeleteAccountRequestStrict): Promise<EmptyResponse> =>
      rpc('admin.accounts.delete', { id, body }),
    invite: (id: string): Promise<InvitationResponse> =>
      rpc('admin.accounts.invite', { id }),
  },
  audit: {
    list: async (
      query?: Record<string, QueryValue | QueryValue[]>,
    ): Promise<AdminAuditEvent[]> =>
      (await rpc<{ items: AdminAuditEvent[] }>('admin.audit.list', { query })).items,
  },
  systemConfig: {
    get: (): Promise<SystemConfigResponse> => rpc('admin.systemConfig.get'),
    update: (body: SystemConfigPatchRequestStrict): Promise<SystemConfigPatchResponse> =>
      rpc('admin.systemConfig.update', { body }),
  },
  status: {
    get: (): Promise<SyscontrolStatus> => rpc('admin.status.get'),
  },
  controls: {
    restart: (): Promise<AdminOpsAcceptedResponse> => rpc('admin.restart'),
    relisten: (): Promise<AdminOpsAcceptedResponse> => rpc('admin.relisten'),
    kickAllSessions: (): Promise<KickAllSessionsResponse> => rpc('admin.sessions.kickAll'),
    rotateKey: (): Promise<RotateSigningKeyResponse> => rpc('admin.keys.rotate'),
    companion: (action: string): Promise<CompanionActionResponse> =>
      rpc('admin.companion.control', { action }),
  },
  backups: {
    list: async (): Promise<Backup[]> =>
      (await rpc<{ items: Backup[] }>('admin.backups.list')).items,
    get: (name: string): Promise<BackupDetailResponse> => rpc('admin.backups.get', { id: name }),
    create: async (): Promise<Backup> =>
      (await rpc<{ backup: Backup }>('admin.backups.create')).backup,
    delete: (name: string): Promise<EmptyResponse> => rpc('admin.backups.delete', { id: name }),
    restore: (name: string): Promise<RestoreStagedResponse> =>
      rpc('admin.backups.restore', { id: name }),
    pending: (): Promise<PendingBackupResponse> => rpc('admin.backups.pending.get'),
  },
};

const accountApi = {
  get: (): Promise<Account> => rpc('account.get'),
  password: {
    change: (body: ChangePasswordRequestStrict): Promise<EmptyResponse> =>
      rpc('account.password.change', { body }),
    clear: (body: ClearPasswordRequestStrict): Promise<EmptyResponse> =>
      rpc('account.password.clear', { body }),
  },
  sessions: {
    list: (): Promise<AccountSessionsResponse> => rpc('account.sessions.list'),
    revoke: async (id: string) =>
      (await rpc<{ revoked: AccountSessionsResponse['sessions'][number] }>(
        'account.sessions.revoke',
        { id },
      )).revoked,
    revokeOthers: () => rpc('account.sessions.revokeOthers'),
  },
};

const authApi = {
  status: (): Promise<AuthStatusResponse> => rpc('auth.status'),
  account: (): Promise<Account> => rpc('auth.account'),
  login: (body: LoginRequestStrict): Promise<SessionResponse> => rpc('auth.login', { body }),
  logout: (): Promise<EmptyResponse> => rpc('auth.logout'),
  setup: (body: SetupRequestStrict): Promise<SessionResponse> => rpc('auth.setup', { body }),
  inviteAccept: (body: AcceptInvitationRequestStrict): Promise<SessionResponse> =>
    rpc('auth.inviteAccept', { body }),
  stepUp: (body: StepUpRequestStrict): Promise<StepUpResponse> =>
    rpc('auth.stepUp', { body }),
  refresh: (): Promise<SessionResponse> => rpc('auth.refresh'),
  ping: (): Promise<HealthResponse> => rpc('health.ping'),
  capabilities: (): Promise<CapabilitiesResponse> => rpc('capabilities.get'),
};

export type EntityMediaKind = 'characters' | 'universes';

export interface MediaUploadRequest {
  file: Blob;
  filename?: string;
  mime?: string;
  tags?: string[];
  note?: string;
  field?: 'file' | 'image';
}

export interface MediaRawUploadRequest {
  data: Blob | ArrayBuffer | Uint8Array;
  contentType?: string;
  tags?: string[];
  note?: string;
}

const mediaApi = {
  list: (
    kind: EntityMediaKind,
    id: string,
  ): Promise<EntityMediaAssetResponse[]> =>
    rpc(kind === 'characters' ? 'library.characters.media.list' : 'library.universes.media.list', {
      id,
    }),
  upload: async (
    kind: EntityMediaKind,
    id: string,
    input: MediaUploadRequest,
  ): Promise<EntityMediaAssetResponse> => {
    const bytes = await input.file.arrayBuffer();
    return rpc('media.upload', {
      kind,
      id,
      raw: false,
      bytes,
      mime: input.mime ?? input.file.type ?? 'application/octet-stream',
      filename: input.filename,
      field: input.field,
      tags: input.tags,
      note: input.note,
    });
  },
  uploadRaw: async (
    kind: EntityMediaKind,
    id: string,
    input: MediaRawUploadRequest,
  ): Promise<EntityMediaAssetResponse> => {
    const payload =
      typeof Blob !== 'undefined' && input.data instanceof Blob
        ? await input.data.arrayBuffer()
        : input.data;
    return rpc('media.upload', {
      kind,
      id,
      raw: true,
      bytes: payload,
      contentType:
        input.contentType ??
        (typeof Blob !== 'undefined' && input.data instanceof Blob
          ? input.data.type || undefined
          : undefined),
      tags: input.tags,
      note: input.note,
    });
  },
  update: (
    kind: EntityMediaKind,
    id: string,
    assetId: string,
    body: EntityMediaUpdateRequestStrict,
  ): Promise<EntityMediaAssetResponse> =>
    rpc('media.update', { kind, id, assetId, body }),
  delete: (
    kind: EntityMediaKind,
    id: string,
    assetId: string,
    body: LibraryDeleteRequestStrict,
  ): Promise<EmptyResponse> => rpc('media.delete', { kind, id, assetId, body }),
  bytes: async (kind: EntityMediaKind, id: string, assetId: string): Promise<Blob> => {
    const res = await rpc<{ bytes: ArrayBuffer; contentType: string }>('media.bytes', {
      kind,
      id,
      assetId,
    });
    return new Blob([res.bytes], { type: res.contentType });
  },
};

const recordsApi = {
  list: listRecords,
  get: getRecord,
  create: createRecord,
  update: updateRecord,
  delete: deleteRecord,
};

const BOOTING_STATUS: SyncStatus = {
  state: 'booting',
  capabilities: null,
  authStatus: null,
  account: null,
  authMode: null,
  hasAccounts: false,
  setupAllowed: false,
  needsSetup: false,
  error: null,
  online: true,
  updatedAt: 0,
};

const status$: Observable<SyncStatus> = fromLiveQuery(async () => {
  const row = await db.meta.get(META_SYNC_STATUS);
  return (row?.value as SyncStatus | undefined) ?? BOOTING_STATUS;
}).pipe(
  distinctUntilChanged(
    (a, b) =>
      a.updatedAt === b.updatedAt &&
      a.state === b.state &&
      a.online === b.online &&
      a.error === b.error,
  ),
);

async function connect(): Promise<SyncStatus> {
  const client = connectWorkerClient();
  return client.rpc<SyncStatus>('boot.status');
}

export const sync = {
  connect,
  status$,
  nudgeOutbox,
  isSupported: isSharedWorkerSupported,
  retryFailed: retryFailedOutbox,
  discardFailed: discardFailedOutbox,
  outbox: {
    retryFailed: retryFailedOutbox,
    discardFailed: discardFailedOutbox,
  },

  // auth / account
  ...authApi,
  auth: authApi,
  account: accountApi,

  // chats
  ...chatsApi,
  chats: chatsApi,

  // actions
  submitChatAction,
  sendChat,
  regenerateChat,
  continueChat,
  partyChat,
  imageChat,
  imageRegenerateChat,
  characterImage,
  universeImage,
  stopChat,
  cancelChat: stopChat,
  stopAndSendChat,
  submitAction,
  guidedCancel,

  // jobs
  getJob: (jobId: string): Promise<JobResponse> => rpc('jobs.get', { jobId }),
  attachJob: (jobId: string): Promise<JobResponse> => rpc('jobs.attach', { jobId }),

  // ui-state
  readUiState,
  writeUiStateValue,
  writeUiStatePatch,
  deleteUiStateRow,
  deleteUiStateNamespace,

  // records
  listRecords,
  getRecord,
  createRecord,
  updateRecord,
  deleteRecord,
  records: recordsApi,

  // grouped wrappers
  providers: providersApi,
  profile: profileApi,
  defaults: defaultsApi,
  prompting: {
    tokens: promptedTokensApi,
    shares: (body: ShareDraftRequestStrict): Promise<ShareDraftResponse> =>
      rpc('scroll.shares', { body }),
  },
  settings: settingsApi,
  guided: guidedApi,
  library: libraryApi,
  admin: adminApi,
  media: mediaApi,

  // drafts (local-only)
  setDraft,
  getDraft,
  getDraftDoc,
  clearDraft,

  // observables
  observeChats,
  observeChat,
  observeChatRows,
  observeChatImages,
  observeLive,
  observeLiveForChat,
  observeJobs,
  observeChatJobs,
  observeJob,
  observeOutbox,
  observeOutboxGroup,
  observeUiState,
  observeUiStateRow,
  observeRecords,
  observeRecord,
  observeExtensions,
  observeMeta,
  observeUiStateHydrated,
  observeDraft,
};

export type SyncFacade = typeof sync;

// Re-export store-facing domain types without importing contracts.
export type {
  ChatDoc,
  RowDoc,
  ImageDoc,
  JobDoc,
  LiveDoc,
  DraftDoc,
  UiStateDoc,
  RecordDoc,
  ExtensionDoc,
  LiveStageDoc,
  LiveArtifactDoc,
  GuidedArtifactRow,
  StageState,
} from './db';
export type { ChatStateResponse as ChatState } from '../contracts/wire.generated';
export type {
  Chat,
  ChatRow,
  ChatImageUpdateRequestStrict,
  ChatImageAnchorRequestStrict,
  ChatImageMoveRequestStrict,
  ChatImageMoveNeighbor,
  ChatImageGroupDeleteResponse,
  ChatImageResponse,
  ChatImagesResponse,
  ChatRowsResponse,
  ChatSettings,
  ChatStage,
  ChatStateResponse,
  ChatExtensionsResponse,
  ChatListResponse,
  ChatLorebook,
  ChatLorebookEntry,
  ChatLorebookResponse,
  ChatLorebooksResponse,
  JobResponse,
  ActionResponse,
  ActionOwner,
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
  Party,
  StarredListResponse,
  StarredNote,
  CommandsResult,
  Card,
  Sheet,
  Book,
  EntryRecord,
  PromptbookEntry,
  QuickReply,
  ConnectionDTO,
  APIDTO,
  SecretDTO,
  Backup,
  BackupDetailResponse,
  FileInfo,
  JSONBundle,
  BundleImportResponse,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  GuidedCatalogResponse,
  GuidedPreviewResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexResponse,
  DefaultsResponse,
  TemplatesResponse,
  SystemConfigResponse,
  SyscontrolStatus,
  UIStateRow,
  UIStateReadResponse,
} from '../contracts/wire.generated';
export type { ActionSubmitResult } from './rpc-methods';
export type { OutboxRow } from './outbox';
export type {
  UiStateAddress,
  UiStateReadOptions,
  UiStateWriteOptions,
  UiStateWriteResult,
} from './ui-state';
export type { RecordKind, KnownRecordKind } from './records';
export type { RecordDoc as MirrorRecordDoc } from './db';
export type { SyncStatus, RpcRequest, RpcResponse } from './worker-rpc';
export type { ApiErrorShape, ContractErrorShape, RpcErrorShape } from './transport';
