import type {
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
} from '../contracts/wire.generated';
import type { RpcErrorShape } from './transport';
import type { RpcMethodId } from './rpc-contract';
import { WORKER_BUILD_ID } from './build-id';

// Shared port protocol between tabs/popouts and the SharedWorker.
// All messages are structured-clone-safe objects (no Error instances).

export interface RpcRequest {
  kind: 'rpc';
  id: string;
  method: RpcMethodId;
  params?: unknown;
}

export interface OutboxNudgeMessage {
  kind: 'outbox-nudge';
}

/** Tab -> worker: drop this port from the worker's attached port set. */
export interface PortCloseMessage {
  kind: 'port-close';
}

/** Tab -> worker: explicit same-instance reattach after a prior connection. */
export interface ReconnectMessage {
  kind: 'reconnect';
}

export type TabToWorkerMessage =
  | RpcRequest
  | OutboxNudgeMessage
  | PortCloseMessage
  | ReconnectMessage;

/** Port protocol version spoken by tabs and the sync worker. */
export const WORKER_PROTOCOL_VERSION = 1;
/**
 * Local Dexie schema/DB version and `META_SCHEMA_VERSION` marker value.
 * Bump on any table/index change: the DB name is versioned by schema, so a
 * stale connection/worker can never block the current schema's open, and the
 * boot marker still wipes mismatched/marker-less data in the current DB.
 */
export const SYNC_SCHEMA_VERSION = 3;

export interface WorkerIdentity {
  protocol: number;
  schemaVersion: number;
  buildId: string;
}

export const WORKER_IDENTITY: WorkerIdentity = {
  protocol: WORKER_PROTOCOL_VERSION,
  schemaVersion: SYNC_SCHEMA_VERSION,
  buildId: WORKER_BUILD_ID,
};

/** Deterministic SharedWorker name: one instance per identity tuple. */
export function workerNameFor(identity: WorkerIdentity): string {
  return `nuxtui-sync:v${identity.protocol}:s${identity.schemaVersion}:${identity.buildId}`;
}

export const WORKER_NAME = workerNameFor(WORKER_IDENTITY);

/** True when a worker hello announces the local protocol/schema/build identity. */
export function helloMatchesWorkerIdentity(
  hello: Pick<WorkerHelloMessage, 'protocol' | 'schemaVersion' | 'buildId'>,
): boolean {
  return (
    hello.protocol === WORKER_PROTOCOL_VERSION &&
    hello.schemaVersion === SYNC_SCHEMA_VERSION &&
    hello.buildId === WORKER_BUILD_ID
  );
}

export interface RpcResultSuccess {
  kind: 'rpc-result';
  id: string;
  ok: true;
  data?: unknown;
}

export interface RpcResultFailure {
  kind: 'rpc-result';
  id: string;
  ok: false;
  error: RpcErrorShape;
}

export type RpcResponse = RpcResultSuccess | RpcResultFailure;

export type SyncState =
  | 'booting'
  | 'step_up'
  | 'authenticated'
  | 'anonymous'
  | 'needs_setup'
  | 'error';

export interface SyncStatus {
  state: SyncState;
  capabilities: CapabilitiesResponse | null;
  authStatus: AuthStatusResponse | null;
  account: Account | null;
  authMode: string | null;
  hasAccounts: boolean;
  setupAllowed: boolean;
  needsSetup: boolean;
  error: RpcErrorShape | null;
  online: boolean;
  updatedAt: number;
  /** Worker instance epoch; '' on the local booting sentinel or pre-epoch rows. */
  epoch: string;
  /** Worker port protocol version that produced this status. */
  protocol: number;
  /** Local Dexie schema version opened by the worker. */
  schemaVersion: number;
}

export interface StatusPushMessage {
  kind: 'status';
  status: SyncStatus;
}

/** Sent by the worker on every port attach, before the status push. */
export interface WorkerHelloMessage {
  kind: 'hello';
  epoch: string;
  protocol: number;
  schemaVersion: number;
  buildId: string;
}

/** Sent by the worker when a chat is deleted locally or via server scope_removed. */
export interface ChatDeletedPushMessage {
  kind: 'chat-deleted';
  chatId: string;
}

/** Sent by the worker as it gives up ownership to another worker. */
export interface WorkerRetiredMessage {
  kind: 'retired';
  /** Build that owns syncing now. */
  buildId: string;
}

export type WorkerToTabMessage =
  | RpcResponse
  | StatusPushMessage
  | WorkerHelloMessage
  | ChatDeletedPushMessage
  | WorkerRetiredMessage;

/** Single owner of the initial/booting sync status shared by worker, facade, stores. */
export const BOOTING_SYNC_STATUS: SyncStatus = {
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
  epoch: '',
  protocol: WORKER_PROTOCOL_VERSION,
  schemaVersion: SYNC_SCHEMA_VERSION,
};

/**
 * Fill epoch/protocol/schemaVersion defaults for persisted status rows written
 * before those fields existed or for the local booting sentinel.
 */
export function normalizeSyncStatus(raw: unknown): SyncStatus {
  if (!raw || typeof raw !== 'object') return { ...BOOTING_SYNC_STATUS };
  const source = raw as Partial<SyncStatus>;
  return {
    ...BOOTING_SYNC_STATUS,
    ...source,
    epoch: typeof source.epoch === 'string' ? source.epoch : '',
    protocol: typeof source.protocol === 'number' ? source.protocol : WORKER_PROTOCOL_VERSION,
    schemaVersion:
      typeof source.schemaVersion === 'number' ? source.schemaVersion : SYNC_SCHEMA_VERSION,
  };
}

export function isRpcResponse(message: unknown): message is RpcResponse {
  if (!message || typeof message !== 'object') return false;
  return (message as { kind?: unknown }).kind === 'rpc-result';
}

export function isStatusPush(message: unknown): message is StatusPushMessage {
  if (!message || typeof message !== 'object') return false;
  return (message as { kind?: unknown }).kind === 'status';
}

export function isHelloMessage(message: unknown): message is WorkerHelloMessage {
  if (!message || typeof message !== 'object') return false;
  return (message as { kind?: unknown }).kind === 'hello';
}

export function isChatDeletedPush(message: unknown): message is ChatDeletedPushMessage {
  if (!message || typeof message !== 'object') return false;
  const source = message as { kind?: unknown; chatId?: unknown };
  return source.kind === 'chat-deleted' && typeof source.chatId === 'string';
}
