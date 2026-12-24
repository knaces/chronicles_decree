// Compression worker protocol core (dedicated Web Worker).
//
// Messages are handled serially through one queue so init/compress never
// race session creation. The core is transport-agnostic: production binds
// it to the dedicated worker global scope, tests drive it with fake ports
// (pattern of src/sync/__tests__/worker-ports.test.ts). Error kinds are
// explicit: not_ready | not_supported | inference on results, and
// 'not_supported' | 'integrity' | load-error message on unavailable state.

import { compressText, expandNegations, tokenSimilarity } from './algorithm';
import {
  CANARY_GOLDENS,
  CANARY_MIN_SIMILARITY,
  CANARY_RATE,
  CANARY_TEXT,
  CompressionNotSupportedError,
  canonicalModel,
  canonicalQuantize,
} from './manifest';
import type {
  CompressionTierId,
  ExecutionProvider,
  ModelRequest,
  QuantizeRequest,
} from './manifest';
import { loadCompressionRuntime } from './runtime';
import type { CompressionRuntime, LoadCompressionRuntime } from './runtime';

export type CompressionPhase = 'idle' | 'loading' | 'ready' | 'unavailable';

export interface CompressionState {
  phase: CompressionPhase;
  model?: string;
  quantize?: QuantizeRequest;
  /** Forced tier knob when init carried one ('base'|'large'); absent for auto. */
  modelRequest?: ModelRequest;
  ep?: ExecutionProvider;
  error?: string;
}

export type CompressionErrorKind = 'not_ready' | 'not_supported' | 'inference';

export interface CompressionInitRequest {
  type: 'init';
  quantize?: QuantizeRequest;
  /** Forced tier ('base'|'large') bypasses the adapter probe; absent/'auto' probes. */
  model?: ModelRequest;
}

export interface CompressionCompressRequest {
  type: 'compress';
  id: string | number;
  text: string;
  rate?: number;
  quantize?: QuantizeRequest;
  force_tokens?: string[];
  drop_consecutive?: boolean;
}

export interface CompressionHealthRequest {
  type: 'health';
}

export type CompressionRequest =
  | CompressionInitRequest
  | CompressionCompressRequest
  | CompressionHealthRequest;

export type CompressionResultMessage =
  | { type: 'result'; id: string | number; ok: true; text: string; model: string; quantize: QuantizeRequest }
  | { type: 'result'; id: string | number; ok: false; kind: CompressionErrorKind; error: string };

export type CompressionPushMessage =
  | { type: 'state'; state: CompressionState }
  | { type: 'progress'; file: string; received: number; total: number }
  | CompressionResultMessage;

export interface CompressionPort {
  postMessage(message: unknown): void;
  onmessage?: ((event: { data: unknown }) => void) | null;
  start?: () => void;
}

export interface CompressionWorkerDeps {
  loadRuntime: LoadCompressionRuntime;
  canaryGoldens?: Readonly<Record<CompressionTierId, string | null>>;
  onLog?: (message: string) => void;
}

export interface CompressionWorkerCore {
  attachPort(port: CompressionPort): void;
  handleMessage(port: CompressionPort | null, data: unknown): void;
  getState(): CompressionState;
  /** Resolves when every queued message handler has settled (tests). */
  whenIdle(): Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createCompressionWorker(deps: CompressionWorkerDeps): CompressionWorkerCore {
  const log = deps.onLog ?? ((message: string) => console.warn(message));
  const canaryGoldens = deps.canaryGoldens ?? CANARY_GOLDENS;
  const ports = new Set<CompressionPort>();
  let state: CompressionState = { phase: 'idle' };
  let runtime: CompressionRuntime | null = null;
  let loadedModelRequest: ModelRequest | null = null;
  let chain: Promise<void> = Promise.resolve();

  function send(port: CompressionPort | null, message: CompressionPushMessage): void {
    if (!port) return;
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }

  function broadcast(message: CompressionPushMessage): void {
    for (const port of [...ports]) send(port, message);
  }

  function setState(next: CompressionState): void {
    state = next;
    broadcast({ type: 'state', state: { ...state } });
  }

  async function runCanary(loaded: CompressionRuntime): Promise<boolean> {
    const golden = canaryGoldens[loaded.tier.id];
    if (golden == null) {
      // Explicit skip, never a silent pass: a tier without a pinned golden.
      log(`[compression] canary skipped for tier ${loaded.tier.id}: no golden pinned`);
      return true;
    }
    try {
      const out = await compressText(CANARY_TEXT, loaded.tokenizer, loaded.scorer, {
        rate: CANARY_RATE,
      });
      const similarity = tokenSimilarity(
        loaded.tokenizer.tokenize(out),
        loaded.tokenizer.tokenize(golden),
      );
      if (similarity < CANARY_MIN_SIMILARITY) {
        log(
          `[compression] canary mismatch for tier ${loaded.tier.id}: similarity ${similarity.toFixed(3)} < ${CANARY_MIN_SIMILARITY}`,
        );
        return false;
      }
      return true;
    } catch (err) {
      log(`[compression] canary inference failed for tier ${loaded.tier.id}: ${errorMessage(err)}`);
      return false;
    }
  }

  async function runInit(
    requester: CompressionPort | null,
    quantize: QuantizeRequest,
    modelRequest: ModelRequest,
  ): Promise<void> {
    if (
      runtime &&
      state.phase === 'ready' &&
      runtime.quantize === quantize &&
      loadedModelRequest === modelRequest
    ) {
      send(requester, { type: 'state', state: { ...state } });
      return;
    }
    if (runtime) {
      try {
        runtime.dispose();
      } catch {
        // Replacing the runtime: dispose is best-effort cleanup only.
      }
      runtime = null;
      loadedModelRequest = null;
    }
    const forcedModel = modelRequest !== 'auto' ? { modelRequest } : {};
    setState({ phase: 'loading', quantize, ...forcedModel });
    try {
      const loaded = await deps.loadRuntime({
        quantize,
        model: modelRequest,
        onProgress: (progress) => broadcast({ type: 'progress', ...progress }),
      });
      if (!(await runCanary(loaded))) {
        try {
          loaded.dispose();
        } catch {
          // Session rejected by the canary; dispose is best-effort only.
        }
        setState({ phase: 'unavailable', quantize, ...forcedModel, error: 'integrity' });
        return;
      }
      runtime = loaded;
      loadedModelRequest = modelRequest;
      setState({
        phase: 'ready',
        model: loaded.model,
        quantize: loaded.quantize,
        ...forcedModel,
        ep: loaded.ep,
      });
    } catch (err) {
      runtime = null;
      loadedModelRequest = null;
      const error =
        err instanceof CompressionNotSupportedError ? 'not_supported' : errorMessage(err);
      setState({ phase: 'unavailable', quantize, ...forcedModel, error });
    }
  }

  async function runCompress(port: CompressionPort | null, msg: CompressionCompressRequest): Promise<void> {
    const id = msg.id ?? '';
    if (state.phase !== 'ready' || !runtime) {
      send(port, {
        type: 'result',
        id,
        ok: false,
        kind: 'not_ready',
        error: 'compression runtime is not ready',
      });
      return;
    }
    if (msg.quantize !== undefined && canonicalQuantize(msg.quantize) !== runtime.quantize) {
      send(port, {
        type: 'result',
        id,
        ok: false,
        kind: 'not_supported',
        error: `quantize ${canonicalQuantize(msg.quantize)} requires init with that quantize (loaded ${runtime.quantize})`,
      });
      return;
    }
    if (typeof msg.text !== 'string') {
      send(port, {
        type: 'result',
        id,
        ok: false,
        kind: 'inference',
        error: 'text is required',
      });
      return;
    }
    try {
      const text = await compressText(expandNegations(msg.text), runtime.tokenizer, runtime.scorer, {
        rate: msg.rate,
        forceTokens: msg.force_tokens,
        dropConsecutive: msg.drop_consecutive,
      });
      send(port, {
        type: 'result',
        id,
        ok: true,
        text,
        model: runtime.model,
        quantize: runtime.quantize,
      });
    } catch (err) {
      send(port, {
        type: 'result',
        id,
        ok: false,
        kind: 'inference',
        error: errorMessage(err),
      });
    }
  }

  function enqueue(task: () => Promise<void>): void {
    chain = chain.then(task, task);
  }

  function handleMessage(port: CompressionPort | null, data: unknown): void {
    if (!data || typeof data !== 'object') {
      log('[compression] ignoring malformed worker message (not an object)');
      return;
    }
    const msg = data as { type?: unknown };
    switch (msg.type) {
      case 'init': {
        const quantize = canonicalQuantize((msg as CompressionInitRequest).quantize);
        const modelRequest = canonicalModel((msg as CompressionInitRequest).model);
        enqueue(() => runInit(port, quantize, modelRequest));
        return;
      }
      case 'compress': {
        const request = msg as CompressionCompressRequest;
        enqueue(() => runCompress(port, request));
        return;
      }
      case 'health': {
        send(port, { type: 'state', state: { ...state } });
        return;
      }
      default:
        log(`[compression] ignoring unknown worker message type ${String(msg.type)}`);
    }
  }

  function attachPort(port: CompressionPort): void {
    ports.add(port);
    port.onmessage = (event) => handleMessage(port, event.data);
    try {
      port.start?.();
    } catch {
      // onmessage assignment already starts the port in some implementations.
    }
    send(port, { type: 'state', state: { ...state } });
  }

  return {
    attachPort,
    handleMessage,
    getState: () => ({ ...state }),
    whenIdle: () => chain,
  };
}

// Dedicated-worker bootstrap: inert when imported outside a worker scope
// (main thread, Node tests) so the module stays importable for the client.
const defaultCore = createCompressionWorker({ loadRuntime: loadCompressionRuntime });

interface DedicatedWorkerScopeLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

function isDedicatedWorkerScope(): boolean {
  const g = globalThis as { importScripts?: unknown; postMessage?: unknown };
  return typeof g.importScripts === 'function' && typeof g.postMessage === 'function';
}

if (isDedicatedWorkerScope()) {
  const scope = globalThis as unknown as DedicatedWorkerScopeLike;
  const adapter: CompressionPort = {
    postMessage: (message) => scope.postMessage(message),
  };
  defaultCore.attachPort(adapter);
  scope.onmessage = (event) => {
    defaultCore.handleMessage(adapter, event.data);
  };
}

export { defaultCore };
