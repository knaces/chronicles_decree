import Dexie from 'dexie';
import type { Table } from 'dexie';
import type { JsonValue } from '../contracts/common';
import type {
  Chat,
  ChatImageResponse,
  ChatRow,
  ChatRowMeta,
  ChatSettings,
  JobResponse,
} from '../contracts/wire.generated';
import type { ActionOwner } from '../contracts/wire.generated';
import { jobKindFor } from '../shared/jobs';
import type { OutboxRow } from './outbox';
import { SYNC_SCHEMA_VERSION } from './worker-rpc';

// The one Dexie database shared by the SharedWorker and every tab/popout.
// Documents mirror the generated wire read shapes plus local routing/tracking
// fields (chatId keys, pending flags, local timestamps). Disposable client
// mirror: the DB name is versioned by `SYNC_SCHEMA_VERSION` so old-schema
// connections/workers are abandoned and never block the current schema's
// `open()`; boot verifies `META_SCHEMA_VERSION` and wipes/recreates current-DB
// data tables + meta (keeping capabilities) on absent/mismatched schema.

export const DB_NAME = `nuxtui-ui-v${SYNC_SCHEMA_VERSION}`;

export interface MetaRow {
  key: string;
  value: unknown;
  updatedAt: number;
}

/** Chat registry row plus its settings snapshot and local paging markers. */
export type ChatDoc = Chat & {
  settings: ChatSettings;
  has_more_rows: boolean;
  has_more_images: boolean;
  synced_at: number;
};

export type RowDoc = ChatRow & { chatId: string };

export type ImageDoc = ChatImageResponse & {
  chatId: string;
  /** Indexed key for anchor_turn_id (undefined when unanchored). */
  anchorTurnId?: string;
};

export type StageState = 'start' | 'streaming' | 'done' | 'remove' | 'error';

export interface LiveStageDoc {
  id: string;
  kind?: string;
  state: StageState;
  role?: string;
  author?: string;
  member_id?: string;
  origin?: string;
  position?: number;
  text: string;
  reasoning?: string;
  error?: string | null;
  code?: string | null;
  deltaSeq?: number;
  reasoningSeq?: number;
}

/** Guided artifact row payload: `{kind, artifact}`. */
export interface GuidedArtifactRow {
  kind: string;
  artifact: unknown;
}

export type LiveArtifactDoc =
  | { kind: 'image'; row: ChatImageResponse }
  | { kind: 'guided'; row: GuidedArtifactRow };

/** Materialized live turn document for one active job stream. */
export interface LiveDoc {
  jobId: string;
  chatId: string | null;
  actionId?: string;
  operation: string | null;
  kind?: string;
  owner?: ActionOwner;
  status: 'running' | 'throttled';
  stages: LiveStageDoc[];
  artifacts: LiveArtifactDoc[];
  committedRowIds: string[];
  committedRows: ChatRow[];
  cursors: { job: number; stages: Record<string, number> };
  throttled?: { attempt: number; retryAfter: number; network: boolean };
  outcome?: Record<string, unknown>;
  error?: string;
  code?: string;
  updatedAt: number;
  createdAt: number;
}

/** Job mirror: generated JobResponse plus local chat mapping/artifacts. */
export type JobDoc = JobResponse & {
  chatId: string | null;
  localUpdatedAt: number;
  artifacts?: LiveArtifactDoc[];
  throttled?: boolean;
  outcome?: Record<string, unknown> | null;
};

export interface DraftDoc {
  key: string;
  chatId: string;
  text: string;
  updatedAt: number;
}

export interface UiStateDoc {
  /** Local owner id (injected because wire rows omit `ui`). */
  ui: string;
  namespace: string;
  key: string;
  scope: string;
  value: JsonValue;
  revision: number;
  schemaVersion: number;
  updatedAt: number;
  pending: boolean;
  /** Local wall-clock timestamp of the last mirror change. */
  localUpdatedAt: number;
  bytes?: number;
}

export interface RecordDoc<T = unknown> {
  kind: string;
  id: string;
  data: T;
  updatedAt: number;
}

export interface ExtensionDoc {
  chatId: string;
  extUid: string;
  namespace: string;
  entry: string;
  value: JsonValue;
  revision: number;
  createdAt: number;
  updatedAt: number;
  storedAt: number;
}

export class ChroniclesDb extends Dexie {
  meta!: Table<MetaRow, string>;
  chats!: Table<ChatDoc, string>;
  rows!: Table<RowDoc, [string, string]>;
  images!: Table<ImageDoc, [string, string]>;
  jobs!: Table<JobDoc, string>;
  live!: Table<LiveDoc, string>;
  drafts!: Table<DraftDoc, string>;
  uiState!: Table<UiStateDoc, [string, string, string, string]>;
  outbox!: Table<OutboxRow, number>;
  records!: Table<RecordDoc, [string, string]>;
  extensions!: Table<ExtensionDoc, [string, string, string, string]>;

  constructor() {
    super(DB_NAME);
    this.version(SYNC_SCHEMA_VERSION).stores({
      meta: 'key',
      chats: 'id',
      rows: '[chatId+id], [chatId+position]',
      images: '[chatId+id], [chatId+position], [chatId+anchorTurnId]',
      jobs: 'id, chatId, state',
      live: 'jobId',
      drafts: 'key',
      uiState: '[ui+namespace+key+scope]',
      outbox: '++seq, &messageKey, [state+seq], [group+state]',
      records: '[kind+id], kind',
      extensions: '[chatId+extUid+namespace+entry]',
    });
  }
}

export const db = new ChroniclesDb();

export const META_CAPABILITIES = 'capabilities';
export const META_SCHEMA_VERSION = 'schema:version';
export const META_AUTH_STATUS = 'auth:status';
export const META_ACCOUNT = 'auth:account';
/** Single owner of the `sync:status` meta key read by the facade stream. */
export const META_SYNC_STATUS = 'sync:status';
/** Worker dead-man-switch heartbeat row; see `worker-lease.ts`. */
export const META_WORKER_HEARTBEAT = 'worker_heartbeat';
/** Why the last worker start failed; kept after recovery for diagnosis. */
export const META_LAST_BOOT_ERROR = 'sync:last_boot_error';
export const META_UI_STATE_CURSOR = 'uiState:cursor';
export const META_UI_STATE_HYDRATED = 'uiState:hydrated';

export function jobCursorKey(jobId: string): string {
  return `jobCursor:${jobId}`;
}

export function jobChatKey(jobId: string): string {
  return `jobChat:${jobId}`;
}

export function chatLastSeqKey(chatId: string): string {
  return `chatLastSeq:${chatId}`;
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const row = await db.meta.get(key);
  return row ? (row.value as T) : undefined;
}

export async function setMeta<T>(key: string, value: T): Promise<void> {
  await db.meta.put({ key, value, updatedAt: Date.now() });
}

export async function updateMeta(key: string, updater: (prev: unknown) => unknown): Promise<void> {
  await db.transaction('rw', db.meta, async () => {
    const row = await db.meta.get(key);
    await db.meta.put({ key, value: updater(row?.value), updatedAt: Date.now() });
  });
}

export async function deleteMeta(key: string): Promise<void> {
  await db.meta.delete(key);
}

/** Job kind for an action operation (job mirror fallback when none exists yet). */
export function jobKindForOperation(operation: string | null | undefined): string {
  return jobKindFor(operation ?? '');
}

export function isLiveJobState(state: string): boolean {
  return state === 'queued' || state === 'running';
}

/** Empty committed-row meta helper for tests/builders. */
export function emptyRowMeta(): ChatRowMeta {
  return {};
}

/** Every Dexie table in one list; wipe/reset transactions share this scope. */
export function mirrorTables(): Table[] {
  return [
    db.meta,
    db.chats,
    db.rows,
    db.images,
    db.jobs,
    db.live,
    db.drafts,
    db.uiState,
    db.outbox,
    db.records,
    db.extensions,
  ];
}

/** Clear every mirror data table inside an open rw transaction (never `meta`). */
export async function clearMirrorDataTables(): Promise<void> {
  await Promise.all([
    db.chats.clear(),
    db.rows.clear(),
    db.images.clear(),
    db.jobs.clear(),
    db.live.clear(),
    db.drafts.clear(),
    db.uiState.clear(),
    db.outbox.clear(),
    db.records.clear(),
    db.extensions.clear(),
  ]);
}

/**
 * Fail-loud schema boot check: a matching `META_SCHEMA_VERSION` keeps the
 * local mirror as-is (normal reload preserves drafts/outbox/ui-state);
 * absent/mismatched markers (earlier-phase or stale schema) wipe every table
 * and all meta except capabilities, then write the current marker.
 */
export async function ensureLocalSchema(): Promise<void> {
  const existing = await db.meta.get(META_SCHEMA_VERSION);
  if (existing?.value === SYNC_SCHEMA_VERSION) return;
  await db.transaction('rw', mirrorTables(), async () => {
    const capabilities = await db.meta.get(META_CAPABILITIES);
    await db.meta.clear();
    await clearMirrorDataTables();
    if (capabilities) await db.meta.put(capabilities);
    await db.meta.put({
      key: META_SCHEMA_VERSION,
      value: SYNC_SCHEMA_VERSION,
      updatedAt: Date.now(),
    });
  });
}

/** Clear every table and meta row (tests; profile reset uses `resetLocalMirror`). */
export async function clearAllTables(): Promise<void> {
  await db.transaction('rw', mirrorTables(), async () => {
    await Promise.all([db.meta.clear(), clearMirrorDataTables()]);
  });
}
