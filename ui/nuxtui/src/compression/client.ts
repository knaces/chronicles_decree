// Main-thread client for the compression worker.
//
// Lazily spawns the dedicated worker via
// `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })`
// (blob/data/inlined workers stay banned). The only production spawner is
// the browser compression store (`src/stores/compression.ts`), which lazily
// inits on the first claim batch and drives lease/write through sync.

import { canonicalModel, canonicalQuantize } from './manifest';
import type { ModelRequest, QuantizeRequest } from './manifest';
import type {
  CompressionPushMessage,
  CompressionResultMessage,
  CompressionState,
} from './worker';

export type {
  CompressionErrorKind,
  CompressionPhase,
  CompressionPushMessage,
  CompressionResultMessage,
  CompressionState,
} from './worker';

export interface CompressionWorkerLike {
  postMessage(message: unknown): void;
  terminate?: () => void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror?: ((event: { message?: string }) => void) | null;
}

export type CompressionWorkerFactory = () => CompressionWorkerLike;

export class CompressionUnavailableError extends Error {
  readonly state: CompressionState;
  constructor(state: CompressionState) {
    super(state.error ?? 'compression runtime unavailable');
    this.name = 'CompressionUnavailableError';
    this.state = state;
  }
}

export class CompressionRequestError extends Error {
  readonly kind: 'not_ready' | 'not_supported' | 'inference';
  constructor(kind: CompressionRequestError['kind'], message: string) {
    super(message);
    this.name = 'CompressionRequestError';
    this.kind = kind;
  }
}

export interface CompressionCallOptions {
  rate?: number;
  force_tokens?: string[];
  drop_consecutive?: boolean;
}

export interface CompressionCallResult {
  text: string;
  model: string;
  quantize: QuantizeRequest;
}

interface PendingInit {
  resolve: (state: CompressionState) => void;
  reject: (err: Error) => void;
}

interface PendingCompress {
  resolve: (result: CompressionCallResult) => void;
  reject: (err: Error) => void;
}

function defaultWorkerFactory(): CompressionWorkerLike {
  return new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as CompressionWorkerLike;
}

export class CompressionClient {
  private worker: CompressionWorkerLike | null = null;
  private readonly createWorker: CompressionWorkerFactory;
  private state: CompressionState = { phase: 'idle' };
  private readonly listeners = new Set<(state: CompressionState) => void>();
  private readonly pendingInit = new Set<PendingInit>();
  private readonly pendingHealth = new Set<PendingInit>();
  private readonly pendingCompress = new Map<string, PendingCompress>();
  private initModel: ModelRequest | null = null;
  private nextId = 1;
  private disposed = false;

  constructor(createWorker: CompressionWorkerFactory = defaultWorkerFactory) {
    this.createWorker = createWorker;
  }

  /** Current cached state (last state push received; 'idle' before spawn). */
  getState(): CompressionState {
    return { ...this.state };
  }

  onState(listener: (state: CompressionState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Idempotent load; resolves on ready, rejects when unavailable. `model`
   * forces a tier ('base'|'large', bypassing the adapter probe); 'auto' or
   * omitted keeps the probe. Re-init with a different quantize/model reloads.
   */
  async init(quantize?: QuantizeRequest, model?: ModelRequest): Promise<CompressionState> {
    this.ensureWorker();
    const requested = canonicalQuantize(quantize);
    const requestedModel = canonicalModel(model);
    if (
      this.state.phase === 'ready' &&
      this.state.quantize === requested &&
      this.initModel === requestedModel
    ) {
      return { ...this.state };
    }
    this.initModel = requestedModel;
    let pending!: PendingInit;
    const settled = new Promise<CompressionState>((resolve, reject) => {
      pending = { resolve, reject };
      this.pendingInit.add(pending);
    });
    try {
      this.post({
        type: 'init',
        quantize: requested,
        ...(requestedModel !== 'auto' ? { model: requestedModel } : {}),
      });
    } catch (err) {
      this.pendingInit.delete(pending);
      throw err;
    }
    return settled;
  }

  /** Resolves with the next state push after the health request round-trips. */
  async health(): Promise<CompressionState> {
    this.ensureWorker();
    let pending!: PendingInit;
    const settled = new Promise<CompressionState>((resolve, reject) => {
      pending = { resolve, reject };
      this.pendingHealth.add(pending);
    });
    try {
      this.post({ type: 'health' });
    } catch (err) {
      this.pendingHealth.delete(pending);
      throw err;
    }
    return settled;
  }

  async compress(text: string, options: CompressionCallOptions = {}): Promise<CompressionCallResult> {
    this.ensureWorker();
    const id = `c${this.nextId++}`;
    const settled = new Promise<CompressionCallResult>((resolve, reject) => {
      this.pendingCompress.set(id, { resolve, reject });
    });
    try {
      this.post({
        type: 'compress',
        id,
        text,
        ...(options.rate !== undefined ? { rate: options.rate } : {}),
        ...(options.force_tokens !== undefined ? { force_tokens: options.force_tokens } : {}),
        ...(options.drop_consecutive !== undefined
          ? { drop_consecutive: options.drop_consecutive }
          : {}),
      });
    } catch (err) {
      this.pendingCompress.delete(id);
      throw err;
    }
    return settled;
  }

  dispose(): void {
    this.disposed = true;
    const err = new Error('compression client disposed');
    for (const pending of this.pendingInit) pending.reject(err);
    this.pendingInit.clear();
    for (const pending of this.pendingHealth) pending.reject(err);
    this.pendingHealth.clear();
    for (const pending of this.pendingCompress.values()) pending.reject(err);
    this.pendingCompress.clear();
    this.listeners.clear();
    try {
      this.worker?.terminate?.();
    } catch {
      // Worker already stopped; dispose stays idempotent.
    }
    this.worker = null;
    this.state = { phase: 'idle' };
  }

  private ensureWorker(): CompressionWorkerLike {
    if (this.disposed) throw new Error('compression client disposed');
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.onmessage = (event) => this.handleMessage(event.data);
    worker.onerror = (event) => {
      const err = new Error(event.message || 'compression worker error');
      this.rejectAll(err);
      this.worker = null;
      this.setState({ phase: 'unavailable', error: err.message });
    };
    this.worker = worker;
    return worker;
  }

  private post(message: unknown): void {
    const worker = this.worker;
    if (!worker) throw new Error('compression worker is unavailable');
    worker.postMessage(message);
  }

  private rejectAll(err: Error): void {
    for (const pending of this.pendingInit) pending.reject(err);
    this.pendingInit.clear();
    for (const pending of this.pendingHealth) pending.reject(err);
    this.pendingHealth.clear();
    for (const pending of this.pendingCompress.values()) pending.reject(err);
    this.pendingCompress.clear();
  }

  private setState(next: CompressionState): void {
    this.state = { ...next };
    for (const listener of [...this.listeners]) listener({ ...next });
    if (next.phase === 'ready') {
      for (const pending of this.pendingInit) pending.resolve({ ...next });
      this.pendingInit.clear();
    } else if (next.phase === 'unavailable') {
      const err = new CompressionUnavailableError(next);
      for (const pending of this.pendingInit) pending.reject(err);
      this.pendingInit.clear();
    }
    // health() resolves on the first state push of any phase.
    for (const pending of this.pendingHealth) pending.resolve({ ...next });
    this.pendingHealth.clear();
  }

  private handleMessage(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const message = data as CompressionPushMessage;
    switch (message.type) {
      case 'state':
        this.setState(message.state);
        return;
      case 'progress':
        return;
      case 'result':
        this.handleResult(message);
        return;
      default:
        return;
    }
  }

  private handleResult(message: CompressionResultMessage): void {
    const pending = this.pendingCompress.get(String(message.id));
    if (!pending) return;
    this.pendingCompress.delete(String(message.id));
    if (message.ok) {
      pending.resolve({ text: message.text, model: message.model, quantize: message.quantize });
    } else {
      pending.reject(new CompressionRequestError(message.kind, message.error));
    }
  }
}

export function createCompressionClient(): CompressionClient {
  return new CompressionClient();
}
