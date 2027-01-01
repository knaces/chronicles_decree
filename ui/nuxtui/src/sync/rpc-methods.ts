import { ChatSchema } from '../contracts/wire.generated';
import type {
  AccountMediaResponse,
  AccountResponse,
  AccountSessionsResponse,
  AdminAuditResponse,
  AudioDeleteResponse,
  Book,
  BookSize,
  BundleImportResponse,
  Chat,
  ChatExpressionsResponse,
  ChatExtensionsResponse,
  ChatImageGroupDeleteResponse,
  ChatImageResponse,
  ChatLorebookEntry,
  ChatLorebookEntryResponse,
  ChatLorebookResponse,
  ChatRow,
  ChatListResponse,
  ChatRowResponse,
  ChatRowCompressedResponse,
  ChatRowHiddenRequestStrict,
  ChatRowVariantRequestStrict,
  ChatSearchResponse,
  ChatSettings,
  ChatSettingsPatchRequestStrict,
  ChatSettingsResponse,
  CommandsResult,
  ConnectionDTO,
  DefaultsResponse,
  EntityMediaAssetResponse,
  EntitySourceResponse,
  CardPrompt,
  PictureAvatarsResponse,
  EntityAvatarsResponse,
  EntityMediaListResponse,
  EntryRecord,
  ExtensionRecordView,
  InvitationResponse,
  JSONBundle,
  LorebookDetailResponse,
  LorebookEntriesResponse,
  LorebookEntryDeleteResponse,
  LorebookEntryResponse,
  ModelsResponse,
  ProvidersResponse,
  VoicesResponse,
  ImageChoicesResponse,
  Party,
  PartyPutRequestStrict,
  PartyRenameRequestStrict,
  PartyResponse,
  ProfileConfigPatchRequestStrict,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexResponse,
  PromptContextResponse,
  PromptPayloadResponse,
  PromptDisplayResponse,
  PromptTokensResponse,
  LookupResponse,
  OnlineFile,
  ChatGPTAttemptResponse,
  ChatGPTSignInsResponse,
  ChatGPTSignOutResponse,
  SecretDTO,
  SecretResponse,
  MusicState,
  SecretsResponse,
  SessionResponse,
  ShareDraftResponse,
  SharedFilesResponse,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  StarredListResponse,
  StarredEntry,
  StarredResponse,
  StepUpResponse,
  TemplatesImportResponse,
  TemplatesResponse,
  UIsResponse,
  UniverseUpdateRequestStrict,
} from '../contracts/wire.generated';
import type { JsonObject, JsonValue } from '../contracts/common';
import { LIBRARY_ENTITY_KINDS, isTrackKind } from '../shared/entity-kinds';
import { isPlainJsonObject, isRecord, sameJson } from '../shared/json';
import { readLeftOut } from './left-out';
import {
  ApiError,
  ContractError,
  mediaParams,
  mediaRoute,
  requestRaw,
  requestRoute,
  requestWithRawBody,
  uploadEntityMedia,
  uploadEntityMediaBulk,
  uploadEntityMediaRaw,
} from './transport';
import type { EntityMediaKind, RequestOptions } from './transport';
import { META_LAST_ACTIVE, db, setMeta } from './db';
import { noteChatChange } from './chat-changes';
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
  holdsUpdate,
  isNotFoundError,
  requestDelete,
  requestSave,
  setFavorite,
  duplicateRecord,
  updateRecord,
} from './records-api';
import {
  getRecordDoc,
  listRecordDocs,
  putRecord,
  putRecords,
  removeRecord,
  replaceRecords,
  replaceScopedRecords,
  SINGLETON_RECORD_ID,
} from './records';
import { repickPartyNext } from './party-conductor';
import { readUiState } from './ui-state';
import { RPC_METHOD_IDS, type RpcMethodId } from './rpc-contract';
import type { LogoutResult, SyncStatus } from './worker-rpc';

export interface WorkerContext {
  /** Wait for the boot handshake to settle; returns current status. */
  ready(): Promise<SyncStatus>;
  getStatus(): SyncStatus;
  /**
   * Single-flight auth status/account handshake that aligns feed/jobs/caches;
   * concurrent callers await the final status and refresh errors reject callers
   * after being recorded in status.error.
   */
  refreshAuth(opts?: { forceResync?: boolean; rerun?: boolean }): Promise<void>;
  /** After a sign-in that worked: reads the profile, and keeps trying by itself when that fails. */
  openProfile(): Promise<void>;
  /**
   * Send and keep what waits, end the session and empty this browser. Without
   * `force` it stays signed in when something would be lost, and says what.
   */
  logout(opts: { force: boolean }): Promise<LogoutResult>;
  /**
   * Resync chat state and attach its running jobs. `olderRows` also reads the
   * messages scrolled back to again.
   */
  openChat(chatId: string, options?: { olderRows?: boolean }): Promise<void>;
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

function mediaKind(p: Params): EntityMediaKind {
  const kind = reqString(p, 'kind');
  if (kind === 'characters' || kind === 'universes' || isTrackKind(kind)) return kind;
  throw new ContractError('params', `Unknown media entity kind "${kind}"`);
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

async function mirrorSingleton(kind: string, data: unknown, id = SINGLETON_RECORD_ID): Promise<void> {
  await putRecord(kind, id, data);
}

/** Fetch one singleton document into the mirror. */
async function readSingleton<T>(kind: string, routeId: string): Promise<T> {
  const res = await requestRoute<T>(routeId);
  await mirrorSingleton(kind, res);
  return res;
}

const readTemplates = () => readSingleton<TemplatesResponse>('templates', 'library.templates.list');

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

/** A profile setting: its values are nested, and a dotted key is the path to one. */
const nestedValue = (values: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), values);

/** A chat setting: its values are one flat map. */
const flatValue = (values: unknown, key: string): unknown =>
  isRecord(values) ? values[key] : undefined;

/** Whether the settings already have the patched values and not the cleared ones. */
function holdsPatch(
  current: unknown,
  body: { patch?: Record<string, unknown>; clear?: string[] },
  valueAt: (values: unknown, key: string) => unknown,
): boolean {
  if (!isRecord(current)) return false;
  const at = (key: string) => valueAt(current.values, key);
  return (
    Object.entries(body.patch ?? {}).every(
      ([path, value]) => at(path) !== undefined && sameJson(at(path), value),
    ) &&
    (body.clear ?? []).every((path) => at(path) === undefined)
  );
}

/** Whether the party already is what a roster save asked for (members carry more fields than sent). */
function holdsParty(current: unknown, body: PartyPutRequestStrict): boolean {
  const { members, ...rest } = body;
  if (!holdsUpdate(current, rest)) return false;
  const stored = (current as Party).members ?? [];
  return (
    stored.length === members.length &&
    members.every((member, index) => holdsUpdate(stored[index], member))
  );
}

/**
 * Re-read documents that a mutation changed on the server besides its own
 * response. The mutation already succeeded, so a failed read is only recorded.
 */
function reqBlob(params: Record<string, unknown>): Blob {
  if (!(params.file instanceof Blob)) throw new ContractError('params', 'file is required');
  return params.file;
}

async function rereadMirror(
  ctx: WorkerContext,
  ...reads: Array<() => Promise<unknown>>
): Promise<void> {
  for (const result of await Promise.allSettled(reads.map((read) => read()))) {
    if (result.status === 'rejected') await ctx.reportCleanupError(result.reason);
  }
}

/** The save of a card renamed scenarios in its chats: the list and the chats held here follow. */
async function rereadRenamedChats(ctx: WorkerContext, universeId: string, renamed: Record<string, string>): Promise<void> {
  const held = await db.chats
    .filter(({ settings: { values } }) =>
      values.universe_id === universeId && Object.hasOwn(renamed, String(values.scenario ?? '')))
    .primaryKeys();
  await rereadMirror(
    ctx,
    async () => applyChatList((await requestRoute<ChatListResponse>('chats.list')).chats),
    ...held.map((chatId) => () => ctx.openChat(chatId)),
  );
}

// --- Job / chat mirror helpers ---------------------------------------------

async function mirrorSingleRow(row: ChatRow, chatId: string): Promise<ChatRow> {
  noteChatChange(chatId);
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
  noteChatChange(chatId);
  await db.images.put(doc);
  return image;
}

// --- Chat lorebook / starred record helpers --------------------------------

/** Read the chat's lorebook, one record per chat, into the mirror. */
async function loadChatLorebook(chatId: string): Promise<ChatLorebookResponse> {
  const res = await requestRoute<ChatLorebookResponse>('chats.lorebook.get', { params: { id: chatId } });
  await putRecord('chat_lorebook', chatId, res);
  return res;
}

/** Take over one saved (or, without `entry`, deleted) entry and the size it left. */
async function mirrorChatEntry(
  chatId: string,
  entryId: string,
  entry: ChatLorebookEntry | null,
  size: BookSize | null | undefined,
): Promise<void> {
  await db.transaction('rw', db.records, async () => {
    const doc = await getRecordDoc<ChatLorebookResponse>('chat_lorebook', chatId);
    if (!doc) return;
    const others = doc.data.entries.filter((item) => item.id !== entryId);
    await putRecord('chat_lorebook', chatId, {
      ...doc.data,
      entries: entry ? [...others, entry] : others,
      ...(size ? { size } : {}),
    });
  });
}

/** An entry save answers with its book's new size; the stored book takes it over. */
async function mirrorBookSize(
  kind: 'lorebook',
  id: string,
  size: BookSize | null | undefined,
): Promise<void> {
  if (!size) return;
  await db.transaction('rw', db.records, async () => {
    const doc = await getRecordDoc<Book>(kind, id);
    if (doc) await putRecord(kind, id, { ...doc.data, size });
  });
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

function sortStarredEntries(notes: StarredEntry[]): StarredEntry[] {
  return [...notes].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

async function cachedStarredEntry(chatId: string, noteId: string): Promise<StarredEntry | undefined> {
  const doc = await getRecordDoc<StarredListResponse>('starred', chatId);
  return doc?.data?.notes?.find((note) => note.id === noteId);
}

/**
 * Later saves of a note in the same lane know the revision the earlier ones made,
 * which the window that queued them could not.
 */
function noteBody(input: unknown, cached: StarredEntry | undefined): JsonObject {
  const body = input as JsonObject;
  const expected = Number(body.expected_revision ?? 0);
  return { ...body, expected_revision: Math.max(expected, cached?.revision ?? 0) };
}

/** Mirror a note and, for one of the chat's own, the lorebook its entry is in. */
async function mirrorNote(chatId: string, note: StarredEntry): Promise<void> {
  await patchCachedStarredEntry(chatId, note);
  if (note.book_scope !== 'chat') return;
  try {
    await loadChatLorebook(chatId);
  } catch {
    // Secondary chat-lorebook refresh: keep prior book cache; the
    // starred entry write already committed.
  }
}

/** Like the server: the indent of the first of several lines stays, as in a table. */
export function trimNoteText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.includes('\n')) return trimmed;
  const start = text.length - text.trimStart().length;
  return text.trimEnd().slice(text.lastIndexOf('\n', start - 1) + 1);
}

/**
 * Save the typed text of a note, creating the note when it is new. The user is
 * the author of both sides, so the newest typing wins over another change.
 */
async function writeNoteText(params: JsonObject): Promise<StarredEntry> {
  const chatId = reqString(params, 'chatId');
  const noteId = reqString(params, 'noteId');
  const typed: JsonObject = {};
  for (const field of ['title', 'text'] as const) {
    if (typeof params[field] === 'string' && params[field].trim()) typed[field] = trimNoteText(params[field]);
  }
  const noteOf = (err: unknown): StarredEntry => {
    const current = err instanceof ApiError && err.status === 409 ? err.current : undefined;
    if (isPlainJsonObject(current) && current.id === noteId) return current as unknown as StarredEntry;
    throw err;
  };
  let note = await cachedStarredEntry(chatId, noteId);
  if (!note && params.create === true) {
    try {
      const res = await requestRoute<StarredResponse>('chats.starred.create', {
        params: { id: chatId },
        body: { id: noteId, entry_id: '', lorebook_id: '', book_scope: '', title: '', text: '', comment: '', ...(params.character_id ? { character_id: params.character_id } : {}), ...typed },
      });
      await mirrorNote(chatId, res.note);
      return res.note;
    } catch (err) {
      note = noteOf(err); // sent before, and only the answer was lost
    }
  }
  if (!note) {
    const res = await requestRoute<StarredListResponse>('chats.starred.list', { params: { id: chatId } });
    note = (res.notes ?? []).find((item) => item.id === noteId);
    if (!note) throw new ApiError({ status: 404, code: 'not_found', message: 'This note was deleted.' });
  }
  const save = async (current: StarredEntry): Promise<StarredEntry> => {
    if (holdsUpdate(current, typed)) return current;
    const res = await requestRoute<StarredResponse>('chats.starred.update', {
      params: { id: chatId, noteID: noteId },
      body: { ...typed, expected_revision: current.revision },
    });
    return res.note;
  };
  const saved = await save(note).catch((err: unknown) => save(noteOf(err)));
  await mirrorNote(chatId, saved);
  return saved;
}

/** Patch (or initialize from a list fetch) the cached starred list for one chat. */
async function patchCachedStarredEntry(chatId: string, note: StarredEntry): Promise<void> {
  const doc = await getRecordDoc<StarredListResponse>('starred', chatId);
  if (!doc) {
    try {
      const res = await requestRoute<StarredListResponse>('chats.starred.list', {
        params: { id: chatId },
      });
      const notes = sortStarredEntries([
        ...(res.notes ?? []).filter((existing) => existing.id !== note.id),
        note,
      ]);
      await putRecord('starred', chatId, { notes });
    } catch {
      await putRecord('starred', chatId, { notes: [note] });
    }
    return;
  }
  const notes = sortStarredEntries([
    ...(doc.data?.notes ?? []).filter((existing) => existing.id !== note.id),
    note,
  ]);
  await putRecord('starred', chatId, { notes });
}

async function removeCachedStarredEntry(chatId: string, noteId: string): Promise<void> {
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

/** Change one row; `stored` tells whether the current row already is what was asked. */
async function saveRow(
  routeId: string,
  p: Params,
  stored: (current: unknown) => boolean = () => false,
): Promise<ChatRow> {
  const chatId = reqString(p, 'chatId');
  const res = await requestSave<ChatRowResponse>(
    routeId,
    { params: { id: chatId, rowID: reqString(p, 'rowId') }, body: reqBody(p) },
    (current) => (stored(current) ? { row: current as ChatRow } : null),
  );
  return mirrorSingleRow(res.row, chatId);
}

/** Change one picture; a picture that already is what was asked counts as saved. */
async function saveImage(routeId: string, p: Params): Promise<ChatImageResponse> {
  const chatId = reqString(p, 'chatId');
  const body = reqBody(p);
  const image = await requestSave<ChatImageResponse>(
    routeId,
    { params: { id: chatId, imageID: reqString(p, 'imageId') }, body },
    (current) => (holdsUpdate(current, body) ? (current as ChatImageResponse) : null),
  );
  return mirrorSingleImage(image, chatId);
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
  for (const key of ['mode', 'lorebook', 'name', 'file']) {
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
      // `rerun`: a refresh already running may have asked before this change.
      'auth.login': async (p, ctx) => {
        const session = await requestRoute<SessionResponse>('auth.login', { body: reqBody(p) });
        await ctx.openProfile();
        return session;
      },
      'auth.logout': async (p, ctx) => ctx.logout({ force: p.force === true }),
      'auth.setup': async (p, ctx) => {
        const session = await requestRoute<SessionResponse>('auth.setup', { body: reqBody(p) });
        await ctx.openProfile();
        return session;
      },
      'auth.inviteAccept': async (p, ctx) => {
        const session = await requestRoute<SessionResponse>('invitations.accept', {
          body: reqBody(p),
        });
        await ctx.openProfile();
        return session;
      },
      'auth.stepUp': async (p, ctx) => {
        const res = await requestRoute<StepUpResponse>('auth.stepUp', { body: reqBody(p) });
        if (res.step_up === true) await ctx.refreshAuth({ rerun: true });
        return res;
      },
      'account.get': async (p, ctx) => {
        const res = await requestRoute<AccountResponse>('account.get');
        return res.account;
      },
      'account.idleLogout': async (p, ctx) => {
        const res = await requestRoute<AccountResponse>('account.idleLogout', { body: reqBody(p) });
        await setMeta(META_LAST_ACTIVE, Date.now());
        await ctx.refreshAuth({ rerun: true });
        return res.account;
      },
      'account.ui': async (p, ctx) => {
        const res = await requestRoute<AccountResponse>('account.ui', { body: reqBody(p) });
        await ctx.refreshAuth({ rerun: true });
        return res.account;
      },
      'account.uis': async () => requestRoute<UIsResponse>('account.uis'),
      'account.media': () => requestRoute<AccountMediaResponse>('account.media'),
      'account.media.deleteAudio': (p) => {
        const id = optString(p, 'id');
        return id
          ? requestRoute<AudioDeleteResponse>('chats.audio.delete', { params: { id } })
          : requestRoute<AudioDeleteResponse>('account.media.deleteAudio');
      },
      'account.password.change': async (p, ctx) => {
        const res = await requestRoute('account.password.change', { body: reqBody(p) });
        await ctx.refreshAuth({ rerun: true });
        return res;
      },
      'account.password.clear': async (p, ctx) => {
        const res = await requestRoute('account.password.clear', { body: reqBody(p) });
        await ctx.refreshAuth({ rerun: true });
        return res;
      },
      'account.sessions.list': async (p, ctx) => {
        const res = await requestRoute<AccountSessionsResponse>('account.sessions.list');
        return res;
      },
      'account.sessions.revoke': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute<{ revoked: AccountSessionsResponse['sessions'][number] }>(
          'account.sessions.revoke',
          { params: { id }, body: {} },
        );
        if (res.revoked.current) await ctx.refreshAuth({ rerun: true });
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
        const body = reqBody(p);
        const res = await requestSave<import('../contracts/wire.generated').ChatResponse>(
          'chats.update',
          { params: { id }, body },
          (current) => (holdsUpdate(current, body) ? { chat: current as Chat } : null),
        );
        noteChatChange(id);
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
      'chats.open': async (p, ctx) => ctx.openChat(reqString(p, 'id')),
      'chats.loadOlderRows': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return loadOlderRows(chatId, optNumber(p, 'beforePosition'), optNumber(p, 'limit'));
      },
      'chats.loadOlderImages': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        return loadOlderImages(chatId, optNumber(p, 'beforePosition'), optNumber(p, 'limit'));
      },
      'images.update': async (p) => saveImage('chats.images.update', p),
      'images.move': async (p) => saveImage('chats.images.move', p),
      'images.anchor': async (p) => saveImage('chats.images.anchor', p),
      'images.delete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const params = { id: chatId, imageID: imageId };
        const res = await requestDelete('chats.images.delete', params, reqBody(p));
        noteChatChange(chatId);
        await db.images.delete([chatId, imageId]);
        return res;
      },
      'images.groupDelete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const imageId = reqString(p, 'imageId');
        const params = { id: chatId, imageID: imageId };
        const res = (await requestDelete(
          'chats.images.groupDelete',
          params,
          reqBody(p),
        )) as Partial<ChatImageGroupDeleteResponse>;
        // Already gone: only the picture itself is known, the snapshot tells the rest.
        const ids = res.deleted_ids ?? [imageId];
        noteChatChange(chatId);
        await db.images.bulkDelete(ids.map((id): [string, string] => [chatId, id]));
        if (!res.deleted_ids) await rereadMirror(ctx, () => ctx.openChat(chatId));
        return { deleted_ids: ids };
      },
      'rows.update': async (p) =>
        saveRow('chats.rows.update', p, (current) => holdsUpdate(current, reqBody(p))),
      'rows.delete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const params = { id: chatId, rowID: reqString(p, 'rowId') };
        const res = await requestDelete('chats.rows.delete', params, reqBody(p));
        // Values a removed reply stored go back with it.
        await rereadMirror(
          ctx,
          () => refreshExtensions(chatId),
          () => ctx.openChat(chatId, { olderRows: true }),
        );
        return res;
      },
      'rows.deleteRange': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute('chats.rows.deleteRange', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await rereadMirror(
          ctx,
          () => refreshExtensions(chatId),
          () => ctx.openChat(chatId, { olderRows: true }),
        );
        return res;
      },
      'rows.renames.delete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatRowResponse>('chats.rows.renames.delete', {
          params: { id: chatId, rowID: reqString(p, 'rowId'), memberID: reqString(p, 'memberId') },
        });
        const { party } = await requestRoute<PartyResponse>('chats.party.get', { params: { id: chatId } });
        await putRecord('party', chatId, party);
        await rereadMirror(ctx, () => ctx.openChat(chatId, { olderRows: true }));
        await repickPartyNext(chatId);
        return res.row;
      },
      'rows.move': async (p, ctx) => {
        const row = await saveRow('chats.rows.move', p);
        // Another message may be the newest one with stored values now.
        const chatId = reqString(p, 'chatId');
        await rereadMirror(
          ctx,
          () => refreshExtensions(chatId),
          () => ctx.openChat(chatId, { olderRows: true }),
        );
        return row;
      },
      'rows.hidden': async (p) =>
        saveRow(
          'chats.rows.hidden',
          p,
          (current) =>
            isRecord(current) &&
            (isRecord(current.meta) && current.meta.hidden === true) ===
              (reqBody(p) as ChatRowHiddenRequestStrict).hidden,
        ),
      'rows.compressed.get': async (p) =>
        requestRoute<ChatRowCompressedResponse>('chats.rows.compressed.get', {
          params: { id: reqString(p, 'chatId'), rowID: reqString(p, 'rowId') },
        }),
      'rows.compressed.set': async (p) =>
        requestRoute<ChatRowCompressedResponse>('chats.rows.compressed.set', {
          params: { id: reqString(p, 'chatId'), rowID: reqString(p, 'rowId') },
          body: reqBody(p),
        }),
      'rows.variants.select': async (p, ctx) => {
        const row = await saveRow(
          'chats.rows.variants.select',
          p,
          (current) =>
            isRecord(current) &&
            current.variant_index === (reqBody(p) as ChatRowVariantRequestStrict).index,
        );
        // Each version of a reply has its own stored values.
        await rereadMirror(ctx, () => refreshExtensions(reqString(p, 'chatId')));
        return row;
      },
      'rows.variants.remove': async (p, ctx) => {
        const row = await saveRow('chats.rows.variants.remove', p);
        await rereadMirror(ctx, () => refreshExtensions(reqString(p, 'chatId')));
        return row;
      },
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
      'compression.again': async () => requestRoute('compression.again', { body: {} }),
      'compression.write': async (p, ctx) => {
        return requestRoute('compression.write', { body: reqBody(p) });
      },
      'compression.preview': async (p, ctx) => {
        return requestRoute('compression.preview', { body: reqBody(p) });
      },
      'report.write': async (p, ctx) => {
        return requestRoute('report.write', { body: reqBody(p) });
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
        if (result.kind === 'row_change' || result.kind === 'summary_write' || result.data?.settings === true) {
          await rereadMirror(ctx, () => ctx.openChat(chatId));
        } else if (result.kind === 'job_start') {
          const jobId = result.data?.job_id;
          if (typeof jobId === 'string' && jobId.length > 0) {
            await ctx.attachJob(jobId, chatId);
          }
        } else if (result.kind === 'toast') {
          await rereadMirror(ctx, () => refreshExtensions(chatId));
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
        await patchCachedStarredEntry(chatId, res.note);
        // A new note is a new entry of the chat's lorebook too.
        if (isPlainJsonObject(body) && body.entry_id === '') {
          try {
            await loadChatLorebook(chatId);
          } catch {
            // Secondary chat-lorebook refresh: keep prior book cache; the
            // starred entry write already committed.
          }
        }
        return res.note;
      },
      'chats.starred.update': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const noteId = reqString(p, 'noteId');
        const before = await cachedStarredEntry(chatId, noteId);
        const body = noteBody(reqBody(p), before);
        const res = await requestSave<StarredResponse>(
          'chats.starred.update',
          { params: { id: chatId, noteID: noteId }, body },
          (current) => (holdsUpdate(current, body) ? { note: current as StarredEntry } : null),
        );
        await mirrorNote(chatId, res.note);
        return res.note;
      },
      'chats.starred.write': (p) => writeNoteText(p as JsonObject),
      'chats.starred.delete': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const noteId = reqString(p, 'noteId');
        const params = { id: chatId, noteID: noteId };
        const before = await cachedStarredEntry(chatId, noteId);
        const body = noteBody(reqBody(p), before);
        const res = await requestDelete('chats.starred.delete', params, body);
        await removeCachedStarredEntry(chatId, noteId);
        if (before && body.with_entry === true) {
          await loadChatLorebook(chatId).catch(() => undefined); // the delete already committed
        }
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
      'chats.music.get': async (p) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<MusicState>('chats.music.get', { params: { id: chatId } });
        await putRecord('chat_music', chatId, res);
        return res;
      },
      'chats.music.keep': async (p) =>
        requestRoute('chats.music.keep', {
          params: { id: reqString(p, 'chatId'), assetID: reqString(p, 'assetId') },
          body: reqBody(p),
        }),
      'music.prompt': async (p) => requestRoute('music.prompt', { body: reqBody(p) }),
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
        const body = reqBody(p) as PartyPutRequestStrict;
        const res = await requestSave<PartyResponse>(
          'chats.party.put',
          { params: { id: chatId }, body },
          (current) => (holdsParty(current, body) ? { party: current as Party } : null),
        );
        await putRecord('party', chatId, res.party);
        await repickPartyNext(chatId);
        // Characters bring stored values of their own.
        void loadExtensions(chatId).catch(() => undefined);
        // The server renames an opening greeting that is still the only row.
        if ((await db.rows.where({ chatId }).count()) <= 1) {
          await rereadMirror(ctx, () => ctx.openChat(chatId));
        }
        return res.party;
      },
      'chats.party.rename': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<PartyResponse>('chats.party.rename', {
          params: { id: chatId, memberID: reqString(p, 'memberId') },
          body: reqBody(p) as PartyRenameRequestStrict,
        });
        await putRecord('party', chatId, res.party);
        // The line about it, or every message corrected.
        await rereadMirror(ctx, () => ctx.openChat(chatId, { olderRows: true }));
        await repickPartyNext(chatId);
        return res.party;
      },
      'chats.extensions.list': async (p) => loadExtensions(reqString(p, 'chatId')),
      'chats.settings.update': async (p, ctx) => {
        const chatId = reqString(p, 'chatId');
        const body = reqBody(p) as ChatSettingsPatchRequestStrict;
        const res = await requestSave<ChatSettingsResponse>(
          'chats.settings.update',
          { params: { id: chatId }, body },
          (current) =>
            holdsPatch(current, body, flatValue) ? { settings: current as ChatSettings } : null,
        );
        noteChatChange(chatId);
        await db.chats.update(chatId, { settings: res.settings });
        // These settings rewrite or append a greeting row server-side.
        const keys = [...Object.keys(body.patch ?? {}), ...(body.clear ?? [])];
        if (keys.some((key) => GREETING_SETTING_KEYS.has(key))) {
          await rereadMirror(ctx, () => ctx.openChat(chatId));
        }
        if (keys.some((key) => key.startsWith('party.chat.') || key === 'party.enabled')) await repickPartyNext(chatId);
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
      'profile.vectors': async () =>
        requestRoute<import('../contracts/wire.generated').VectorStatus>('profile.vectors'),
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
      'chats.lorebook.get': async (p) => loadChatLorebook(reqString(p, 'chatId')),
      'chats.lorebook.export': async (p) =>
        requestRoute('chats.lorebook.export', { params: { id: reqString(p, 'chatId') } }),
      'chats.lorebook.copy': async (p) =>
        requestRoute('chats.lorebook.copy', { params: { id: reqString(p, 'chatId') }, body: {} }),
      'chats.lorebook.entries.create': async (p) => {
        const chatId = reqString(p, 'chatId');
        const res = await requestRoute<ChatLorebookEntryResponse>('chats.lorebook.entries.create', {
          params: { id: chatId },
          body: reqBody(p),
        });
        await mirrorChatEntry(chatId, res.entry.id, res.entry, res.size);
        return res.entry;
      },
      'chats.lorebook.entries.update': async (p) => {
        const chatId = reqString(p, 'chatId');
        const entryId = reqString(p, 'entryId');
        const body = reqBody(p);
        const res = await requestSave<ChatLorebookEntryResponse>(
          'chats.lorebook.entries.update',
          { params: { id: chatId, entryID: entryId }, body },
          (current) => (holdsUpdate(current, body) ? { entry: current as ChatLorebookEntry } : null),
        );
        await mirrorChatEntry(chatId, res.entry.id, res.entry, res.size);
        // The server keeps the notes of the chat in step with their entries.
        await reconcileCachedStarred(chatId).catch(() => undefined);
        return res.entry;
      },
      'chats.lorebook.entries.delete': async (p) => {
        const chatId = reqString(p, 'chatId');
        const entryId = reqString(p, 'entryId');
        const res = (await requestDelete(
          'chats.lorebook.entries.delete',
          { id: chatId, entryID: entryId },
          reqBody(p),
        )) as LorebookEntryDeleteResponse;
        await mirrorChatEntry(chatId, entryId, null, res.size);
        await reconcileCachedStarred(chatId).catch(() => undefined);
        return res;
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
      'providers.connections.madeToday': async (p, ctx) => {
        return requestRoute('connections.madeToday', { params: { id: reqString(p, 'id') } });
      },
      'providers.connections.uses': async (p, ctx) => {
        return requestRoute('connections.uses', { params: { id: reqString(p, 'id') } });
      },
      'providers.connections.replace': async (p, ctx) => {
        return requestRoute('connections.replace', {
          params: { id: reqString(p, 'id') },
          body: reqBody(p),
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
        const type = reqString(p, 'type');
        const res = await requestRoute<ModelsResponse>('apis.models.list', {
          params: { id: apiId },
          query: { type },
        });
        await mirrorSingleton('models', res, `${apiId}:${type}`);
        return res;
      },
      'providers.apis.providers.list': async (p) => {
        return requestRoute<ProvidersResponse>('apis.providers.list', {
          params: { id: reqString(p, 'apiId') },
          query: { model: reqString(p, 'model') },
        });
      },
      'providers.apis.imageChoices.list': async (p) => {
        return requestRoute<ImageChoicesResponse>('apis.imageChoices.list', {
          params: { id: reqString(p, 'apiId') },
          query: { model: reqString(p, 'model') },
        });
      },
      'providers.apis.voices.list': async (p) => {
        return requestRoute<VoicesResponse>('apis.voices.list', {
          params: { id: reqString(p, 'apiId') },
          query: { model: reqString(p, 'model') },
        });
      },
      'speech.previews.bytes': async (p) => {
        const response = await requestRaw('speech.previews.bytes', { params: { audioID: reqString(p, 'id') } });
        return {
          bytes: await response.arrayBuffer(),
          contentType: response.headers.get('content-type') ?? 'audio/mpeg',
        };
      },
      // Sign-ins are server answers only: nothing of them is mirrored.
      'providers.chatgpt.list': async () => {
        return requestRoute<ChatGPTSignInsResponse>('chatgpt.signIns.list');
      },
      'providers.chatgpt.start': async (p) => {
        return requestRoute<ChatGPTAttemptResponse>('chatgpt.signIns.start', { body: reqBody(p) });
      },
      'providers.chatgpt.status': async (p) => {
        return requestRoute<ChatGPTAttemptResponse>('chatgpt.attempts.get', { params: { id: reqString(p, 'id') } });
      },
      'providers.chatgpt.finish': async (p) => {
        return requestRoute<ChatGPTAttemptResponse>('chatgpt.attempts.finish', {
          params: { id: reqString(p, 'id') },
          body: reqBody(p),
        });
      },
      'providers.chatgpt.cancel': async (p) => {
        return requestRoute('chatgpt.attempts.cancel', { params: { id: reqString(p, 'id') }, body: {} });
      },
      'providers.chatgpt.signOut': async (p) => {
        return requestRoute<ChatGPTSignOutResponse>('chatgpt.signIns.delete', {
          params: { name: reqString(p, 'name') },
          body: {},
        });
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
      'providers.models.tried': async () => (await requestRoute<OnlineFile>('online.get')).models,
      'providers.models.lookup': async (p, ctx) => {
        const query = optRecord(p, 'query');
        return requestRoute<LookupResponse>('models.lookup', {
          query: query as RequestOptions['query'],
        });
      },
      'profile.config.get': async () => readConfig(),
      'profile.config.patch': async (p, ctx) => {
        const body = reqBody(p) as ProfileConfigPatchRequestStrict;
        const res = await requestSave<ProfileConfigResponse>(
          'profile.config.patch',
          { body },
          (current) =>
            holdsPatch(current, body, nestedValue) ? (current as ProfileConfigResponse) : null,
        );
        await mirrorSingleton('profile_config', res);
        await rereadMirror(ctx, readEffective, readDefaults);
        return res;
      },
      'profile.effective.get': async () => readEffective(),
      'profile.regex.get': async () => readRegex(),
      'profile.regex.put': async (p, ctx) => {
        const body = reqBody(p);
        const res = await requestSave<ProfileRegexResponse>('profile.regex.put', { body }, async () => {
          const current = await requestRoute<ProfileRegexResponse>('profile.regex.get');
          return holdsUpdate(current, body) ? current : null;
        });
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
          readTemplates,
          readSecrets,
          readConnections,
          () => fetchRecordList('api'),
          ...LIBRARY_ENTITY_KINDS.map((kind) => () => fetchRecordList(kind)),
        );
        return res;
      },
      'profile.file.export': async (p) => {
        const response = await requestRaw('profile.export', {
          contentType: 'application/json',
          body: JSON.stringify(reqBody(p)),
        });
        const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '');
        return {
          blob: await response.blob(),
          name: name?.[1] ?? 'chronicles_profile.zip',
          leftOut: readLeftOut(response.headers.get('x-left-out')),
        };
      },
      'profile.file.preview': async (p) =>
        requestWithRawBody('profile.import.preview', { body: reqBlob(p), contentType: 'application/zip' }),
      'profile.file.import': async (p, ctx) => {
        const res = await requestWithRawBody('profile.import', {
          query: { parts: reqString(p, 'parts'), mode: reqString(p, 'mode') },
          body: reqBlob(p),
          contentType: 'application/zip',
        });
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
          async () => {
            const list = await requestRoute<import('../contracts/wire.generated').ChatListResponse>(
              'chats.list',
            );
            await applyChatList(list.chats);
          },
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
        // Provenance, effective values, and restored promptbook entries changed.
        await rereadMirror(ctx, readEffective, readDefaults, () => fetchRecordList('promptbook'));
        return res;
      },
      'defaults.get': async () => readDefaults(),
      'prompting.display': async (p) =>
        requestRoute<PromptDisplayResponse>('prompting.display', {
          params: { id: reqString(p, 'chatId') },
          body: reqBody(p),
        }),
      'extensions.preview': async (p) =>
        requestRoute<ChatExtensionsResponse>('extensions.preview', { body: reqBody(p) }),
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
      'guided.page': async (p) => requestRoute('guided.page', { body: reqBody(p) }),
      'guided.preview': async (p, ctx) => {
        return requestRoute('guided.preview', { body: reqBody(p) });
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
        const id = reqString(p, 'id');
        const body = reqBody(p) as UniverseUpdateRequestStrict;
        const res = await updateRecord('universe', id, body);
        if (body.renamed_scenarios) await rereadRenamedChats(ctx, id, body.renamed_scenarios);
        return res;
      },
      'library.universes.delete': async (p, ctx) => {
        return deleteRecord('universe', reqString(p, 'id'), reqBody(p));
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
        await mirrorBookSize('lorebook', bookId, res.size);
        return res.entry;
      },
      'library.lorebooks.entries.update': async (p, ctx) => {
        const bookId = reqString(p, 'bookId');
        const entryId = reqString(p, 'entryId');
        const body = reqBody(p);
        const res = await requestSave<LorebookEntryResponse>(
          'lorebooks.entries.update',
          { params: { id: bookId, entryId }, body },
          (current) =>
            holdsUpdate(current, body) ? ({ entry: current } as LorebookEntryResponse) : null,
        );
        await putRecord('lorebook_entry', res.entry.id, res.entry);
        await mirrorBookSize('lorebook', bookId, res.size);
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
        const res = (await requestDelete(
          'lorebooks.entries.delete',
          { id: bookId, entryId },
          reqBody(p),
        )) as LorebookEntryDeleteResponse;
        await removeRecord('lorebook_entry', entryId);
        await mirrorBookSize('lorebook', bookId, res.size);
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
      'library.universes.addCharacters': async (p) => {
        return requestRoute<BundleImportResponse>('universes.characters.add', {
          params: { id: reqString(p, 'id') },
          body: reqBody(p),
        });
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
      'library.sources.get': async (p) => {
        return requestRoute<EntitySourceResponse>('library.sources.get', {
          params: { kind: reqString(p, 'kind'), id: reqString(p, 'id') },
        });
      },
      'library.sources.reset': async (p) => {
        return requestRoute<EntitySourceResponse>('library.sources.reset', {
          params: { kind: reqString(p, 'kind'), id: reqString(p, 'id') },
          body: reqBody(p),
        });
      },
      'library.sources.check': async (p) => {
        return requestRoute<EntitySourceResponse>('library.sources.check', {
          params: { kind: reqString(p, 'kind'), id: reqString(p, 'id') },
          body: {},
        });
      },
      'library.sources.update': async (p) => {
        return requestRoute<EntitySourceResponse>('library.sources.update', {
          params: { kind: reqString(p, 'kind'), id: reqString(p, 'id') },
          body: reqBody(p),
        });
      },
      'library.links.import': async (p) => {
        return requestRoute<SillyTavernImportResponse>('library.links.import', { body: reqBody(p) });
      },
      'library.templates.list': async (p, ctx) => {
        return readTemplates();
      },
      'library.sillyTavern.preview': async (p, ctx) => {
        return applySillyTavernRoute('library.sillyTavern.preview', p);
      },
      'library.sillyTavern.import': async (p, ctx) => {
        return applySillyTavernRoute('library.sillyTavern.import', p);
      },
      'library.templates.import': async (p, ctx) => {
        const res = await requestRoute<TemplatesImportResponse>('library.templates.import', {
          body: reqBody(p),
        });
        // It also answered what a new profile starts with, for every window.
        await rereadMirror(ctx, readTemplates);
        return res;
      },
      'library.bundles.import': async (p, ctx) => {
        const body = reqBody(p) as { bundle?: { kind?: string }; text?: string };
        const res = await requestRoute<BundleImportResponse>('bundles.import', { body });
        // The library reads its collections again; connections are mirrored here.
        if (body.text !== undefined || body.bundle?.kind === 'connection') {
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
        const response = await requestRaw('bundles.archive.export', {
          params: { kind, id },
          query: { ...(p.music === true ? { music: '1' } : {}), ...(p.pictures === false ? { pictures: '0' } : {}) },
        });
        const bytes = await response.arrayBuffer();
        return { bytes, contentType: response.headers.get('content-type') ?? 'application/zip' };
      },
      'library.bundles.importArchive': async (p, ctx) => {
        const mode = optString(p, 'mode');
        const file = optString(p, 'file');
        const data = p.data;
        if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data) && typeof data !== 'string') {
          throw new ContractError('params', 'library.bundles.importArchive requires binary data');
        }
        return requestWithRawBody<BundleImportResponse>('bundles.importArchive', {
          query: { ...(mode ? { mode } : {}), ...(file ? { file } : {}) },
          body: data as BodyInit,
          contentType: optString(p, 'contentType') ?? 'application/zip',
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
        const kind = mediaKind(p);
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
      'media.list': async (p) => {
        const kind = mediaKind(p);
        const res = await requestRoute<EntityMediaListResponse>(mediaRoute(kind, 'list'), {
          params: mediaParams(kind, reqString(p, 'id')),
        });
        return res.assets;
      },
      'media.trackBytes': async (p) => {
        const kind = mediaKind(p);
        const response = await requestRaw(mediaRoute(kind, 'bytes'), {
          params: mediaParams(kind, reqString(p, 'id'), reqString(p, 'assetId')),
        });
        return response.arrayBuffer();
      },
      'media.trackSound': async (p) =>
        requestRoute('media.trackSound', { params: { assetID: reqString(p, 'assetId') }, body: reqBody(p) }),
      'media.avatars': async () => {
        const res = await requestRoute<EntityAvatarsResponse>('media.avatars');
        await mirrorSingleton('avatars', res);
        return res;
      },
      'media.pictureAvatars': async (p) =>
        requestRoute<PictureAvatarsResponse>('media.pictureAvatars', { body: reqBody(p) }),
      'media.fromChat': async (p) =>
        requestRoute<EntityMediaAssetResponse>('chats.images.gallery', {
          params: { id: reqString(p, 'chatId'), imageID: reqString(p, 'imageId') },
          body: reqBody(p),
        }),
      'media.picturePrompt': async (p) =>
        requestRoute<CardPrompt>('media.picturePrompt', { body: reqBody(p) }),
      'media.tags': async (p) => {
        const res = await requestRoute<EntityMediaListResponse>(mediaRoute(mediaKind(p), 'tags'), {
          params: mediaParams(mediaKind(p), reqString(p, 'id')),
          body: reqBody(p),
        });
        return res.assets;
      },
      'media.reorder': async (p) => {
        const res = await requestRoute<EntityMediaListResponse>(
          mediaRoute(mediaKind(p), 'reorder'),
          { params: mediaParams(mediaKind(p), reqString(p, 'id')), body: reqBody(p) },
        );
        return res.assets;
      },
      'media.update': async (p, ctx) => {
        const kind = mediaKind(p);
        const id = reqString(p, 'id');
        const assetId = reqString(p, 'assetId');
        return requestRoute<EntityMediaAssetResponse>(mediaRoute(kind, 'update'), {
          params: mediaParams(kind, id, assetId),
          body: reqBody(p),
        });
      },
      'media.delete': async (p, ctx) => {
        const kind = mediaKind(p);
        const id = reqString(p, 'id');
        const assetId = reqString(p, 'assetId');
        return requestRoute(mediaRoute(kind, 'delete'), {
          params: mediaParams(kind, id, assetId),
          body: reqBody(p),
        });
      },
      'admin.accounts.list': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').AccountsResponse>(
          'admin.accounts.list',
        );
        return { items: res.accounts };
      },
      'admin.accounts.create': async (p, ctx) => {
        const res = await requestRoute<AccountResponse>('admin.accounts.create', {
          body: reqBody(p),
        });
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
        await ctx.refreshAuth();
        return res.account;
      },
      'admin.accounts.delete': async (p, ctx) => {
        const id = reqString(p, 'id');
        const res = await requestRoute('admin.accounts.delete', {
          params: { id },
          body: reqBody(p),
        });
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
      'admin.accounts.signOut': async (p, ctx) =>
        requestRoute('admin.accounts.signOut', { params: { id: reqString(p, 'id') }, body: {} }),
      'admin.accounts.stats': async (p, ctx) => requestRoute('admin.accounts.stats'),
      'admin.accounts.usage': async (p, ctx) =>
        requestRoute('admin.accounts.usage', { params: { id: reqString(p, 'id') } }),
      'admin.load': async (p, ctx) => requestRoute('admin.load'),
      'admin.audit.list': async (p, ctx) => {
        const res = await requestRoute<AdminAuditResponse>('admin.audit.list', {
          query: optRecord(p, 'query') as RequestOptions['query'],
        });
        return { items: res.events };
      },
      'admin.systemConfig.get': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').SystemConfigResponse>(
          'admin.systemConfig.get',
        );
        return res;
      },
      'admin.systemConfig.update': async (p, ctx) => {
        const res = await requestRoute<import('../contracts/wire.generated').SystemConfigPatchResponse>(
          'admin.systemConfig.update',
          { body: reqBody(p) },
        );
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
      'admin.serverSetup.get': async () => requestRoute('admin.serverSetup.get'),
      'admin.homeAccess.get': async () => requestRoute('admin.homeAccess.get'),
      'admin.homeAccess.update': async (p) => requestRoute('admin.homeAccess.update', { body: reqBody(p) }),
      'admin.homeAccess.forget': async () => requestRoute('admin.homeAccess.forget'),
      'admin.homeAccess.check': async () => requestRoute('admin.homeAccess.check', { body: {} }),
      'admin.homeAccess.tailscale': async (p) => requestRoute('admin.homeAccess.tailscale', { body: reqBody(p) }),
      'admin.companion.control': async (p, ctx) => {
        const action = reqString(p, 'action');
        return requestRoute('admin.companion.control', {
          params: { action },
          body: {},
        });
      },
      'admin.backups.list': async () => {
        const res = await requestRoute<{ backups: unknown[] }>('admin.backups.list');
        return { items: res.backups };
      },
      'admin.backups.get': async (p) => {
        return requestRoute('admin.backups.get', { params: { name: reqString(p, 'id') } });
      },
      'admin.backups.create': async () => {
        return requestRoute('admin.backups.create', { body: {} });
      },
      'admin.backups.delete': async (p) => {
        return requestDelete('admin.backups.delete', { name: reqString(p, 'id') }, undefined);
      },
      'admin.backups.restore': async (p, ctx) => {
        const name = reqString(p, 'id');
        return requestRoute('admin.backups.restore', { params: { name }, body: {} });
      },
      'admin.backups.applyRestore': async () => {
        return requestRoute('admin.backups.pending.apply', { body: {} });
      },
      'admin.backups.cancelRestore': async () => {
        await requestRoute('admin.backups.pending.cancel', { body: {} });
        return {};
      },
      'admin.backups.databases': async (p) => {
        return requestRoute('admin.backups.databases', {
          query: p.check === true ? { check: 'true' } : undefined,
        });
      },
      'admin.backups.pending.get': async (p, ctx) => {
        return requestRoute('admin.backups.pending.get');
      },
} satisfies Record<RpcMethodId, RpcHandler>;

const rpcMethodMap: ReadonlyMap<string, RpcHandler> = new Map(
  RPC_METHOD_IDS.map((id): [string, RpcHandler] => [id, rpcMethodHandlers[id]]),
);

/** Read a chat's stored card records and replace their mirror. */
async function loadExtensions(chatId: string): Promise<ChatExtensionsResponse> {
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
  await putRecord('chat_extensions', chatId, { definitions: res.definitions, layouts: res.layouts, pictures: res.pictures, owners: res.owners });
  return res;
}

/**
 * Records change through commands and have no events of their own, so they are
 * read again after a command or a reply. A chat whose card declares none costs
 * no request.
 */
export async function refreshExtensions(chatId: string): Promise<void> {
  const known = await getRecordDoc<{ definitions?: unknown[] }>('chat_extensions', chatId);
  if (known?.data?.definitions?.length) await loadExtensions(chatId);
}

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
