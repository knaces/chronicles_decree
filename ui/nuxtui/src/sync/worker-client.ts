import {
  ApiError,
  errorFromShape,
} from './transport';
import { errorMessage } from '../shared/errors';
import { onPageVisibility, pageVisible } from '../shared/page-visibility';
import type { RpcErrorShape } from './transport';
import { BOOTING_SYNC_STATUS, WORKER_NAME } from './worker-rpc';
import type {
  ChatDeletedPushMessage,
  OutboxNudgeMessage,
  LogoutReason,
  PortCloseMessage,
  ReconnectMessage,
  RpcRequest,
  RpcResponse,
  StatusPushMessage,
  SyncStatus,
  WorkerHelloMessage,
  WorkerToTabMessage,
} from './worker-rpc';
import { toCloneSafe } from './worker-core';
import { LONG_METHOD_IDS } from './rpc-contract';
import type { RpcMethodId } from './rpc-contract';

// Tab-side SharedWorker connection: request/response correlation with timeout,
// status push subscription, worker epoch/port handshake, and worker recreation
// on transport errors. Connecting can start a worker, so a hidden page never
// does it: whatever needs the worker waits until the page is visible.

export function isSharedWorkerSupported(): boolean {
  return typeof SharedWorker !== 'undefined';
}

const LONG_REQUEST_MS = 60 * 60_000;

export interface WorkerClientOptions {
  requestTimeoutMs?: number;
  /** Bounded automatic re-attaches after RPC timeouts before surfacing an error status. */
  maxTimeoutReconnects?: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  request: RpcRequest;
}

export type StatusListener = (status: SyncStatus) => void;

/** Worker port handshake observed on every new port bind (attach/reconnect). */
export interface WorkerConnection {
  epoch: string;
  /** Monotonic port-bind generation for this client (first bind = 1). */
  generation: number;
  /** True when the epoch differs from the previously connected worker instance. */
  epochChanged: boolean;
  /** True when rebinding after an earlier connection (not the first bind). */
  reconnected: boolean;
}

export type ConnectionListener = (connection: WorkerConnection) => void;

export type ChatDeletedListener = (chatId: string) => void;

function sameWorkerStatus(a: SyncStatus, b: SyncStatus): boolean {
  return (
    a.updatedAt === b.updatedAt &&
    a.state === b.state &&
    a.online === b.online &&
    a.error === b.error &&
    a.epoch === b.epoch
  );
}

export class WorkerClient {
  private worker: SharedWorker | null = null;
  private port: MessagePort | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly connectionListeners = new Set<ConnectionListener>();
  private readonly chatDeletedListeners = new Set<ChatDeletedListener>();
  private counter = 0;
  private readonly timeoutMs: number;
  private currentStatus: SyncStatus | null = null;
  private currentEpoch: string | null = null;
  /** Server session this page was loaded or signed in with. */
  private sessionId: string | null = null;
  private generation = 0;
  private helloPort: MessagePort | null = null;
  private pendingNudge = false;
  private reconnectScheduled = false;
  private explicitlyClosed = false;
  /** Workers that never said hello in a row; spaces out the next attempts. */
  private failedStarts = 0;
  /** The page waits for its reload; nothing is sent or received any more. */
  private sessionEnded = false;
  private readonly sessionEndedListeners = new Set<(loggedOut?: LogoutReason) => void>();
  private timeoutReconnects = 0;
  private readonly maxTimeoutReconnects: number;
  /** Work held until this hidden page is visible. */
  private readonly waiting = new Set<() => void>();
  private stopWaiting: (() => void) | null = null;

  constructor(options: WorkerClientOptions = {}) {
    this.timeoutMs = options.requestTimeoutMs ?? 30_000;
    this.maxTimeoutReconnects = options.maxTimeoutReconnects ?? 2;
  }

  /** Lazily create the SharedWorker and start the port. */
  connect(): void {
    this.explicitlyClosed = false;
    this.timeoutReconnects = 0;
    if (pageVisible()) this.ensureConnected();
    else this.whenVisible(this.attach);
  }

  /** Run once the page is visible (now, when it already is). */
  private whenVisible(run: () => void): void {
    if (pageVisible()) {
      run();
      return;
    }
    this.waiting.add(run);
    this.stopWaiting ??= onPageVisibility(() => {
      if (!pageVisible()) return;
      const ready = [...this.waiting];
      this.dropWaiting();
      for (const next of ready) next();
    });
  }

  private dropWaiting(): void {
    this.stopWaiting?.();
    this.stopWaiting = null;
    this.waiting.clear();
  }

  private readonly attach = (): void => {
    if (this.explicitlyClosed || this.port || !isSharedWorkerSupported()) return;
    try {
      this.ensureConnected();
    } catch {
      // Worker still unavailable; the next explicit RPC retries.
    }
  };

  get connected(): boolean {
    return this.port !== null;
  }

  get latestStatus(): SyncStatus | null {
    return this.currentStatus;
  }

  /** Epoch of the last worker instance this client handshook with. */
  get epoch(): string | null {
    return this.currentEpoch;
  }

  /** Server session this page works in; null until a signed-in status arrived. */
  get session(): string | null {
    return this.sessionId;
  }

  private ensureConnected(): MessagePort {
    if (this.port) return this.port;
    if (this.sessionEnded) {
      throw new ApiError({
        status: 0,
        code: 'session_ended',
        message: 'The session ended; this page is about to reload.',
        retryable: false,
        network: false,
      });
    }
    if (!isSharedWorkerSupported()) {
      throw new ApiError({
        status: 0,
        code: 'worker_unsupported',
        message: 'SharedWorker is not supported by this browser',
        retryable: false,
        network: false,
      });
    }
    let worker: SharedWorker;
    try {
      worker = new SharedWorker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
        name: WORKER_NAME,
      });
    } catch (err) {
      const message = errorMessage(err);
      throw new ApiError({
        status: 0,
        code: 'worker_start_failed',
        message: `Failed to start sync worker: ${message}`,
        retryable: true,
        network: true,
      });
    }
    this.worker = worker;
    const port = worker.port;
    this.port = port;
    this.helloPort = null;
    this.generation += 1;
    port.onmessage = (event: MessageEvent) => {
      this.handleMessage(port, event.data);
    };
    port.onmessageerror = () => {
      if (this.port !== port) return;
      this.handleTransportError('Sync worker port message error');
    };
    worker.onerror = (event: ErrorEvent) => {
      if (this.worker !== worker || this.port !== port) return;
      const message = event.message || 'Sync worker error';
      this.handleTransportError(message);
    };
    try {
      port.start();
    } catch {
      // onmessage registration already starts the port in some implementations.
    }
    return port;
  }

  private handleMessage(port: MessagePort, raw: unknown): void {
    if (this.port !== port) return;
    if (!raw || typeof raw !== 'object') return;
    const message = raw as WorkerToTabMessage;
    if (message.kind === 'hello') {
      this.handleHello(port, message as WorkerHelloMessage);
      return;
    }
    if (message.kind === 'status') {
      const push = message as StatusPushMessage;
      this.applyStatus(push.status);
      return;
    }
    if (message.kind === 'retired') {
      const { loggedOut } = message;
      if (this.helloPort === port || loggedOut) this.endSession(loggedOut);
      else this.joinNextWorker();
      return;
    }
    if (message.kind === 'chat-deleted') {
      const push = message as ChatDeletedPushMessage;
      if (typeof push.chatId !== 'string' || push.chatId.length === 0) return;
      for (const listener of this.chatDeletedListeners) listener(push.chatId);
      return;
    }
    if (message.kind === 'rpc-result') {
      const response = message as RpcResponse;
      const pending = this.pending.get(response.id);
      if (!pending) return;
      this.pending.delete(response.id);
      clearTimeout(pending.timer);
      if (response.ok) {
        // A successful RPC proves the bound worker responds; fresh timeout budget.
        this.timeoutReconnects = 0;
        pending.resolve(response.data);
      } else {
        pending.reject(errorFromShape(response.error));
      }
    }
  }

  private handleHello(port: MessagePort, hello: WorkerHelloMessage): void {
    if (this.port !== port) return;
    if (this.helloPort === port) return;
    this.helloPort = port;
    this.failedStarts = 0;
    const previousEpoch = this.currentEpoch;
    const epochChanged = previousEpoch !== null && previousEpoch !== hello.epoch;
    this.currentEpoch = hello.epoch;
    // A new port bind invalidates the previously cached status; the worker
    // replays its current status right after hello.
    this.currentStatus = null;
    const connection: WorkerConnection = {
      epoch: hello.epoch,
      generation: this.generation,
      epochChanged,
      reconnected: this.generation > 1,
    };
    for (const listener of this.connectionListeners) listener(connection);
    if (this.port !== port) return;
    if (this.pendingNudge) {
      this.pendingNudge = false;
      if (!this.postNudge(port)) {
        this.pendingNudge = true;
        this.handleTransportError('Sync worker port closed');
        return;
      }
    }
    if (connection.reconnected && !connection.epochChanged) {
      // Explicit same-instance reattach: ask the worker for one forced auth/resync
      // pass (a new worker epoch already refreshed during boot).
      try {
        const reconnect: ReconnectMessage = { kind: 'reconnect' };
        port.postMessage(reconnect);
      } catch {
        this.handleTransportError('Sync worker port closed');
        return;
      }
    }
    this.requestBootStatus(port, hello.epoch);
  }

  private applyStatus(status: SyncStatus): void {
    if (!status || typeof status !== 'object') return;
    if (this.sessionIsOver(status)) {
      this.endSession();
      return;
    }
    const previous = this.currentStatus;
    this.currentStatus = status;
    if (previous && sameWorkerStatus(previous, status)) return;
    for (const listener of this.statusListeners) listener(status);
  }

  /**
   * Re-request the worker boot status on every new port bind so the tab never
   * depends on a pushed status that was emitted before its port attached.
   */
  private requestBootStatus(port: MessagePort, epoch: string): void {
    void this.rpc<SyncStatus>('boot.status')
      .then((status) => {
        if (this.port !== port || this.currentEpoch !== epoch) return;
        this.applyStatus(status);
      })
      .catch(() => undefined);
  }

  private handleTransportError(message: string): void {
    if (this.explicitlyClosed) return;
    const error = new ApiError({
      status: 0,
      code: 'worker_error',
      message,
      retryable: true,
      network: true,
    });
    if (this.helloPort === null) this.failedStarts += 1;
    this.teardownPort();
    this.rejectAll(error);
    this.scheduleRehandshake();
  }

  /** Replace a worker that stopped beating; joins it instead if it still runs. */
  reattach(): void {
    if (this.port) this.handleTransportError('Sync worker stopped responding');
  }

  /** Whether a status proves that this page's session is gone (missed `retired`). */
  private sessionIsOver(status: SyncStatus): boolean {
    const signedOut = status.state === 'anonymous' || status.state === 'needs_setup';
    if (status.state !== 'authenticated' && !signedOut) return false;
    const next = signedOut ? null : (status.authStatus?.session_id ?? null);
    if (this.sessionId !== null && next !== this.sessionId) return true;
    this.sessionId = next;
    return false;
  }

  /**
   * Subscribe to the end of this page's session; called once. A hidden page
   * hears of it when it is shown, but of a log out at once.
   */
  onSessionEnded(listener: (loggedOut?: LogoutReason) => void): () => void {
    this.sessionEndedListeners.add(listener);
    return () => {
      this.sessionEndedListeners.delete(listener);
    };
  }

  /**
   * The session this page worked in is over. The page reloads instead of
   * signing in again in place, so requests stay unanswered rather than flash
   * errors.
   */
  private endSession(loggedOut?: LogoutReason): void {
    if (this.sessionEnded) return;
    this.sessionEnded = true;
    this.teardownPort();
    for (const pending of this.pending.values()) clearTimeout(pending.timer);
    this.pending.clear();
    this.dropWaiting();
    const tell = (): void => {
      for (const listener of this.sessionEndedListeners) listener(loggedOut);
    };
    if (loggedOut) tell();
    else this.whenVisible(tell);
  }

  /** This page met a worker that was already closing: ask its successor. */
  private joinNextWorker(): void {
    this.teardownPort();
    try {
      const port = this.ensureConnected();
      for (const pending of this.pending.values()) port.postMessage(pending.request);
    } catch {
      this.handleTransportError('Sync worker was replaced');
    }
  }

  /**
   * An RPC timed out (including `boot.status`): never leave the tab silently
   * attached. Reject every pending request with a surfaced timeout error, tear
   * down the port, and re-attach/recreate within a bounded budget; once exhausted surface a persistent error status.
   */
  private handleRpcTimeout(port: MessagePort | null, id: string, method: RpcMethodId): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    const error = new ApiError({
      status: 0,
      code: 'timeout',
      message: `Sync worker request "${method}" timed out`,
      retryable: true,
      network: true,
    });
    if (this.port === port) this.teardownPort();
    this.rejectAll(error);
    if (this.explicitlyClosed) return;
    this.timeoutReconnects += 1;
    if (this.timeoutReconnects <= this.maxTimeoutReconnects) {
      this.scheduleRehandshake();
    } else {
      this.surfaceWorkerUnavailable(method);
    }
  }

  private surfaceWorkerUnavailable(method: RpcMethodId): void {
    const status: SyncStatus = {
      ...BOOTING_SYNC_STATUS,
      state: 'error',
      online: false,
      updatedAt: Date.now(),
      epoch: this.currentEpoch ?? '',
      error: new ApiError({
        status: 0,
        code: 'worker_unavailable',
        message: `Sync worker is not responding (request "${method}" timed out). Retry to reconnect.`,
        retryable: true,
        network: true,
      }).toShape(),
    };
    this.applyStatus(status);
  }

  /**
   * Attach a fresh port after a worker transport error so status pushes and the
   * boot handshake resume without waiting for the next RPC. The first attempt
   * is immediate; a worker that keeps failing to start is retried 1s, 2s, 4s...
   * apart, up to 15s.
   */
  private scheduleRehandshake(): void {
    if (this.explicitlyClosed || this.reconnectScheduled) return;
    this.reconnectScheduled = true;
    const attempt = (): void => {
      this.reconnectScheduled = false;
      this.whenVisible(this.attach);
    };
    if (this.failedStarts <= 1) queueMicrotask(attempt);
    else setTimeout(attempt, Math.min(1_000 * 2 ** (this.failedStarts - 2), 15_000));
  }

  private teardownPort(): void {
    if (this.port) {
      const port = this.port;
      this.port = null;
      this.helloPort = null;
      this.currentStatus = null;
      port.onmessage = null;
      port.onmessageerror = null;
      try {
        const closeMessage: PortCloseMessage = { kind: 'port-close' };
        port.postMessage(closeMessage);
      } catch {
        // Port already closed.
      }
      try {
        port.close();
      } catch {
        // Port already closed.
      }
    }
    if (this.worker) {
      this.worker.onerror = null;
      this.worker = null;
    }
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(error);
    }
  }

  /** Send one RPC; recreates the worker after an error on the next call. */
  rpc<T = unknown>(method: RpcMethodId, params?: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let safeParams: unknown;
      try {
        safeParams = toCloneSafe(params, 'params');
      } catch (err) {
        const message = errorMessage(err);
        reject(
          new ApiError({
            status: 0,
            code: 'invalid_params',
            message: `Sync worker request "${method}" has non-serializable params: ${message}`,
            retryable: false,
            network: false,
          }),
        );
        return;
      }
      if (this.sessionEnded) return;
      if (!this.port && !pageVisible()) {
        this.whenVisible(() => {
          this.rpc<T>(method, safeParams).then(resolve, reject);
        });
        return;
      }
      let port: MessagePort;
      try {
        port = this.ensureConnected();
      } catch (err) {
        reject(err);
        return;
      }
      const id = `rpc-${++this.counter}-${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.handleRpcTimeout(this.port, id, method);
      }, LONG_METHOD_IDS.includes(method) ? LONG_REQUEST_MS : this.timeoutMs);
      const request: RpcRequest = { kind: 'rpc', id, method, params: safeParams };
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        request,
      });
      try {
        port.postMessage(request);
      } catch (err) {
        const pending = this.pending.get(id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(id);
        }
        const message = errorMessage(err);
        const errorName =
          typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
        if (errorName === 'DataCloneError') {
          // Never tear down the port for a payload the sanitizer could not convert.
          reject(
            new ApiError({
              status: 0,
              code: 'invalid_params',
              message: `Sync worker request "${method}" params could not be cloned: ${message}`,
              retryable: false,
              network: false,
            }),
          );
          return;
        }
        const failure = new ApiError({
          status: 0,
          code: 'worker_error',
          message,
          retryable: true,
          network: true,
        });
        if (this.port === port) this.handleTransportError(message);
        reject(failure);
      }
    });
  }

  private postNudge(port: MessagePort): boolean {
    try {
      const message: OutboxNudgeMessage = { kind: 'outbox-nudge' };
      port.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Wake the worker to drain newly enqueued outbox rows (best effort). When no
   * port is bound, ensure the connection or queue one pending nudge (coalesced)
   * that replays on the next port handshake instead of dropping it.
   */
  nudgeOutbox(): void {
    if (this.explicitlyClosed) return;
    let port = this.port;
    if (!port && !pageVisible()) {
      this.pendingNudge = true;
      this.whenVisible(this.attach);
      return;
    }
    if (!port) {
      try {
        port = this.ensureConnected();
      } catch {
        this.pendingNudge = true;
        return;
      }
    }
    if (this.postNudge(port)) {
      this.pendingNudge = false;
      return;
    }
    this.pendingNudge = true;
    if (this.port === port) this.handleTransportError('Sync worker port closed');
  }

  /** Subscribe to status push messages; returns an unsubscribe function. */
  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    if (this.currentStatus) listener(this.currentStatus);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /** Subscribe to worker port handshakes (attach/reconnect epoch info). */
  onConnection(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  /** Subscribe to chat-deleted broadcasts (local or server scope_removed delete). */
  onChatDeleted(listener: ChatDeletedListener): () => void {
    this.chatDeletedListeners.add(listener);
    return () => {
      this.chatDeletedListeners.delete(listener);
    };
  }

  /** Close the port and reject pending requests (used on test teardown). */
  disconnect(): void {
    this.explicitlyClosed = true;
    this.pendingNudge = false;
    this.dropWaiting();
    this.teardownPort();
    this.rejectAll(
      new ApiError({
        status: 0,
        code: 'worker_closed',
        message: 'Sync worker client disconnected',
        retryable: false,
        network: false,
      }),
    );
  }
}

let singleton: WorkerClient | null = null;

export function connectWorkerClient(options?: WorkerClientOptions): WorkerClient {
  if (!singleton) singleton = new WorkerClient(options);
  singleton.connect();
  return singleton;
}

export function getWorkerClient(): WorkerClient {
  if (!singleton) return connectWorkerClient();
  return singleton;
}

/** This page's server session, without starting a worker to find out. */
export function pageSessionId(): string | null {
  return singleton?.session ?? null;
}

export type { RpcErrorShape };
