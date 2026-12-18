import type {
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
} from '../contracts/wire.generated';
import type { RpcErrorShape } from './transport';

// Shared port protocol between tabs/popouts and the SharedWorker.
// All messages are structured-clone-safe objects (no Error instances).

export interface RpcRequest {
  kind: 'rpc';
  id: string;
  method: string;
  params?: unknown;
}

export interface OutboxNudgeMessage {
  kind: 'outbox-nudge';
}

export type TabToWorkerMessage = RpcRequest | OutboxNudgeMessage;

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
}

export interface StatusPushMessage {
  kind: 'status';
  status: SyncStatus;
}

export type WorkerToTabMessage = RpcResponse | StatusPushMessage;

export const META_SYNC_STATUS_KEY = 'sync:status';

export function isRpcResponse(message: unknown): message is RpcResponse {
  if (!message || typeof message !== 'object') return false;
  return (message as { kind?: unknown }).kind === 'rpc-result';
}

export function isStatusPush(message: unknown): message is StatusPushMessage {
  if (!message || typeof message !== 'object') return false;
  return (message as { kind?: unknown }).kind === 'status';
}
