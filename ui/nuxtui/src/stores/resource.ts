import { onScopeDispose, ref, shallowRef } from 'vue';
import type { Ref, ShallowRef } from 'vue';
import { firstValueFrom } from 'rxjs';
import type { Observable } from 'rxjs';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import type { UiError } from './types';

// Shared store resource loaders: single-flight, idempotent-unless-forced load
// state (value/loading/loaded/error) with generation invalidation and disposal.
// Stores keep their public state shape by supplying their own refs (or using
// the loader-owned defaults). Keyed variant serves per-scope/per-kind loaders
// over store-shaped state records. `useMirror` is the read side: the store's
// view of rows the sync worker wrote to Dexie.

export interface Mirror<T> {
  readonly value: Readonly<ShallowRef<T>>;
  /**
   * Re-read the mirror now. An RPC resolves once the worker has written its
   * rows, but the live query reports them slightly later, so loads and
   * mutations pull before they settle: `loaded` never precedes the rows and a
   * created entity can be selected at once.
   */
  pull(): Promise<void>;
}

export function useMirror<T>(
  observe: () => Observable<T>,
  initial: T,
  onError: (error: UiError) => void,
): Mirror<T> {
  const value = shallowRef(initial) as ShallowRef<T>;
  const subscription = observe().subscribe({
    next: (next) => {
      value.value = next;
    },
    error: (err: unknown) => onError(toUiError(err)),
  });
  onScopeDispose(() => subscription.unsubscribe());
  return {
    value,
    pull: async () => {
      value.value = await firstValueFrom(observe());
    },
  };
}

export interface LatestRequest {
  readonly loading: Ref<boolean>;
  readonly error: Ref<UiError | null>;
  /**
   * Run a request that supersedes the previous one. `onSuccess` and `error`
   * apply only while it is still the latest and `applies()` holds; otherwise
   * the result is null.
   */
  run<T>(
    request: () => Promise<T>,
    onSuccess: (value: T) => void,
    applies?: () => boolean,
  ): Promise<T | null>;
  /** Drop the request in flight and clear loading/error. */
  reset(): void;
}

/** Loading/error state for a request whose newest call wins. */
export function createLatestRequest(): LatestRequest {
  const loading = ref(false);
  const error = ref<UiError | null>(null);
  let seq = 0;

  return {
    loading,
    error,
    async run(request, onSuccess, applies = () => true) {
      const own = ++seq;
      loading.value = true;
      error.value = null;
      const isCurrent = (): boolean => own === seq && applies();
      const fail = (ui: UiError): void => {
        error.value = ui;
      };
      const result = await runStoreMutation(request, {
        isCurrent,
        onSuccess,
        onError: fail,
        onConflict: fail,
      });
      const value = result.ok && isCurrent() ? result.value : null;
      if (own === seq) loading.value = false;
      return value;
    },
    reset() {
      seq += 1;
      loading.value = false;
      error.value = null;
    },
  };
}

export interface ResourceStateRefs<T, V> {
  value: Ref<V>;
  loading: Ref<boolean>;
  loaded: Ref<boolean>;
  error: Ref<UiError | null>;
}

export interface ResourceLoaderOptions<T, V = T | null> {
  read: () => Promise<T>;
  /** Optional store-owned state refs; omitted refs are created by the loader. */
  state?: Partial<ResourceStateRefs<T, V>>;
  onSuccess?: (value: T) => void;
  onError?: (error: UiError) => void;
  /** Optional settlement guard; false skips value/error/callback updates. */
  isCurrent?: () => boolean;
  onDispose?: () => void;
}

export interface ResourceLoader<T, V = T | null> {
  value: Ref<V>;
  loading: Ref<boolean>;
  loaded: Ref<boolean>;
  error: Ref<UiError | null>;
  /** Load once unless `force`; concurrent callers share one in-flight request. */
  load(force?: boolean): Promise<void>;
  clearError(): void;
  /** Drop any in-flight generation and clear the loading flag (no state reset). */
  invalidate(): void;
  /** Invalidate, clear loaded/error/loading and optionally the value. */
  reset(options?: { clearValue?: boolean }): void;
  /** Invalidate and stop applying late settlements; runs `onDispose`. */
  dispose(): void;
}

/**
 * Typed single-flight loader owner. Error semantics: failures normalize to
 * UiError in `error`, keep the prior `value` and `loaded` flag, and resolve
 * `load()` (never reject); starting a load clears `error` and sets `loading`.
 */
export function createResourceLoader<T, V = T | null>(
  options: ResourceLoaderOptions<T, V>,
): ResourceLoader<T, V> {
  const value = options.state?.value ?? (ref(null) as unknown as Ref<V>);
  const loading = options.state?.loading ?? ref(false);
  const loaded = options.state?.loaded ?? ref(false);
  const error = options.state?.error ?? ref<UiError | null>(null);
  let inFlight: Promise<void> | null = null;
  let generation = 0;
  let disposed = false;

  function isCurrentGeneration(gen: number): boolean {
    return gen === generation && !disposed;
  }

  function load(force = false): Promise<void> {
    if (disposed) return Promise.resolve();
    if (!force && loaded.value) return Promise.resolve();
    if (inFlight) return inFlight;
    loading.value = true;
    error.value = null;
    const gen = ++generation;
    const request = (async () => {
      try {
        const loadedValue = await options.read();
        if (!isCurrentGeneration(gen) || (options.isCurrent && !options.isCurrent())) return;
        value.value = loadedValue as unknown as V;
        loaded.value = true;
        error.value = null;
        options.onSuccess?.(loadedValue);
      } catch (err) {
        if (!isCurrentGeneration(gen) || (options.isCurrent && !options.isCurrent())) return;
        const ui = toUiError(err);
        error.value = ui;
        options.onError?.(ui);
      } finally {
        if (isCurrentGeneration(gen)) {
          loading.value = false;
          inFlight = null;
        }
      }
    })();
    inFlight = request;
    return request;
  }

  function clearError(): void {
    error.value = null;
  }

  function invalidate(): void {
    generation++;
    inFlight = null;
    loading.value = false;
  }

  function reset(resetOptions: { clearValue?: boolean } = {}): void {
    invalidate();
    loaded.value = false;
    error.value = null;
    if (resetOptions.clearValue === true) value.value = null as unknown as V;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    generation++;
    inFlight = null;
    loading.value = false;
    options.onDispose?.();
  }

  return {
    value,
    loading,
    loaded,
    error,
    load,
    clearError,
    invalidate,
    reset,
    dispose,
  };
}

export interface KeyedResourceLoaderOptions<K, T> {
  read: (key: K) => Promise<T>;
  /** Idempotency predicate; default false (every load reads). */
  isReady?: (key: K) => boolean;
  /** Optional settlement guard per key; false skips success/error callbacks. */
  isCurrent?: (key: K) => boolean;
  /** Called synchronously when a request starts (set loading, clear error). */
  onStart?: (key: K) => void;
  /** Called when a current-generation request succeeds. */
  onSuccess?: (key: K, value: T) => void;
  /** Called when a current-generation request fails. */
  onError?: (key: K, error: UiError) => void;
  /** Called in finally for the current generation of the key (clear loading). */
  onSettled?: (key: K) => void;
  /** Called per key on dispose (after in-flight tracking is dropped). */
  onDispose?: (key: K) => void;
}

export interface KeyedResourceLoader<K, T> {
  /** Load one key once unless `force`; concurrent callers share one request. */
  load(key: K, force?: boolean): Promise<void>;
  /** Alias for non-forced load. */
  ensure(key: K): Promise<void>;
  /** Drop the key's in-flight tracking/generation; late settlement ignored. */
  invalidate(key: K): void;
  isLoading(key: K): boolean;
  dispose(): void;
}

interface KeyedEntry {
  inFlight: Promise<void> | null;
  generation: number;
}

export function createKeyedResourceLoader<K extends string, T>(
  options: KeyedResourceLoaderOptions<K, T>,
): KeyedResourceLoader<K, T> {
  const entries = new Map<K, KeyedEntry>();
  let disposed = false;

  function entryFor(key: K): KeyedEntry {
    let entry = entries.get(key);
    if (!entry) {
      entry = { inFlight: null, generation: 0 };
      entries.set(key, entry);
    }
    return entry;
  }

  function settledGeneration(entry: KeyedEntry, gen: number): boolean {
    return !disposed && entry.generation === gen;
  }

  function currentGeneration(entry: KeyedEntry, gen: number, key: K): boolean {
    return (
      settledGeneration(entry, gen) && (options.isCurrent ? options.isCurrent(key) : true)
    );
  }

  function load(key: K, force = false): Promise<void> {
    if (disposed) return Promise.resolve();
    if (!force && options.isReady?.(key) === true) return Promise.resolve();
    const entry = entryFor(key);
    if (entry.inFlight) return entry.inFlight;
    const gen = ++entry.generation;
    options.onStart?.(key);
    const request = (async () => {
      try {
        const loadedValue = await options.read(key);
        if (!currentGeneration(entry, gen, key)) return;
        options.onSuccess?.(key, loadedValue);
      } catch (err) {
        if (!currentGeneration(entry, gen, key)) return;
        const ui = toUiError(err);
        options.onError?.(key, ui);
      } finally {
        // Current-generation cleanup clears the per-key loading flag. Stale
        // generations already ran cleanup at invalidate(); never clear a newer
        // request's in-flight tracking here.
        if (settledGeneration(entry, gen)) {
          entry.inFlight = null;
          options.onSettled?.(key);
        }
      }
    })();
    entry.inFlight = request;
    return request;
  }

  function ensure(key: K): Promise<void> {
    return load(key, false);
  }

  function invalidate(key: K): void {
    const entry = entries.get(key);
    if (!entry) return;
    const wasLoading = entry.inFlight !== null;
    entry.generation++;
    entry.inFlight = null;
    // Loading/cleanup lives in the caller's onSettled callback; invoke it now
    // so an invalidated in-flight load never strands a skeleton (its stale
    // finally must not touch a newer request's in-flight state).
    if (wasLoading) options.onSettled?.(key);
  }

  function isLoading(key: K): boolean {
    const entry = entries.get(key);
    return entry !== undefined && entry.inFlight !== null;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const [key, entry] of entries) {
      entry.generation++;
      entry.inFlight = null;
      options.onDispose?.(key);
    }
    entries.clear();
  }

  return { load, ensure, invalidate, isLoading, dispose };
}
