// Shared view-model and result types for Pinia stores. Pure types (type-only
// contract imports are erased) so pure helper modules and tests can import
// them freely.

import type {
  ActionOwner,
  ChatImageResponse,
  ChatRow,
  ChatSearchHit,
  ChatSettings,
  JobResponse,
  SessionInfo,
} from '../contracts/wire.generated';

export type { ProfileLeftOut } from '@/sync';

/** Normalized UI error shape used by all stores (derived from ApiError/RpcErrorShape). */
export interface UiError {
  message: string;
  code: string;
  status?: number;
  requestId?: string;
  retryable?: boolean;
  /** Seconds to wait after a throttled (429/throttled/queue_full) response. */
  retryAfter?: number;
  network?: boolean;
  current?: unknown;
  details?: unknown;
}

/** Field-level validation issue shared by pure core helpers and forms. */
export interface FieldIssue {
  path: string;
  message: string;
}

/** Typed outcome for store mutations (ok=false carries the captured UiError). */
export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: UiError };

/** Common outcome wrapper for store mutations (ok=false carries error or reason). */
export interface ActionResult<T = undefined> {
  ok: boolean;
  value?: T;
  error?: UiError;
  reason?: string;
}

/** Outcome of queuing a chat send action. */
export interface SendResult {
  ok: boolean;
  messageKey?: string;
  error?: UiError;
  reason?: string;
}

/** Server chat row projection alias consumed by turns/tests/views. */
export type Row = ChatRow;
/** Server image row alias (in-chat image rows carry no URL; use bytes route). */
export type ImageRow = ChatImageResponse;
/** Server job mirror alias. */
export type JobDocView = JobResponse;
/** Server session info alias. */
export type Session = SessionInfo;
/** Server action owner alias (`{kind, id}`). */
export type Owner = ActionOwner;
/** Server chat settings alias (`{values, revision, updated_at}`). */
export type ChatSettingsDoc = ChatSettings;

/** Chat sync health states (health store map values). */
export type ChatHealth = 'ok' | 'stale' | 'resyncing' | 'offline';

/** Sync connection states copied structurally from sync/worker-rpc SyncState. */
export type SyncConnectionState =
  | 'booting'
  | 'step_up'
  | 'authenticated'
  | 'anonymous'
  | 'needs_setup'
  | 'error';

/** Chat/profile search query matching the real search route query keys. */
export interface SearchQuery {
  q: string;
  limit?: number;
  /** Next page of an empty-query browse. */
  cursor?: string;
}

/** Reactive search result state (in-chat strip, per-chat browser, global). */
export interface SearchState {
  query: string;
  hits: ChatSearchHit[];
  searching: boolean;
  error: UiError | null;
}

/** Generic JSON-ish entity record used by the collections workspace. */
export interface CollectionEntity {
  id: string;
  name?: string;
  display_name?: string;
  title?: string;
  description?: string;
  tags?: string[];
  revision?: number;
  updated_at?: number;
  created_at?: number;
  [key: string]: unknown;
}

/** Job state labels surfaced by the server job views. */
export type JobState = 'queued' | 'running' | 'done' | 'cancelled' | 'error';
