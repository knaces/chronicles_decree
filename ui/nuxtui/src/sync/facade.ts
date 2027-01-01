import { liveQuery } from 'dexie';
import { BehaviorSubject, Observable, combineLatest, distinctUntilChanged, filter, firstValueFrom, map } from 'rxjs';
import { randomToken } from '../shared/ids';
import { UI_ID } from '../shared/ui-id';
import type { EmptyResponse, JsonObject, JsonValue } from '../contracts/common';
import type {
  AcceptInvitationRequestStrict,
  AccountMediaResponse,
  Account,
  AccountStatsResponse,
  AccountUsageResponse,
  AdminLoadResponse,
  AudioDeleteResponse,
  SignOutAccountResponse,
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
  DatabaseSummary,
  SharedExportRequestStrict,
  Card,
  CardInputStrict,
  ChangePasswordRequestStrict,
  PublicLinkCreateRequestStrict,
  PublicLinkCreatedResponse,
  PublicLinksResponse,
  VectorStatus,
  CharacterUpdateRequestStrict,
  ClearPasswordRequestStrict,
  Chat,
  CacheIntentRequestStrict,
  ChatBranchRequestStrict,
  ChatCreateRequestStrict,
  ChatDeleteRequestStrict,
  ChatExpressionsResponse,
  ChatExtensionsResponse,
  ChatImageAnchorRequestStrict,
  ChatImageGroupDeleteResponse,
  ChatImageMoveRequestStrict,
  ChatImageResponse,
  ChatImageUpdateRequestStrict,
  ChatImagesResponse,
  ChatLorebookEntry,
  ChatLorebookEntryCreateRequestStrict,
  ChatLorebookEntryDeleteRequestStrict,
  ChatLorebookEntryUpdateRequestStrict,
  ChatLorebookResponse,
  LorebookEntryDeleteResponse,
  ChatRow,
  ChatRowDeleteRangeRequestStrict,
  ChatRowDeleteRequestStrict,
  ChatRowEditRequestStrict,
  ChatRowCompressedRequestStrict,
  ChatRowCompressedResponse,
  ChatRowHiddenRequestStrict,
  ChatRowVariantRequestStrict,
  ChatRowMoveRequestStrict,
  ChatRowsResponse,
  ChatSearchResponse,
  ChatSettings,
  ChatSettingsPatchRequestStrict,
  ChatUpdateRequestStrict,
  CommandsResult,
  CompanionActionResponse,
  HomeAccessRequestStrict,
  HomeaccessStatus,
  ServerSetup,
  CompressionClaimRequestStrict,
  CompressionPreviewRequestStrict,
  ProblemReportRequestStrict,
  ProblemReportResponse,
  CompressionPreviewResponse,
  CompressionAgainResponse,
  CompressionClaimResult,
  CompressionReleaseRequestStrict,
  CompressionWriteRequestStrict,
  CompressionWriteResponse,
  ConnectionDTO,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  ConnectionReplaceRequestStrict,
  ConnectionMadeTodayResponse,
  TrackKeepRequestStrict,
  TrackPromptRequestStrict,
  TrackPromptResponse,
  ConnectionUsesResponse,
  CreateAccountRequestStrict,
  DefaultsResponse,
  DeleteAccountRequestStrict,
  DeleteRequestStrict,
  CardPicturePromptRequestStrict,
  AvatarQueryStrict,
  CardPrompt,
  PictureAvatarsResponse,
  EntityAvatarsResponse,
  EntityMediaAssetResponse,
  EntityMediaUpdateRequestStrict,
  ExtensionPreviewRequestStrict,
  EntityMediaTagsRequestStrict,
  MusicState,
  SoundStrict,
  EntitySource,
  EntitySourceResponse,
  EntityMediaReorderRequestStrict,
  EntryInputStrict,
  EntryRecord,
  FileInfo,
  GuidedCatalogResponse,
  GuidedPageResponse,
  GuidedPreviewRequestStrict,
  GuidedPreviewResponse,
  GuidedSource,
  HealthResponse,
  InvitationResponse,
  JSONBundle,
  KickAllSessionsResponse,
  LibraryDeleteRequestStrict,
  LinkImportRequestStrict,
  LoginRequestStrict,
  LookupResponse,
  TriedModel,
  LorebookDetailResponse,
  LorebookEntriesReorderRequestStrict,
  LorebookEntryUpdateRequestStrict,
  LorebookUpdateRequestStrict,
  ModelsResponse,
  ProvidersResponse,
  VoicesResponse,
  ImageChoicesResponse,
  Party,
  PartyPutRequestStrict,
  PartyRenameRequestStrict,
  PendingBackupResponse,
  ProfileConfigPatchRequestStrict,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexPutRequestStrict,
  ProfileRegexResponse,
  ProfileExportRequestStrict,
  ProfileFilePreview,
  ProfileImportResult,
  ProfileResetRequestStrict,
  ProfileResetResponse,
  PromptCommandsRequestStrict,
  PromptContextResponse,
  PromptPayloadRequestStrict,
  PromptPayloadResponse,
  UsageDetail,
  UsageOverview,
  UsageSummaryResponse,
  PromptDisplayRequestStrict,
  PromptDisplayResponse,
  PromptTokensRequestStrict,
  PromptTokensResponse,
  PromptbookEntry,
  PromptbookInputStrict,
  PromptbookUpdateRequestStrict,
  ChatGPTAttemptResponse,
  ChatGPTSignInsResponse,
  ChatGPTSignOutResponse,
  ChatGPTStartRequestStrict,
  PutSecretRequestStrict,
  QuickReply,
  QuickReplyReorderRequestStrict,
  QuickReplyUpdateRequestStrict,
  QuickreplyInputStrict,
  RestoreStagedResponse,
  RevokeOtherSessionsResponse,
  RevokeSessionResponse,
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
  StarredEntry,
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
  UniverseUpdateRequestStrict,
  UpdateAccountRequestStrict,
  UIsResponse,
} from '../contracts/wire.generated';
import type {
  ChatDoc,
  DocumentRunDoc,
  DraftDoc,
  ExtensionDoc,
  ImageDoc,
  JobDoc,
  LiveDoc,
  RecordDoc,
  RowDoc,
  UiStateDoc,
} from './db';
import {
  db,
  META_LAST_ACTIVE,
  closeDatabases,
  metaTable,
  META_LAST_VIEWED,
  META_SYNC_STATUS,
  META_UI_STATE_HYDRATED,
  META_WORKER_HEARTBEAT,
  setMeta,
} from './db';
import { onPageVisibility, pageVisible } from '../shared/page-visibility';
import {
  deleteUiStateRow as localDeleteUiStateRow,
  retryFailedUiStateRow,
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
  isSaveRow,
  retryFailed as outboxRetryFailed,
  withdrawUnsent,
} from './outbox';
import type { OutboxRow } from './outbox';
import {
  connectWorkerClient,
  getWorkerClient,
  isSharedWorkerSupported,
} from './worker-client';
import type { WorkerClient } from './worker-client';
import {
  cancelPayload,
  enqueueInSession,
  dropNoteText,
  noteEdits,
  queueAction,
  queueNoteText,
  queueSave,
  queueStop,
  queueStopAndSend,
  saveResult,
} from './actions';
import type { ActionSubmitResult, NoteEdit, NoteWrite } from './actions';
import {
  CONNECTION_TICK_MS,
  VIEWED_REFRESH_MS,
  createConnectionWatch,
  parseWorkerHeartbeat,
} from './worker-heartbeat';
import type { WorkerHeartbeat } from './worker-heartbeat';
import { normalizeSyncStatus } from './worker-rpc';
import type { LogoutReason, LogoutResult, SyncStatus } from './worker-rpc';
import type { ProfileLeftOut } from './left-out';
import type { RecordKind } from './records';
import {
  partyRunKey,
  holdPartyForVoice,
  partyVoiceKey,
  pausePartyRun,
  releasePartyVoice,
  skipPartyGap,
  resumePartyRun,
  startPartyRun,
  watchPartyChat,
} from './party-conductor';
import type { PartyRun } from '../shared/party-run';
import { countRead, reading$ } from './reading';
import { entityMediaBytesUrl, sharedFileDownloadUrl, templatePictureUrl } from './transport';
import type { EntityMediaKind, QueryValue } from './transport';
import type { TrackKind } from '../shared/entity-kinds';
import type { ActionRouteId } from './transport';
import type { DirectMethodId, QueuedMethodId } from './rpc-contract';

// Facade consumed by Pinia stores. What a window shows comes from Dexie
// (`observe*`, RxJS over liveQuery); what it changes goes into the outbox in
// Dexie (`queued`, actions, UI state), which the worker sends. `rpc` asks the
// worker directly: refreshes that fill Dexie, and what must not be stored or
// sent later (reasons in ddecr_uiinternals.1 section 3). Never imports
// stores/views/components/design.

let bridgedWorkerClient: WorkerClient | null = null;
const clientStatusSubject = new BehaviorSubject<SyncStatus | null>(null);

function bridgeWorkerClient(client: WorkerClient): WorkerClient {
  if (bridgedWorkerClient !== client) {
    bridgedWorkerClient = client;
    clientStatusSubject.next(client.latestStatus);
    client.onStatus((status) => {
      clientStatusSubject.next(status);
    });
  }
  return client;
}

function rpc<T = unknown>(method: DirectMethodId, params?: unknown): Promise<T> {
  return countRead(method, bridgeWorkerClient(getWorkerClient()).rpc<T>(method, params));
}

function nudgeOutbox(): void {
  if (!isSharedWorkerSupported()) return;
  bridgeWorkerClient(getWorkerClient()).nudgeOutbox();
}

/** Wake the worker for the rows `stored` just wrote. */
async function nudged<T>(stored: Promise<T>): Promise<T> {
  const result = await stored;
  nudgeOutbox();
  return result;
}

/**
 * Save one of the `QUEUED_METHOD_IDS` through the outbox and wait for the
 * answer. `group` names the lane: saves in it run in order.
 */
async function queued<T = unknown>(
  method: QueuedMethodId,
  params: Record<string, unknown>,
  { group }: { group: string },
): Promise<T> {
  return saveResult<T>(await nudged(queueSave(method, params, group)));
}

/** Saves of one record share a group. */
const saveOf = (kind: string, id: string) => ({ group: `record:${kind}:${id}` });

/**
 * Saves inside a chat share its lane, beside the one of its replies. Deleting
 * the chat drops what is left in it, so the delete itself goes by `saveOf`.
 */
const inChat = (chatId: string) => ({ group: `chat:${chatId}:saves` });

async function retryFailedOutbox(seq: number): Promise<boolean> {
  const row = await db.outbox.get(seq);
  if (!row) return false;
  if (row.intentKind === 'uistate-patch' || row.intentKind === 'uistate-put') {
    // UI-state CAS intents must refresh the server revision and mirror before
    // requeueing; a failed refresh propagates and leaves the row failed.
    const retried = await retryFailedUiStateRow(seq);
    if (retried) nudgeOutbox();
    return retried;
  }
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

function observeNoteEdits(chatId: string): Observable<NoteEdit[]> {
  return fromLiveQuery(() => noteEdits(chatId));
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

/** The queue without saves on their way: those belong to the window that waits. */
function observeOutbox() {
  return fromLiveQuery(() =>
    db.outbox
      .orderBy('seq')
      .filter((row) => !isSaveRow(row) || row.state === 'failed')
      .toArray(),
  );
}

function observeUiState(namespace?: string): Observable<UiStateDoc[]> {
  return fromLiveQuery(async () => {
    const rows = await db.uiState.filter((row) => row.ui === UI_ID).toArray();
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
  return fromLiveQuery(() => db.uiState.get([UI_ID, namespace, key, scope])).pipe(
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
    const row = await metaTable(key).get(key);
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

async function getDraft(chatId: string): Promise<string> {
  const doc = await db.drafts.get(draftKey(chatId));
  return doc?.text ?? '';
}

async function clearDraft(chatId: string): Promise<void> {
  await db.drafts.delete(draftKey(chatId));
}

/** Drafts holding a message that a restore kept from being sent. */
function observeUnsentDrafts(): Observable<DraftDoc[]> {
  return fromLiveQuery(() => db.drafts.filter((doc) => doc.unsent === true).toArray());
}

/** The user can reach or has seen the unsent text: from now on a plain draft. */
async function settleUnsentDraft(chatId: string): Promise<void> {
  await db.drafts.update(draftKey(chatId), { unsent: undefined });
}

// --- Party chat runs (local-only; the sync worker carries them out) -----------

const partyRunApi = {
  observe: (chatId: string): Observable<PartyRun | undefined> => observeMeta<PartyRun>(partyRunKey(chatId)),
  start: startPartyRun,
  resume: resumePartyRun,
  pause: pausePartyRun,
  skipGap: skipPartyGap,
  watch: watchPartyChat,
  holdForVoice: holdPartyForVoice,
  releaseVoice: releasePartyVoice,
  /** Until when a voice holds the break. */
  observeVoice: (chatId: string): Observable<number | undefined> => observeMeta<number>(partyVoiceKey(chatId)),
};

// --- Document runs (local-only) ---------------------------------------------

// Every window has a copy of a run, so a change names the revision it is made
// from and is refused when another window wrote or deleted the run since.

async function getDocumentRun(key: string): Promise<DocumentRunDoc | null> {
  return (await db.documentRuns.get(key)) ?? null;
}

/** The new revision; null when refused. `from` is undefined for a new run. */
async function putDocumentRun(key: string, data: JsonValue, from?: string): Promise<string | null> {
  return db.transaction('rw', db.documentRuns, async () => {
    if ((await db.documentRuns.get(key))?.revision !== from) return null;
    const revision = randomToken();
    await db.documentRuns.put({ key, revision, data, updatedAt: Date.now() });
    return revision;
  });
}

/** False when refused; a run that is gone already counts as deleted. */
async function deleteDocumentRun(key: string, from?: string): Promise<boolean> {
  return db.transaction('rw', db.documentRuns, async () => {
    const stored = await db.documentRuns.get(key);
    if (stored && stored.revision !== from) return false;
    await db.documentRuns.delete(key);
    return true;
  });
}

// --- UI-state (optimistic local + outbox nudge) -----------------------------

async function readUiState(options: UiStateReadOptions = {}): Promise<UIStateReadResponse> {
  return rpc<UIStateReadResponse>('uiState.read', {
    scopes: options.scopes,
    selectors: options.selectors,
    replace: options.replace ?? true,
  });
}

function writeUiStateValue(
  address: UiStateAddress,
  value: JsonValue,
  options?: UiStateWriteOptions,
): Promise<UiStateWriteResult> {
  return nudged(enqueueInSession(() => localWriteUiStateValue(address, value, options)));
}

function writeUiStatePatch(
  address: UiStateAddress,
  patch: JsonObject,
  options?: UiStateWriteOptions,
): Promise<UiStateWriteResult> {
  return nudged(enqueueInSession(() => localWriteUiStatePatch(address, patch, options)));
}

function deleteUiStateRow(address: UiStateAddress) {
  return nudged(enqueueInSession(() => localDeleteUiStateRow(address)));
}

// --- Actions ----------------------------------------------------------------

export interface ChatActionOptions {
  idempotencyKey?: string;
  clientIntentId?: string;
  group?: string;
  /** The text of this send is the chat's draft. */
  fromDraft?: boolean;
  /** Wait until the server has this action. */
  afterMessageKey?: string;
}

function submitChatAction(
  chatId: string,
  type: string,
  payload: JsonObject = {},
  options: ChatActionOptions = {},
): Promise<ActionSubmitResult> {
  const intentId = options.clientIntentId ?? randomToken();
  return submitAction('chats.actions.submit', { id: chatId }, { type, payload }, {
    ...options,
    idempotencyKey: options.idempotencyKey ?? `chat:${chatId}:${type}:${intentId}`,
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

export interface SpeechPreviewPayload {
  connection_id: string;
  /** Empty: the connection's own voice. */
  voice?: string;
  /** At most 300 characters; empty: the server's sample sentence. */
  text?: string;
}

/** What became of a queued action: its queue row and, once it started, its job. */
export interface ActionProgress {
  row?: OutboxRow;
  job?: JobDoc;
}

function observeAction(messageKey: string): Observable<ActionProgress> {
  return fromLiveQuery(async () => {
    const row = await db.outbox.where('messageKey').equals(messageKey).first();
    return { row, job: row?.jobId ? await db.jobs.get(row.jobId) : undefined };
  });
}

/** Read one message aloud; the parts arrive as `audio` artifacts of the job. */
function speakRow(chatId: string, rowId: string): Promise<ActionSubmitResult> {
  return submitChatAction(chatId, 'speech', { row_id: rowId });
}

/** Let the rewording model write one reply again; the text joins it as a swipe. */
function rewordRow(chatId: string, rowId: string, direction: string): Promise<ActionSubmitResult> {
  return submitChatAction(chatId, 'reword', { row_id: rowId, ...(direction ? { direction } : {}) });
}

/** Draft the user's next message; the text arrives as the job's `draft` artifact. */
function draftMessage(chatId: string, text: string): Promise<ActionSubmitResult> {
  return submitChatAction(chatId, 'draft', { text });
}

/** Let a speech connection say a short text. Every submit is a new paid call. */
function previewVoice(payload: SpeechPreviewPayload): Promise<ActionSubmitResult> {
  return submitAction('guided.actions.submit', {}, { type: 'speech.preview', payload: { ...payload } });
}

/** What one track is made from; the server takes a prompt, or moods and words. */
export interface MusicPayload {
  prompt?: string;
  words?: string;
  name?: string;
  moods?: string[];
  categories?: string[];
  seconds?: number;
  connection_id?: string;
}

/** Have a track made for the user's own music, or with an id for that universe. */
function makeTrack(universeId: string | null, payload: MusicPayload): Promise<ActionSubmitResult> {
  const envelope = { type: 'music.generate', payload: { ...payload } };
  return universeId === null
    ? submitAction('guided.actions.submit', {}, envelope)
    : submitAction('universes.actions.submit', { id: universeId }, envelope);
}

/** The sound of a finished preview; the server keeps only the newest few. */
async function previewSound(id: string): Promise<Blob> {
  const res = await rpc<{ bytes: ArrayBuffer; contentType: string }>('speech.previews.bytes', { id });
  return new Blob([res.bytes], { type: res.contentType });
}

/**
 * Stop one action by its message: the audio of `speakRow`, a `draftMessage`, or
 * a `previewVoice` when no chat is given. The cancel must name its action, or the server would stop the oldest
 * other one instead, so it waits until the action is known.
 */
async function stopAction(chatId: string | null, messageKey: string): Promise<void> {
  if (await withdrawUnsent(messageKey)) return;
  const { row, job } = await firstValueFrom(
    observeAction(messageKey).pipe(
      filter(({ row, job }) => !row || row.state === 'done' || row.state === 'failed' || !!job?.action_id),
    ),
  );
  if (!row || row.state === 'done' || row.state === 'failed') return;
  const actionId = job!.action_id;
  if (chatId === null) await guidedCancel({ actionId });
  else await submitChatAction(chatId, 'cancel', { action_id: actionId });
}

/** `actionId` names the action to cancel; without it the server takes the oldest live one. */
function stopChat(
  chatId: string,
  options: ChatActionOptions & { actionId?: string } = {},
): Promise<ActionSubmitResult> {
  const intentId = options.clientIntentId ?? randomToken();
  return nudged(
    queueStop({
      chatId,
      actionId: options.actionId,
      messageKey: options.idempotencyKey ?? `chat:${chatId}:cancel:${intentId}`,
      group: options.group,
    }),
  );
}

function stopAndSendChat(
  chatId: string,
  payload: JsonObject,
  options: ChatActionOptions & { actionId?: string } = {},
): Promise<{ cancel: ActionSubmitResult; send: ActionSubmitResult }> {
  const intentId = options.clientIntentId ?? randomToken();
  const sendKey = options.idempotencyKey ?? `chat:${chatId}:send:${intentId}`;
  return nudged(
    queueStopAndSend(
      { chatId, actionId: options.actionId, messageKey: `chat:${chatId}:cancel:${intentId}` },
      { payload, messageKey: sendKey, group: options.group, fromDraft: options.fromDraft },
    ),
  );
}

function submitAction(
  routeId: ActionRouteId,
  routeParams: Record<string, string | number>,
  envelope: { type: string; payload: JsonObject },
  options: ChatActionOptions & { chatId?: string; about?: JsonObject } = {},
): Promise<ActionSubmitResult> {
  return nudged(
    queueAction({
      routeId,
      routeParams,
      ...envelope,
      messageKey: options.idempotencyKey ?? `action:${envelope.type}:${randomToken()}`,
      group: options.group,
      chatId: options.chatId,
      fromDraft: options.fromDraft,
      afterMessageKey: options.afterMessageKey,
      about: options.about,
    }),
  );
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

function guidedCancel(
  options: ChatActionOptions & { actionId?: string } = {},
): Promise<ActionSubmitResult> {
  return submitAction(
    'guided.actions.submit',
    {},
    { type: 'cancel', payload: cancelPayload(options.actionId) },
    { ...options, idempotencyKey: options.idempotencyKey ?? `guided:cancel:${randomToken()}` },
  );
}

// --- Chats / rows / jobs wrappers ------------------------------------------

function queryOf(
  query?: Record<string, string | number | boolean | null | undefined>,
): Record<string, QueryValue | QueryValue[]> | undefined {
  return query;
}

const chatLorebookApi = {
  get: (chatId: string): Promise<ChatLorebookResponse> => rpc('chats.lorebook.get', { chatId }),
  export: (chatId: string): Promise<JSONBundle> => rpc('chats.lorebook.export', { chatId }),
  copy: (chatId: string): Promise<BundleImportResponse> => rpc('chats.lorebook.copy', { chatId }),
  entries: {
    create: (chatId: string, body: ChatLorebookEntryCreateRequestStrict): Promise<ChatLorebookEntry> =>
      rpc('chats.lorebook.entries.create', { chatId, body }),
    update: (
      chatId: string,
      entryId: string,
      body: ChatLorebookEntryUpdateRequestStrict,
    ): Promise<ChatLorebookEntry> =>
      queued('chats.lorebook.entries.update', { chatId, entryId, body }, inChat(chatId)),
    delete: (
      chatId: string,
      entryId: string,
      body: ChatLorebookEntryDeleteRequestStrict,
    ): Promise<LorebookEntryDeleteResponse> =>
      queued('chats.lorebook.entries.delete', { chatId, entryId, body }, inChat(chatId)),
  },
};

const chatsApi = {
  list: (): Promise<{ chats: Chat[] }> => rpc('chats.list'),
  create: (body: ChatCreateRequestStrict): Promise<Chat> => rpc('chats.create', { body }),
  get: (id: string): Promise<Chat> => rpc('chats.get', { id }),
  update: (id: string, body: ChatUpdateRequestStrict): Promise<Chat> =>
    queued('chats.update', { id, body }, inChat(id)),
  delete: (id: string, body: ChatDeleteRequestStrict): Promise<EmptyResponse> =>
    queued('chats.delete', { id, body }, saveOf('chat', id)),
  /** Read the chat from the server into Dexie; views show it from there. */
  open: (id: string): Promise<void> => rpc('chats.open', { id }),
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
  ): Promise<ChatRow> => queued('rows.update', { chatId, rowId, body }, inChat(chatId)),
  deleteRow: (
    chatId: string,
    rowId: string,
    body: ChatRowDeleteRequestStrict,
  ): Promise<EmptyResponse> => queued('rows.delete', { chatId, rowId, body }, inChat(chatId)),
  deleteRowsRange: (
    chatId: string,
    body: ChatRowDeleteRangeRequestStrict,
  ): Promise<EmptyResponse> => queued('rows.deleteRange', { chatId, body }, inChat(chatId)),
  moveRow: (
    chatId: string,
    rowId: string,
    body: ChatRowMoveRequestStrict,
  ): Promise<ChatRow> => queued('rows.move', { chatId, rowId, body }, inChat(chatId)),
  setRowHidden: (
    chatId: string,
    rowId: string,
    body: ChatRowHiddenRequestStrict,
  ): Promise<ChatRow> => queued('rows.hidden', { chatId, rowId, body }, inChat(chatId)),
  /** The short text older history sends in place of a message; "" when it has none. */
  compressedText: (chatId: string, rowId: string): Promise<ChatRowCompressedResponse> =>
    rpc('rows.compressed.get', { chatId, rowId }),
  setCompressedText: (chatId: string, rowId: string, text: string): Promise<ChatRowCompressedResponse> =>
    rpc('rows.compressed.set', { chatId, rowId, body: { text } satisfies ChatRowCompressedRequestStrict }),
  selectVariant: (
    chatId: string,
    rowId: string,
    body: ChatRowVariantRequestStrict,
  ): Promise<ChatRow> => queued('rows.variants.select', { chatId, rowId, body }, inChat(chatId)),
  removeVariant: (
    chatId: string,
    rowId: string,
    body: ChatRowVariantRequestStrict,
  ): Promise<ChatRow> => queued('rows.variants.remove', { chatId, rowId, body }, inChat(chatId)),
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
  ): Promise<StarredEntry> => rpc('chats.starred.create', { chatId, body }),
  starredUpdate: (
    chatId: string,
    noteId: string,
    body: StarredPatchRequestStrict,
  ): Promise<StarredEntry> => queued('chats.starred.update', { chatId, noteId, body }, inChat(chatId)),
  /** Keep a note's typed text; it is sent once the typing pauses. */
  starredWrite: (chatId: string, noteId: string, typed: NoteWrite): Promise<void> =>
    nudged(queueNoteText(chatId, noteId, typed)),
  starredForget: dropNoteText,
  starredDelete: (
    chatId: string,
    noteId: string,
    body: StarredDeleteRequestStrict,
  ): Promise<EmptyResponse> => queued('chats.starred.delete', { chatId, noteId, body }, inChat(chatId)),
  starredReorder: (
    chatId: string,
    body: StarredReorderRequestStrict,
  ): Promise<StarredListResponse> => queued('chats.starred.reorder', { chatId, body }, inChat(chatId)),
  music: (chatId: string): Promise<MusicState> => rpc('chats.music.get', { chatId }),
  /** Have a track made for a chat; the next reply does not wait for it. */
  makeMusic: (chatId: string, payload: MusicPayload): Promise<ActionSubmitResult> =>
    submitChatAction(chatId, 'music', { ...payload }),
  /** Move a track made in a chat to the user's own music. */
  keepTrack: (chatId: string, assetId: string, body: TrackKeepRequestStrict): Promise<EntityMediaAssetResponse> =>
    rpc('chats.music.keep', { chatId, assetId, body }),
  expressionsList: (chatId: string): Promise<ChatExpressionsResponse> =>
    rpc('chats.expressions.list', { chatId }),
  partyGet: (chatId: string): Promise<Party> => rpc('chats.party.get', { chatId }),
  partyUpdate: (chatId: string, body: PartyPutRequestStrict): Promise<Party> =>
    queued('chats.party.update', { chatId, body }, inChat(chatId)),
  /** Another name for a member in this chat; `tell` puts a line about it into the story. */
  partyRename: (chatId: string, memberId: string, body: PartyRenameRequestStrict): Promise<Party> =>
    rpc('chats.party.rename', { chatId, memberId, body }),
  /** Take the line about a new name out of the story, and the name with it. */
  undoRename: (chatId: string, rowId: string, memberId: string): Promise<ChatRow> =>
    rpc('rows.renames.delete', { chatId, rowId, memberId }),
  extensionsList: (chatId: string): Promise<ChatExtensionsResponse> =>
    rpc('chats.extensions.list', { chatId }),
  updateSettings: (
    chatId: string,
    body: ChatSettingsPatchRequestStrict,
  ): Promise<ChatSettings> =>
    queued('chats.settings.update', { chatId, body }, inChat(chatId)),
  contextPreview: (chatId: string): Promise<PromptContextResponse> =>
    rpc('chats.context.get', { chatId }),
  payloadPreview: (
    chatId: string,
    body: PromptPayloadRequestStrict,
  ): Promise<PromptPayloadResponse> => rpc('chats.payload.preview', { chatId, body }),
  usage: (chatId: string): Promise<UsageOverview> => rpc('chats.usage.get', { chatId }),
  usageCall: (chatId: string, callId: string): Promise<UsageDetail> =>
    rpc('chats.usage.call', { chatId, callId }),
  usageSummary: (): Promise<UsageSummaryResponse> => rpc('usage.summary', {}),
  /** Calls that belong to no chat (library cards, manual compression). */
  usageOther: (): Promise<UsageOverview> => rpc('usage.other', {}),
  usageOtherCall: (callId: string): Promise<UsageDetail> => rpc('usage.otherCall', { callId }),
  // Direct fire-and-forget presence intent (204); never queued in the outbox.
  cacheIntent: (chatId: string, body: CacheIntentRequestStrict): Promise<void> =>
    rpc<void>('chats.cacheIntent', { chatId, body }),
  updateImage: (
    chatId: string,
    imageId: string,
    body: ChatImageUpdateRequestStrict,
  ): Promise<ChatImageResponse> => queued('images.update', { chatId, imageId, body }, inChat(chatId)),
  deleteImage: (
    chatId: string,
    imageId: string,
    body: LibraryDeleteRequestStrict,
  ): Promise<EmptyResponse> => queued('images.delete', { chatId, imageId, body }, inChat(chatId)),
  deleteImageGroup: (
    chatId: string,
    imageId: string,
    body: LibraryDeleteRequestStrict,
  ): Promise<ChatImageGroupDeleteResponse> =>
    queued('images.groupDelete', { chatId, imageId, body }, inChat(chatId)),
  moveImage: (
    chatId: string,
    imageId: string,
    body: ChatImageMoveRequestStrict,
  ): Promise<ChatImageResponse> => queued('images.move', { chatId, imageId, body }, inChat(chatId)),
  reanchorImage: (
    chatId: string,
    imageId: string,
    body: ChatImageAnchorRequestStrict,
  ): Promise<ChatImageResponse> => queued('images.anchor', { chatId, imageId, body }, inChat(chatId)),
  lorebook: chatLorebookApi,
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
      (
        await queued<{ connection: ConnectionDTO }>(
          'providers.connections.update',
          { id, body },
          saveOf('connection', id),
        )
      ).connection,
    delete: (id: string, body: DeleteRequestStrict): Promise<EmptyResponse> =>
      queued('providers.connections.delete', { id, body }, saveOf('connection', id)),
    test: (id: string): Promise<TestConnectionResponse> =>
      rpc('providers.connections.test', { id }),
    /** How many pictures a connection made today. */
    madeToday: (id: string): Promise<ConnectionMadeTodayResponse> =>
      rpc('providers.connections.madeToday', { id }),
    /** The defaults and chats that name a connection. */
    uses: (id: string): Promise<ConnectionUsesResponse> =>
      rpc('providers.connections.uses', { id }),
    /** Gives all of them another connection of the same type. */
    replace: (id: string, body: ConnectionReplaceRequestStrict): Promise<ConnectionUsesResponse> =>
      rpc('providers.connections.replace', { id, body }),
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
    models: (apiId: string, type: string): Promise<ModelsResponse> =>
      rpc('providers.apis.models.list', { apiId, type }),
    voices: (apiId: string, model: string): Promise<VoicesResponse> =>
      rpc('providers.apis.voices.list', { apiId, model }),
    imageChoices: (apiId: string, model: string): Promise<ImageChoicesResponse> =>
      rpc('providers.apis.imageChoices.list', { apiId, model }),
    providers: (apiId: string, model: string): Promise<ProvidersResponse> =>
      rpc('providers.apis.providers.list', { apiId, model }),
  },
  chatgpt: {
    list: (): Promise<ChatGPTSignInsResponse> => rpc('providers.chatgpt.list'),
    start: (body: ChatGPTStartRequestStrict): Promise<ChatGPTAttemptResponse> =>
      rpc('providers.chatgpt.start', { body }),
    status: (id: string): Promise<ChatGPTAttemptResponse> => rpc('providers.chatgpt.status', { id }),
    finish: (id: string, address: string): Promise<ChatGPTAttemptResponse> =>
      rpc('providers.chatgpt.finish', { id, body: { address } }),
    cancel: (id: string): Promise<EmptyResponse> => rpc('providers.chatgpt.cancel', { id }),
    signOut: (name: string): Promise<ChatGPTSignOutResponse> => rpc('providers.chatgpt.signOut', { name }),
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
    tried: (): Promise<TriedModel[]> => rpc('providers.models.tried'),
  },
};

const profileApi = {
  config: {
    get: (): Promise<ProfileConfigResponse> => rpc('profile.config.get'),
    patch: (body: ProfileConfigPatchRequestStrict): Promise<ProfileConfigResponse> =>
      queued('profile.config.patch', { body }, saveOf('profile_config', 'default')),
  },
  effective: {
    get: (): Promise<ProfileEffectiveResponse> => rpc('profile.effective.get'),
  },
  regex: {
    get: (): Promise<ProfileRegexResponse> => rpc('profile.regex.get'),
    put: (body: ProfileRegexPutRequestStrict): Promise<ProfileRegexResponse> =>
      queued('profile.regex.put', { body }, saveOf('profile_regex', 'default')),
  },
  reset: (body: ProfileResetRequestStrict): Promise<ProfileResetResponse> =>
    rpc('profile.reset', { body }),
  file: {
    export: (body: ProfileExportRequestStrict): Promise<{ blob: Blob; name: string; leftOut: ProfileLeftOut | null }> =>
      rpc('profile.file.export', { body }),
    preview: (file: Blob): Promise<ProfileFilePreview> => rpc('profile.file.preview', { file }),
    import: (file: Blob, parts: string[], mode: string): Promise<ProfileImportResult> =>
      rpc('profile.file.import', { file, parts: parts.join(','), mode }),
  },
  seeds: {
    apply: () => rpc('profile.seeds.apply'),
    skip: () => rpc('profile.seeds.skip'),
    reimport: (body: import('../contracts/wire.generated').SeedsReimportRequestStrict) =>
      rpc<import('../contracts/wire.generated').SeedsReimportResponse>('profile.seeds.reimport', {
        body,
      }),
  },
};

const defaultsApi = {
  get: (): Promise<DefaultsResponse> => rpc<DefaultsResponse>('defaults.get'),
};

// Browser compression engine lease protocol (store-owned poll loop): thin
// validated-RPC delegations; claim returns leased candidates + browser
// settings, write lands compressed text through the server CAS path, and
// release frees a lease (204).
const compressionApi = {
  claim: (body: CompressionClaimRequestStrict): Promise<CompressionClaimResult> =>
    rpc('compression.claim', { body }),
  write: (body: CompressionWriteRequestStrict): Promise<CompressionWriteResponse> =>
    rpc('compression.write', { body }),
  release: (body: CompressionReleaseRequestStrict): Promise<void> =>
    rpc<void>('compression.release', { body }),
  // Has compressed texts written again under the settings of now.
  again: (): Promise<CompressionAgainResponse> => rpc('compression.again'),
  // Compresses one text for review; stores nothing.
  preview: (body: CompressionPreviewRequestStrict): Promise<CompressionPreviewResponse> =>
    rpc('compression.preview', { body }),
};

const promptedTokensApi = {
  count: (body: PromptTokensRequestStrict): Promise<PromptTokensResponse> =>
    rpc('prompting.tokens', { body }),
};

const extensionsApi = {
  /** Shows an unsaved definition's starting values; stores nothing. */
  preview: (body: ExtensionPreviewRequestStrict): Promise<ChatExtensionsResponse> =>
    rpc('extensions.preview', { body }),
};

const guidedApi = {
  /** Reads one public web page as text; nothing is stored. */
  page: (url: string): Promise<GuidedPageResponse> => rpc('guided.page', { body: { url } }),
  get: (): Promise<GuidedCatalogResponse> => rpc('guided.get'),
  preview: (body: GuidedPreviewRequestStrict): Promise<GuidedPreviewResponse> =>
    rpc('guided.preview', { body }),
  /** `about` names what the draft is for; it stays in this browser. */
  card: (
    payload: GuidedCardPayload,
    idempotencyKey?: string,
    about?: JsonObject,
  ): Promise<ActionSubmitResult> =>
    submitAction(
      'guided.actions.submit',
      {},
      { type: 'card', payload: payload as unknown as JsonObject },
      { idempotencyKey: idempotencyKey ?? `guided:card:${randomToken()}`, about },
    ),
  cancel: (idempotencyKey?: string): Promise<ActionSubmitResult> =>
    guidedCancel({ idempotencyKey }),
};

export interface GuidedCardPayload {
  kind: string;
  brief: string;
  template?: string;
  schema?: string;
  connection_id?: string;
  context?: string;
  sources?: GuidedSource[];
  web_search?: boolean;
  style?: string;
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
      (await queued<{ universe: Card }>('library.universes.update', { id, body }, saveOf('universe', id)))
        .universe,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      queued('library.universes.delete', { id, body }, saveOf('universe', id)),
  },
  characters: {
    list: async (): Promise<Sheet[]> =>
      (await rpc<{ items: Sheet[] }>('library.characters.list')).items,
    get: async (id: string): Promise<Sheet> =>
      (await rpc<{ character: Sheet }>('library.characters.get', { id })).character,
    create: async (body: SheetInputStrict): Promise<Sheet> =>
      (await rpc<{ character: Sheet }>('library.characters.create', { body })).character,
    update: async (id: string, body: CharacterUpdateRequestStrict): Promise<Sheet> =>
      (await queued<{ character: Sheet }>('library.characters.update', { id, body }, saveOf('character', id)))
        .character,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      queued('library.characters.delete', { id, body }, saveOf('character', id)),
  },
  lorebooks: {
    list: async (): Promise<Book[]> =>
      (await rpc<{ items: Book[] }>('library.lorebooks.list')).items,
    get: (id: string): Promise<LorebookDetailResponse> =>
      rpc('library.lorebooks.get', { id }),
    create: async (body: BookInputStrict): Promise<Book> =>
      (await rpc<{ lorebook: Book }>('library.lorebooks.create', { body })).lorebook,
    update: async (id: string, body: LorebookUpdateRequestStrict): Promise<Book> =>
      (await queued<{ lorebook: Book }>('library.lorebooks.update', { id, body }, saveOf('lorebook', id)))
        .lorebook,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      queued('library.lorebooks.delete', { id, body }, saveOf('lorebook', id)),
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
        queued(
          'library.lorebooks.entries.update',
          { bookId, entryId, body },
          saveOf('lorebook', bookId),
        ),
      reorder: async (
        bookId: string,
        body: LorebookEntriesReorderRequestStrict,
      ): Promise<EntryRecord[]> =>
        (
          await queued<{ items: EntryRecord[] }>(
            'library.lorebooks.entries.reorder',
            { bookId, body },
            saveOf('lorebook', bookId),
          )
        ).items,
      delete: (
        bookId: string,
        entryId: string,
        body: LibraryDeleteRequestStrict,
      ): Promise<EmptyResponse> =>
        queued(
          'library.lorebooks.entries.delete',
          { bookId, entryId, body },
          saveOf('lorebook', bookId),
        ),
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
      (await queued<{ entry: PromptbookEntry }>('library.promptbook.update', { id, body }, saveOf('promptbook', id)))
        .entry,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      queued('library.promptbook.delete', { id, body }, saveOf('promptbook', id)),
  },
  quickReplies: {
    list: async (): Promise<QuickReply[]> =>
      (await rpc<{ items: QuickReply[] }>('library.quickReplies.list')).items,
    get: async (id: string): Promise<QuickReply> =>
      (await rpc<{ entry: QuickReply }>('library.quickReplies.get', { id })).entry,
    create: async (body: QuickreplyInputStrict): Promise<QuickReply> =>
      (await rpc<{ entry: QuickReply }>('library.quickReplies.create', { body })).entry,
    update: async (id: string, body: QuickReplyUpdateRequestStrict): Promise<QuickReply> =>
      (await queued<{ entry: QuickReply }>('library.quickReplies.update', { id, body }, saveOf('quick_reply', id)))
        .entry,
    delete: (id: string, body: LibraryDeleteRequestStrict): Promise<EmptyResponse> =>
      queued('library.quickReplies.delete', { id, body }, saveOf('quick_reply', id)),
    reorder: async (body: QuickReplyReorderRequestStrict): Promise<QuickReply[]> =>
      (
        await queued<{ items: QuickReply[] }>(
          'library.quickReplies.reorder',
          { body },
          saveOf('quick_reply', 'order'),
        )
      ).items,
  },
  /** Copy characters bundled with a universe into the library; results follow `keys`. */
  addUniverseCharacters: (id: string, keys: string[]): Promise<BundleImportResponse> =>
    rpc('library.universes.addCharacters', { id, body: { keys } }),
  /** Server-side copy of a library entity or connection. */
  duplicate: async (kind: string, id: string): Promise<{ id: string }> =>
    (await rpc<{ entity: { id: string } }>('library.duplicate', { kind, id })).entity,
  setFavorite: (kind: string, id: string, favorite: boolean): Promise<{ favorite: boolean }> =>
    queued('library.favorite.set', { kind, id, favorite }, saveOf(kind, id)),
  sources: {
    get: async (kind: string, id: string): Promise<EntitySource> =>
      (await rpc<EntitySourceResponse>('library.sources.get', { kind, id })).source,
    reset: async (kind: string, id: string, body: LibraryDeleteRequestStrict): Promise<EntitySource> =>
      (await rpc<EntitySourceResponse>('library.sources.reset', { kind, id, body })).source,
    /** Downloads the link again and compares; changes nothing. */
    check: async (kind: string, id: string): Promise<EntitySource> =>
      (await rpc<EntitySourceResponse>('library.sources.check', { kind, id })).source,
    update: async (kind: string, id: string, body: LibraryDeleteRequestStrict): Promise<EntitySource> =>
      (await rpc<EntitySourceResponse>('library.sources.update', { kind, id, body })).source,
  },
  importLink: (body: LinkImportRequestStrict): Promise<SillyTavernImportResponse> =>
    rpc('library.links.import', { body }),
  templates: {
    list: (): Promise<TemplatesResponse> => rpc('library.templates.list'),
    import: (body: TemplatesImportRequestStrict): Promise<TemplatesImportResponse> =>
      rpc('library.templates.import', { body }),
    pictureUrl: templatePictureUrl,
  },
  shared: {
    list: async (root?: string): Promise<FileInfo[]> =>
      (await rpc<{ items: FileInfo[] }>('library.shared.list', { root })).items,
    downloadUrl: sharedFileDownloadUrl,
    upload: (root: string, name: string, data: ArrayBuffer, overwrite: boolean): Promise<unknown> =>
      rpc('library.shared.upload', { root, name, data, overwrite }),
    exportEntity: (body: SharedExportRequestStrict): Promise<unknown> =>
      rpc('library.shared.export', { body }),
    remove: (root: string, name: string): Promise<unknown> =>
      rpc('library.shared.delete', { root, name }),
    importFile: (root: string, name: string, mode: string): Promise<BundleImportResponse> =>
      rpc('library.shared.import', { root, name, mode }),
  },
  bundles: {
    importBundle: (body: BundleImportRequestStrict): Promise<BundleImportResponse> =>
      rpc('library.bundles.import', { body }),
    exportBundle: (kind: string, id: string): Promise<JSONBundle> =>
      rpc('library.bundles.export', { kind, id }),
    exportArchive: async (kind: string, id: string, music = false, pictures = true): Promise<Blob> => {
      const res = await rpc<{ bytes: ArrayBuffer; contentType: string }>(
        'library.bundles.exportArchive',
        { kind, id, music, pictures },
      );
      return new Blob([res.bytes], { type: res.contentType });
    },
    importArchive: async (
      data: Blob | ArrayBuffer | Uint8Array,
      mode?: string,
      contentType?: string,
      file?: string,
    ): Promise<BundleImportResponse> => {
      const payload = typeof Blob !== 'undefined' && data instanceof Blob ? await data.arrayBuffer() : data;
      return rpc('library.bundles.importArchive', {
        data: payload,
        mode,
        file,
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
        file: opts.file,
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
        file: opts.file,
      });
    },
  },
};

export interface SillyTavernImportOptions {
  mode?: string;
  lorebook?: string;
  name?: string;
  /** The name of the file, kept as the source of what comes in. */
  file?: string;
}

/** Reads that bring back every record a save of this kind may have changed. */
const SAVED_RECORD_READS: Record<string, (id: string) => Promise<unknown>> = {
  universe: libraryApi.universes.list,
  character: libraryApi.characters.list,
  lorebook: (id) => Promise.all([libraryApi.lorebooks.list(), libraryApi.lorebooks.entries.list(id)]),
  promptbook: libraryApi.promptbook.list,
  quick_reply: libraryApi.quickReplies.list,
  connection: () => providersApi.connections.list(),
  profile_config: () => Promise.all([profileApi.config.get(), profileApi.effective.get()]),
  profile_regex: profileApi.regex.get,
  chat: (id) => Promise.all([chatsApi.open(id), chatsApi.partyGet(id), chatsApi.starredList(id), chatLorebookApi.get(id)]),
};

/** Read what a discarded save was about; `group` is the row's `saveOf` or `inChat` one. */
async function rereadSaved(group: string): Promise<void> {
  const [kind = '', id = ''] = group.replace(/^record:/, '').split(':');
  await SAVED_RECORD_READS[kind]?.(id);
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
    signOut: (id: string): Promise<SignOutAccountResponse> => rpc('admin.accounts.signOut', { id }),
    stats: (): Promise<AccountStatsResponse> => rpc('admin.accounts.stats'),
    usage: (id: string): Promise<AccountUsageResponse> => rpc('admin.accounts.usage', { id }),
  },
  load: (): Promise<AdminLoadResponse> => rpc('admin.load'),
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
  /** What the first setup asks about the server, with the values now. */
  serverSetup: (): Promise<ServerSetup> => rpc('admin.serverSetup.get'),
  homeAccess: {
    get: (): Promise<HomeaccessStatus> => rpc('admin.homeAccess.get'),
    update: (body: HomeAccessRequestStrict): Promise<HomeaccessStatus> =>
      rpc('admin.homeAccess.update', { body }),
    forget: (): Promise<HomeaccessStatus> => rpc('admin.homeAccess.forget'),
    check: (): Promise<HomeaccessStatus> => rpc('admin.homeAccess.check'),
    tailscale: (on: boolean): Promise<HomeaccessStatus> =>
      rpc('admin.homeAccess.tailscale', { body: { on } }),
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
    applyRestore: (): Promise<unknown> => rpc('admin.backups.applyRestore'),
    cancelRestore: (): Promise<EmptyResponse> => rpc('admin.backups.cancelRestore'),
    databases: (check: boolean): Promise<DatabaseSummary> =>
      rpc('admin.backups.databases', { check }),
  },
};

const accountApi = {
  get: (): Promise<Account> => rpc('account.get'),
  /** Log out after this many minutes without activity; 0 turns it off. */
  setIdleLogout: (minutes: number): Promise<Account> => rpc('account.idleLogout', { body: { minutes } }),
  /** The installed interfaces and which one the account lands in. */
  uis: (): Promise<UIsResponse> => rpc('account.uis'),
  setUi: (ui: string): Promise<Account> => rpc('account.ui', { body: { ui } }),
  /** What the media files of the profile take, and its limit. */
  media: (): Promise<AccountMediaResponse> => rpc('account.media'),
  /** Delete the spoken audio of one chat, or of all without an id. */
  deleteAudio: (id?: string): Promise<AudioDeleteResponse> => rpc('account.media.deleteAudio', id ? { id } : {}),
  /** When someone last used any window of this browser (ms). */
  observeLastActive: (): Observable<number | undefined> => observeMeta<number>(META_LAST_ACTIVE),
  noteActivity: (): Promise<void> => setMeta(META_LAST_ACTIVE, Date.now()),
  password: {
    change: (body: ChangePasswordRequestStrict): Promise<EmptyResponse> =>
      rpc('account.password.change', { body }),
    clear: (body: ClearPasswordRequestStrict): Promise<EmptyResponse> =>
      rpc('account.password.clear', { body }),
  },
  sessions: {
    list: (): Promise<AccountSessionsResponse> => rpc('account.sessions.list'),
    revoke: (id: string): Promise<RevokeSessionResponse> =>
      rpc<RevokeSessionResponse>('account.sessions.revoke', { id }),
    revokeOthers: (): Promise<RevokeOtherSessionsResponse> =>
      rpc<RevokeOtherSessionsResponse>('account.sessions.revokeOthers'),
  },
};

const vectorsApi = {
  /** Whether lore is matched by meaning now; asks the model, so read on demand. */
  status: (): Promise<VectorStatus> => rpc('profile.vectors', {}),
};

const publicLinksApi = {
  list: (): Promise<PublicLinksResponse> => rpc('publicLinks.list', {}),
  create: (body: PublicLinkCreateRequestStrict): Promise<PublicLinkCreatedResponse> =>
    rpc('publicLinks.create', { body }),
  revoke: (id: string): Promise<EmptyResponse> => rpc('publicLinks.revoke', { id }),
};

const authApi = {
  status: (): Promise<AuthStatusResponse> => rpc('auth.status'),
  login: (body: LoginRequestStrict): Promise<SessionResponse> => rpc('auth.login', { body }),
  logout: (options: { force?: boolean } = {}): Promise<LogoutResult> => rpc('auth.logout', options),
  setup: (body: SetupRequestStrict): Promise<SessionResponse> => rpc('auth.setup', { body }),
  inviteAccept: (body: AcceptInvitationRequestStrict): Promise<SessionResponse> =>
    rpc('auth.inviteAccept', { body }),
  stepUp: (body: StepUpRequestStrict): Promise<StepUpResponse> =>
    rpc('auth.stepUp', { body }),
  ping: (): Promise<HealthResponse> => rpc('health.ping'),
};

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
  /** Origin-root byte URL for one entity gallery asset (never fetch in components). */
  assetBytesUrl: entityMediaBytesUrl,
  /** Read the first picture of every gallery again into the `avatars` mirror. */
  avatars: (): Promise<EntityAvatarsResponse> => rpc('media.avatars'),
  /** The avatars that would go along with a picture as references. */
  pictureAvatars: (body: AvatarQueryStrict): Promise<PictureAvatarsResponse> =>
    rpc('media.pictureAvatars', { body }),
  fromChat: (
    kind: EntityMediaKind,
    id: string,
    chatId: string,
    imageId: string,
    how: { tags?: string[]; avatar?: boolean } = {},
  ): Promise<EntityMediaAssetResponse> =>
    rpc('media.fromChat', { chatId, imageId, body: { entity_kind: kind === 'universes' ? 'universe' : 'character', entity_id: id, ...how } }),
  /** The picture prompt of a card as it stands in an editor; stores nothing. */
  picturePrompt: (body: CardPicturePromptRequestStrict): Promise<CardPrompt> =>
    rpc('media.picturePrompt', { body }),
  list: (
    kind: EntityMediaKind,
    id: string,
  ): Promise<EntityMediaAssetResponse[]> =>
    rpc('media.list', { kind, id }),
  /** What a music model would be asked for: the mood, its sound and the user's style. */
  musicPrompt: (body: TrackPromptRequestStrict): Promise<TrackPromptResponse> => rpc('music.prompt', { body }),
  /** The whole file of a track, to measure it. */
  trackBytes: (kind: TrackKind, id: string, assetId: string): Promise<ArrayBuffer> =>
    rpc('media.trackBytes', { kind, id, assetId }),
  /** Keep what this browser measured of a track. */
  trackSound: (assetId: string, body: SoundStrict): Promise<EmptyResponse> =>
    rpc('media.trackSound', { assetId, body }),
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
  bulkUpload: async (
    kind: EntityMediaKind,
    id: string,
    input: { files: readonly File[]; tags?: string[]; note?: string },
  ): Promise<EntityMediaAssetResponse[]> => {
    const files = await Promise.all(
      input.files.map(async (file) => ({
        bytes: await file.arrayBuffer(),
        mime: file.type,
        filename: file.name,
      })),
    );
    return rpc('media.bulk', { kind, id, files, tags: input.tags, note: input.note });
  },
  tags: (
    kind: EntityMediaKind,
    id: string,
    body: EntityMediaTagsRequestStrict,
  ): Promise<EntityMediaAssetResponse[]> => rpc('media.tags', { kind, id, body }),
  reorder: (
    kind: EntityMediaKind,
    id: string,
    body: EntityMediaReorderRequestStrict,
  ): Promise<EntityMediaAssetResponse[]> => rpc('media.reorder', { kind, id, body }),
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
};

const persistedStatus$: Observable<SyncStatus> = fromLiveQuery(async () => {
  const row = await db.meta.get(META_SYNC_STATUS);
  return normalizeSyncStatus(row?.value);
}).pipe(
  distinctUntilChanged(
    (a, b) =>
      a.updatedAt === b.updatedAt &&
      a.state === b.state &&
      a.online === b.online &&
      a.error === b.error &&
      a.epoch === b.epoch,
  ),
);

function sameSyncStatus(a: SyncStatus, b: SyncStatus): boolean {
  return (
    a.updatedAt === b.updatedAt &&
    a.state === b.state &&
    a.online === b.online &&
    a.error === b.error &&
    a.epoch === b.epoch
  );
}

/**
 * Effective status stream: Dexie-persisted worker status merged with the
 * client's newest observed status (including synthetic persistent
 * `worker_unavailable` errors after bounded RPC timeout recovery), so a stale
 * persisted status never masks a dead/errored worker.
 */
const status$: Observable<SyncStatus> = combineLatest([
  persistedStatus$,
  clientStatusSubject.asObservable(),
]).pipe(
  map(([persisted, client]) => {
    if (!client) return persisted;
    if (client.updatedAt > persisted.updatedAt) return client;
    if (
      client.updatedAt === persisted.updatedAt &&
      client.error !== null &&
      persisted.error === null
    ) {
      return client;
    }
    return persisted;
  }),
  distinctUntilChanged(sameSyncStatus),
);

/** What a window should tell the user about syncing. */
export type ConnectionState = 'ok' | 'stale';

/**
 * Reads the main syncer's heartbeat row once a second: an old server contact is
 * `stale`, and a syncer that stopped beating is replaced. A hidden window judges
 * nothing (the syncer may be paused). The same tick tells the syncer that this
 * window is being viewed.
 */
const connection$: Observable<ConnectionState> = new Observable<ConnectionState>((subscriber) => {
  if (!isSharedWorkerSupported()) return undefined;
  let client: WorkerClient;
  try {
    client = bridgeWorkerClient(getWorkerClient());
  } catch {
    return undefined; // Boot reports a worker that cannot start.
  }
  const read = createConnectionWatch();
  let heartbeat: WorkerHeartbeat | null = null;
  const row = fromLiveQuery(() => db.meta.get(META_WORKER_HEARTBEAT)).subscribe({
    next: (value) => {
      heartbeat = parseWorkerHeartbeat(value?.value);
    },
    // A mirror that cannot be read stops updating, which reads as stale.
    error: () => undefined,
  });
  let viewedAt = 0;
  const markViewed = (): void => {
    viewedAt = Date.now();
    void setMeta(META_LAST_VIEWED, viewedAt).catch(() => undefined);
  };
  if (pageVisible()) markViewed();
  // Hiding records the end of the viewing, returning wakes a paused syncer.
  const offVisibility = onPageVisibility(markViewed);
  const timer = setInterval(() => {
    if (!pageVisible()) return;
    if (Date.now() - viewedAt >= VIEWED_REFRESH_MS) markViewed();
    const { stale, workerLost } = read(heartbeat, Date.now());
    subscriber.next(stale ? 'stale' : 'ok');
    if (workerLost) client.reattach();
  }, CONNECTION_TICK_MS);
  return () => {
    row.unsubscribe();
    clearInterval(timer);
    offVisibility();
  };
}).pipe(distinctUntilChanged());

async function connect(): Promise<SyncStatus> {
  const client = connectWorkerClient();
  return bridgeWorkerClient(client).rpc<SyncStatus>('boot.status');
}

/**
 * Chat-deleted broadcast from the sync worker (local delete RPC and server
 * chat-scope `scope_removed` cleanup). Cold observable: subscribing attaches a
 * listener on the shared worker client; unsupported browsers stay silent.
 */
const chatDeleted$: Observable<string> = new Observable<string>((subscriber) => {
  if (!isSharedWorkerSupported()) return undefined;
  let unsubscribe: (() => void) | null = null;
  try {
    unsubscribe = bridgeWorkerClient(getWorkerClient()).onChatDeleted((chatId) =>
      subscriber.next(chatId),
    );
  } catch {
    return undefined;
  }
  return () => {
    unsubscribe?.();
  };
});

/**
 * The session ended: the page reloads itself to sign in on current files.
 * `loggedOut` says that this browser has to forget the profile.
 */
function onSessionEnded(listener: (loggedOut?: LogoutReason) => void): () => void {
  if (!isSharedWorkerSupported()) return () => undefined;
  try {
    return getWorkerClient().onSessionEnded(listener);
  } catch {
    return () => undefined; // Boot reports a worker that cannot start.
  }
}

export const sync = {
  connect,
  onSessionEnded,
  closeDatabases,
  status$,
  reading$,
  connection$,
  chatDeleted$,
  nudgeOutbox,
  isSupported: isSharedWorkerSupported,
  retryFailed: retryFailedOutbox,
  discardFailed: discardFailedOutbox,
  outbox: {
    retryFailed: retryFailedOutbox,
    discardFailed: discardFailedOutbox,
  },
  rereadSaved,

  // auth / account
  ...authApi,
  auth: authApi,
  account: accountApi,
  publicLinks: publicLinksApi,
  vectors: vectorsApi,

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
  speakRow,
  rewordRow,
  draftMessage,
  stopAction,
  previewVoice,
  previewSound,
  imageRegenerateChat,
  characterImage,
  universeImage,
  stopChat,
  stopAndSendChat,
  submitAction,
  guidedCancel,

  // ui-state
  readUiState,
  writeUiStateValue,
  writeUiStatePatch,
  deleteUiStateRow,

  // grouped wrappers
  providers: providersApi,
  profile: profileApi,
  defaults: defaultsApi,
  compression: compressionApi,
  /** Writes a problem report for the user to read; nothing is stored or sent on. */
  problemReport: (body: ProblemReportRequestStrict): Promise<ProblemReportResponse> =>
    rpc('report.write', { body }),
  prompting: {
    tokens: promptedTokensApi,
    display: (chatId: string, body: PromptDisplayRequestStrict): Promise<PromptDisplayResponse> =>
      rpc('prompting.display', { chatId, body }),
    shares: (body: ShareDraftRequestStrict): Promise<ShareDraftResponse> =>
      rpc('scroll.shares', { body }),
  },
  extensions: extensionsApi,
  guided: guidedApi,
  library: libraryApi,
  admin: adminApi,
  media: mediaApi,

  partyRun: partyRunApi,

  // document runs (local-only)
  getDocumentRun,
  putDocumentRun,
  deleteDocumentRun,
  // drafts (local-only)
  setDraft,
  getDraft,
  clearDraft,
  settleUnsentDraft,

  // observables
  observeChats,
  observeChat,
  observeChatRows,
  observeNoteEdits,
  observeChatImages,
  observeLive,
  observeLiveForChat,
  observeJobs,
  observeChatJobs,
  observeJob,
  observeOutbox,
  observeAction,
  makeTrack,
  observeUiState,
  observeUiStateRow,
  observeRecords,
  observeRecord,
  observeExtensions,
  observeMeta,
  observeUiStateHydrated,
  observeDraft,
  observeUnsentDrafts,
};

export type SyncFacade = typeof sync;

export type { NoteEdit, NoteText } from './actions';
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
  AudioPartRow,
  GuidedArtifactRow,
  MessageDraftRow,
  StageState,
} from './db';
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
  ChatStateResponse,
  ChatExtensionsResponse,
  ChatListResponse,
  ChatLorebookEntry,
  ChatLorebookResponse,
  JobResponse,
  ActionResponse,
  ActionOwner,
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
  Party,
  StarredListResponse,
  StarredEntry,
  CommandsResult,
  CompressionClaimResult,
  CompressionWriteResponse,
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
export type { ActionSubmitResult } from './actions';
export type { OutboxRow } from './outbox';
export type {
  UiStateAddress,
  UiStateReadOptions,
  UiStateWriteOptions,
  UiStateWriteResult,
} from './ui-state';
export type { ProfileLeftOut } from './left-out';
export type { RecordKind, KnownRecordKind } from './records';
export type { RecordDoc as MirrorRecordDoc } from './db';
export type { SyncStatus, RpcRequest, RpcResponse } from './worker-rpc';
export type { ApiErrorShape, ContractErrorShape, RpcErrorShape } from './transport';
