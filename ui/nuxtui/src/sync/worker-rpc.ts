import type {
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
} from '../contracts/wire.generated';
import { UI_ID } from '../shared/ui-id';
import type { LogoutLeftovers } from './logout';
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
 * for all windows of this interface.
 */
export const WORKER_NAME = `${UI_ID}-sync`;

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
  /** The server has signed this browser in; the profile is still being read. */
  opening: boolean;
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
  /** Set after a log out: nothing of the profile may stay in this browser. */
  loggedOut?: LogoutReason;
}

/** `user`: someone pressed Log out. `inactive`: the profile's time was up. */
export type LogoutReason = 'user' | 'inactive';

/** What stopped a log out; null when it went through. */
export interface LogoutResult {
  left: LogoutLeftovers | null;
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
  opening: false,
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
