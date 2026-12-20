import {
  ApiError,
  errorFromShape,
} from './transport';
import type { RpcErrorShape } from './transport';
import type {
  RpcRequest,
  RpcResponse,
  StatusPushMessage,
  SyncStatus,
  TabToWorkerMessage,
  WorkerToTabMessage,
} from './worker-rpc';
import { toCloneSafe } from './worker-core';

// Tab-side SharedWorker connection: request/response correlation with timeout,
// status push subscription, and worker recreation on transport errors.

export function isSharedWorkerSupported(): boolean {
  return typeof SharedWorker !== 'undefined';
}

export interface WorkerClientOptions {
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type StatusListener = (status: SyncStatus) => void;

export class WorkerClient {
  private worker: SharedWorker | null = null;
  private port: MessagePort | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly statusListeners = new Set<StatusListener>();
  private counter = 0;
  private readonly timeoutMs: number;
  private currentStatus: SyncStatus | null = null;
  private reconnectScheduled = false;
  private explicitlyClosed = false;

  constructor(options: WorkerClientOptions = {}) {
    this.timeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  /** Lazily create the SharedWorker and start the port. */
  connect(): void {
    this.explicitlyClosed = false;
    this.ensureConnected();
  }

  get connected(): boolean {
    return this.port !== null;
  }

  get latestStatus(): SyncStatus | null {
    return this.currentStatus;
  }

  private ensureConnected(): MessagePort {
    if (this.port) return this.port;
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
        name: 'chronicles-sync',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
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
    port.onmessage = (event: MessageEvent) => {
      this.handleMessage(event.data);
    };
    port.onmessageerror = () => {
      this.handleTransportError('Sync worker port message error');
    };
    worker.onerror = (event: ErrorEvent) => {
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

  private handleMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const message = raw as WorkerToTabMessage;
    if (message.kind === 'status') {
      const push = message as StatusPushMessage;
      this.currentStatus = push.status;
      for (const listener of this.statusListeners) listener(push.status);
      return;
    }
    if (message.kind === 'rpc-result') {
      const response = message as RpcResponse;
      const pending = this.pending.get(response.id);
      if (!pending) return;
      this.pending.delete(response.id);
      clearTimeout(pending.timer);
      if (response.ok) {
        pending.resolve(response.data);
      } else {
        pending.reject(errorFromShape(response.error));
      }
    }
  }

  private handleTransportError(message: string): void {
    const error = new ApiError({
      status: 0,
      code: 'worker_error',
      message,
      retryable: true,
      network: true,
    });
    this.teardownPort();
    this.rejectAll(error);
    this.scheduleRehandshake();
  }

  /**
   * Attach a fresh port immediately after a worker transport error so status
   * pushes and the boot handshake resume without waiting for the next RPC.
   */
  private scheduleRehandshake(): void {
    if (this.explicitlyClosed || this.reconnectScheduled) return;
    this.reconnectScheduled = true;
    queueMicrotask(() => {
      this.reconnectScheduled = false;
      if (this.explicitlyClosed || this.port || !isSharedWorkerSupported()) return;
      try {
        this.ensureConnected();
      } catch {
        // Worker still unavailable; the next explicit RPC retries.
      }
    });
  }

  private teardownPort(): void {
    if (this.port) {
      this.port.onmessage = null;
      this.port.onmessageerror = null;
      try {
        this.port.close();
      } catch {
        // Port already closed.
      }
      this.port = null;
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
  rpc<T = unknown>(method: string, params?: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let safeParams: unknown;
      try {
        safeParams = toCloneSafe(params, 'params');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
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
        this.pending.delete(id);
        reject(
          new ApiError({
            status: 0,
            code: 'timeout',
            message: `Sync worker request "${method}" timed out`,
            retryable: true,
            network: true,
          }),
        );
      }, this.timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      const request: RpcRequest = { kind: 'rpc', id, method, params: safeParams };
      try {
        port.postMessage(request);
      } catch (err) {
        const pending = this.pending.get(id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(id);
        }
        const message = err instanceof Error ? err.message : String(err);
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
        this.handleTransportError(message);
        reject(failure);
      }
    });
  }

  /** Wake the worker to drain newly enqueued outbox rows (best effort). */
  nudgeOutbox(): void {
    if (!this.port) return;
    const message: TabToWorkerMessage = { kind: 'outbox-nudge' };
    try {
      this.port.postMessage(message);
    } catch {
      // Port died; next rpc recreates the worker.
      this.handleTransportError('Sync worker port closed');
    }
  }

  /** Subscribe to status push messages; returns an unsubscribe function. */
  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    if (this.currentStatus) listener(this.currentStatus);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /** Close the port and reject pending requests (used on test teardown). */
  disconnect(): void {
    this.explicitlyClosed = true;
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

export type { RpcErrorShape };
