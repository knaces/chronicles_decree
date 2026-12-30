import Dexie from 'dexie';
import type { Table } from 'dexie';
import type { JsonObject, JsonValue } from '../contracts/common';
import type {
  Chat,
  ChatImageResponse,
  ChatRow,
  ChatSettings,
  JobResponse,
} from '../contracts/wire.generated';
import type { ActionOwner } from '../contracts/wire.generated';
import { jobKindFor } from '../shared/jobs';
import { UI_ID } from '../shared/ui-id';
import type { OutboxRow } from './outbox';

// The one Dexie database shared by the SharedWorker and every tab/popout.
// Documents mirror the generated wire read shapes plus local routing/tracking
// fields (chatId keys, pending flags, local timestamps). The mirror is a copy of
// the server and is read again after every sign-in; typed drafts and unsent
// outbox rows exist only here and stay with their account.

/** Ends the name of every interface's database, whatever its version; a log out finds them by it. */
export const DB_SUFFIX = '-ui-v3';
/** One fixed name for every build of this interface. */
export const DB_NAME = `${UI_ID}${DB_SUFFIX}`;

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
  /** When the chat's contents were last read; 0 while only its list entry is known. */
  synced_at: number;
};

export type RowDoc = ChatRow & {
  chatId: string;
  /** When the first words appeared here (ms); unknown for a reply nobody watched. */
  shownAt?: number;
  /**
   * When this version was written while the app looked on (ms). Edits, swipes
   * back to an older version and history that is read again never set it.
   */
  writtenAt?: number;
  /** A rule has this reply reworded: its last words are still to come. */
  rewording?: boolean;
};

/** The copy to keep of a message from the server; the same text keeps what is known of it here. */
export function mirroredRow(
  row: RowDoc,
  before: RowDoc | undefined,
  written?: { at: number; shownAt?: number },
): RowDoc {
  const { shownAt, writtenAt, rewording }: Partial<RowDoc> = written
    ? { shownAt: written.shownAt, ...(row.role === 'user' ? {} : { writtenAt: written.at }) }
    : before?.text === row.text
      ? before
      : {};
  return {
    ...row,
    ...(shownAt ? { shownAt } : {}),
    ...(writtenAt ? { writtenAt } : {}),
    ...(rewording ? { rewording } : {}),
  };
}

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
  /** When its first visible text arrived (ms). */
  shownAt?: number;
}

/** Guided artifact row payload; `sources` are the web pages behind it. */
export interface GuidedArtifactRow {
  kind: string;
  artifact: unknown;
  sources?: { url: string; title?: string }[];
}

/** One spoken part of a row; `part` counts from 0 of `parts`. */
export interface AudioPartRow {
  id: string;
  row_id: string;
  part: number;
  parts: number;
  text: string;
}

/** A finished draft of the user's next message. */
export interface MessageDraftRow {
  text: string;
}

export type LiveArtifactDoc =
  | { kind: 'image'; row: ChatImageResponse }
  | { kind: 'audio'; row: AudioPartRow }
  | { kind: 'draft'; row: MessageDraftRow }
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
  extendRowId?: string;
  rewriteRowId?: string;
  throttled?: { attempt: number; retryAfter: number; network: boolean };
  outcome?: Record<string, unknown>;
  error?: string;
  code?: string;
  updatedAt: number;
  createdAt: number;
}

/** Job mirror: generated JobResponse plus local chat mapping/artifacts. */
export interface RetryAction {
  type: 'regenerate' | 'continue' | 'party';
  payload: JsonObject;
}

export type JobDoc = JobResponse & {
  chatId: string | null;
  localUpdatedAt: number;
  artifacts?: LiveArtifactDoc[];
  throttled?: boolean;
  outcome?: Record<string, unknown> | null;
  /** What the window that asked for it said it is for. */
  about?: JsonObject;
  /** The action that writes what a stopped server left unwritten; null when nothing does. */
  retry?: RetryAction | null;
};

export interface DraftDoc {
  key: string;
  chatId: string;
  text: string;
  updatedAt: number;
  /** Holds a message a restore kept from being sent, until its chat is checked. */
  unsent?: true;
}

/** A document being turned into lorebook entries; this browser only. */
export interface DocumentRunDoc {
  key: string;
  /** New with every write; a window changes only the one it knows. */
  revision: string;
  data: JsonValue;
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
  documentRuns!: Table<DocumentRunDoc, string>;
  uiState!: Table<UiStateDoc, [string, string, string, string]>;
  outbox!: Table<OutboxRow, number>;
  records!: Table<RecordDoc, [string, string]>;
  extensions!: Table<ExtensionDoc, [string, string, string, string]>;

  constructor() {
    super(DB_NAME);
    // Raise when a table or index changes; older open connections close themselves.
    this.version(3).stores({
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
    this.version(4).stores({ documentRuns: 'key' });
    // A chat has one lorebook now, in one record; its entries kept their ids.
    this.version(5).upgrade(async (tx) => {
      await tx.table('records').where('kind').anyOf('chat_lorebook', 'chat_lorebook_entry').delete();
      const saves = tx.table('outbox').filter((row: OutboxRow) => row.actionType?.startsWith('chats.lorebooks.') === true);
      await saves.modify((row: OutboxRow, ref: { value?: OutboxRow }) => {
        if (row.actionType!.startsWith('chats.lorebooks.entries.')) row.actionType = row.actionType!.replace('lorebooks', 'lorebook');
        else delete ref.value; // the name or removal of a book
      });
    });
  }
}

export const db = new ChroniclesDb();

/**
 * When someone last used the app in this browser. All interfaces of the server
 * share the session, so one nobody used must not end it while another is in use.
 */
class ActivityDb extends Dexie {
  meta!: Table<MetaRow, string>;

  constructor() {
    super('chronicles-activity');
    this.version(1).stores({ meta: 'key' });
  }
}

const activityDb = new ActivityDb();

/** The table a meta key lives in. */
export function metaTable(key: string): Table<MetaRow, string> {
  return key === META_LAST_ACTIVE ? activityDb.meta : db.meta;
}

/** This page or worker writes nothing more to the browser's databases. */
export function closeDatabases(): void {
  db.close();
  activityDb.close();
}

export const META_CAPABILITIES = 'capabilities';
/** Server session the mirror was read in; another one means reading it again. */
export const META_MIRROR_SESSION = 'mirror:session';
/** Last restore the server reported; another one means its data was replaced. */
export const META_RESTORE_ID = 'mirror:restore';
export const META_AUTH_STATUS = 'auth:status';
export const META_ACCOUNT = 'auth:account';
/** Single owner of the `sync:status` meta key read by the facade stream. */
export const META_SYNC_STATUS = 'sync:status';
/** Worker heartbeat row; see `worker-heartbeat.ts`. */
export const META_WORKER_HEARTBEAT = 'worker_heartbeat';
/** When a window was last visible (ms); written by windows, read by the worker. */
export const META_LAST_VIEWED = 'last_viewed';
/** When someone last used a window (ms), kept only while a time limit needs it. */
export const META_LAST_ACTIVE = 'last_active';
/** Random name of this browser, kept by a log out; it only finds the drafts left here. */
export const META_BROWSER_ID = 'browser:id';
/** Set until the drafts kept at a log out were read back. */
export const META_KEPT_DRAFTS_DUE = 'drafts:due';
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
/** Party members a job had announced when a snapshot dropped its live text. */
export const jobMembersKey = (jobId: string): string => `job:${jobId}:members`;

export function chatLastSeqKey(chatId: string): string {
  return `chatLastSeq:${chatId}`;
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const row = await metaTable(key).get(key);
  return row ? (row.value as T) : undefined;
}

export async function setMeta<T>(key: string, value: T): Promise<void> {
  await metaTable(key).put({ key, value, updatedAt: Date.now() });
}

export async function deleteMeta(key: string): Promise<void> {
  await metaTable(key).delete(key);
}

/** Job kind for an action operation (job mirror fallback when none exists yet). */
export function jobKindForOperation(operation: string | null | undefined): string {
  return jobKindFor(operation ?? '');
}

export function isLiveJobState(state: string): boolean {
  return state === 'queued' || state === 'running';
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
    db.documentRuns,
    db.uiState,
    db.outbox,
    db.records,
    db.extensions,
  ];
}

/** Clear what the server can send again, inside an open rw transaction. */
export async function clearServerCopy(): Promise<void> {
  await Promise.all([
    db.chats.clear(),
    db.rows.clear(),
    db.images.clear(),
    db.jobs.clear(),
    db.live.clear(),
    db.uiState.clear(),
    db.records.clear(),
    db.extensions.clear(),
  ]);
}

/** Clear every mirror data table inside an open rw transaction (never `meta`). */
export async function clearMirrorDataTables(): Promise<void> {
  await Promise.all([
    clearServerCopy(),
    db.drafts.clear(),
    db.documentRuns.clear(),
    db.outbox.clear(),
  ]);
}

/** Clear every table and meta row, for a log out; a profile reset uses `resetLocalMirror`. */
export async function clearAllTables(keepMeta: readonly string[] = []): Promise<void> {
  await db.transaction('rw', mirrorTables(), async () => {
    await Promise.all([db.meta.where('key').noneOf(keepMeta).delete(), clearMirrorDataTables()]);
  });
  await activityDb.meta.clear();
}

/**
 * Do something with the database of every other interface used in this browser.
 * It may be of another version, so nothing about its tables is certain.
 */
export async function eachOtherDatabase(use: (other: Dexie) => Promise<void>): Promise<void> {
  const names = await Dexie.getDatabaseNames().catch(() => []);
  for (const name of names) {
    if (name === DB_NAME || !name.endsWith(DB_SUFFIX)) continue;
    const other = new Dexie(name);
    try {
      await other.open();
      await use(other);
    } catch {
      // Gone or unreadable: nothing to do there.
    } finally {
      other.close();
    }
  }
}
