import type {
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
} from '../contracts/wire.generated';
import type { RpcErrorShape } from './transport';
import type { RpcMethodId } from './rpc-contract';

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

/**
 * One fixed name and one script URL: the browser runs at most one sync worker
 * for all windows.
 */
export const WORKER_NAME = 'nuxtui-sync';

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
}

export interface StatusPushMessage {
  kind: 'status';
  status: SyncStatus;
}

/** Sent by the worker on every port attach, before the status push. */
export interface WorkerHelloMessage {
  kind: 'hello';
  epoch: string;
}

/** Sent by the worker when a chat is deleted locally or via server scope_removed. */
export interface ChatDeletedPushMessage {
  kind: 'chat-deleted';
  chatId: string;
}

/** The worker's last message: the session ended and the worker closes. */
export interface WorkerRetiredMessage {
  kind: 'retired';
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
};

/** Fill defaults for persisted status rows and the local booting sentinel. */
export function normalizeSyncStatus(raw: unknown): SyncStatus {
  if (!raw || typeof raw !== 'object') return { ...BOOTING_SYNC_STATUS };
  const source = raw as Partial<SyncStatus>;
  return {
    ...BOOTING_SYNC_STATUS,
    ...source,
    epoch: typeof source.epoch === 'string' ? source.epoch : '',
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
