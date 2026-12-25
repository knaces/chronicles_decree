import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createKeyedResourceLoader, createLatestRequest, createResourceLoader } from '../resource';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('createResourceLoader', () => {
  it('is single-flight, idempotent once loaded, and force reloads', async () => {
    const first = deferred<string>();
    const read = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce('second');
    const loader = createResourceLoader<string>({ read });

    expect(loader.value.value).toBeNull();
    expect(loader.loading.value).toBe(false);
    expect(loader.loaded.value).toBe(false);
    expect(loader.error.value).toBeNull();

    const a = loader.load();
    const b = loader.load();
    expect(loader.loading.value).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);

    first.resolve('first');
    await Promise.all([a, b]);
    expect(loader.value.value).toBe('first');
    expect(loader.loaded.value).toBe(true);
    expect(loader.loading.value).toBe(false);
    expect(loader.error.value).toBeNull();

    await loader.load();
    expect(read).toHaveBeenCalledTimes(1);

    await loader.load(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(loader.value.value).toBe('second');
  });

  it('captures UiError, keeps prior value/loaded, clears error on next load, and calls callbacks', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce('kept')
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'offline', requestId: 'r1' })
      .mockResolvedValueOnce('fresh');
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const loader = createResourceLoader<string>({ read, onSuccess, onError });

    await loader.load();
    expect(onSuccess).toHaveBeenCalledWith('kept');

    await loader.load(true);
    expect(loader.value.value).toBe('kept');
    expect(loader.loaded.value).toBe(true);
    expect(loader.loading.value).toBe(false);
    expect(loader.error.value).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'offline',
      requestId: 'r1',
    });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'unavailable' }));

    const retry = loader.load(true);
    expect(loader.error.value).toBeNull();
    expect(loader.loading.value).toBe(true);
    await retry;
    expect(loader.value.value).toBe('fresh');
    expect(loader.error.value).toBeNull();
  });

  it('supplies store-owned state refs and resets/disposes cleanly', async () => {
    const value = ref<string[]>([]);
    const loaded = ref(false);
    const loading = ref(false);
    const error = ref<null | { message: string; code: string }>(null);
    const onDispose = vi.fn();
    const read = vi.fn().mockResolvedValueOnce(['a']).mockResolvedValueOnce(['b']);
    const loader = createResourceLoader<string[], string[]>({
      read,
      state: { value, loaded, loading, error },
      onDispose,
    });
    expect(loader.value).toBe(value);

    await loader.load();
    expect(value.value).toEqual(['a']);
    expect(loaded.value).toBe(true);

    loader.reset();
    expect(loaded.value).toBe(false);
    expect(error.value).toBeNull();
    expect(value.value).toEqual(['a']);
    loader.reset({ clearValue: true });
    expect(value.value).toBeNull();

    loader.dispose();
    expect(onDispose).toHaveBeenCalledTimes(1);
    await loader.load(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('invalidate ignores stale settlements and allows a fresh load', async () => {
    const stale = deferred<string>();
    const fresh = deferred<string>();
    const read = vi.fn().mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
    const loader = createResourceLoader<string>({ read });

    const first = loader.load();
    expect(loader.loading.value).toBe(true);
    loader.invalidate();
    expect(loader.loading.value).toBe(false);

    const second = loader.load();
    expect(read).toHaveBeenCalledTimes(2);
    expect(loader.loading.value).toBe(true);

    stale.resolve('old');
    await first;
    expect(loader.value.value).toBeNull();
    expect(loader.loaded.value).toBe(false);
    expect(loader.loading.value).toBe(true);

    fresh.resolve('new');
    await second;
    expect(loader.value.value).toBe('new');
    expect(loader.loaded.value).toBe(true);
    expect(loader.loading.value).toBe(false);
  });

  it('skips state and callbacks when isCurrent is false but clears loading', async () => {
    const read = deferred<string>();
    const onSuccess = vi.fn();
    const onError = vi.fn();
    let current = true;
    const loader = createResourceLoader<string>({
      read: () => read.promise,
      isCurrent: () => current,
      onSuccess,
      onError,
    });

    const target = (() => {
      current = false;
      return loader.load();
    })();
    read.resolve('late');
    await target;
    expect(loader.value.value).toBeNull();
    expect(loader.loaded.value).toBe(false);
    expect(loader.loading.value).toBe(false);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('createKeyedResourceLoader', () => {
  it('loads keys independently with per-key single-flight and ready skip', async () => {
    const a = deferred<string>();
    const b = deferred<string>();
    const read = vi.fn((key: string) => (key === 'a' ? a.promise : b.promise));
    const ready = new Set<string>();
    const started: string[] = [];
    const succeeded: Array<[string, string]> = [];
    const settled: string[] = [];
    const loader = createKeyedResourceLoader<'a' | 'b', string>({
      read,
      isReady: (key) => ready.has(key),
      onStart: (key) => started.push(key),
      onSuccess: (key, value) => {
        ready.add(key);
        succeeded.push([key, value]);
      },
      onSettled: (key) => settled.push(key),
    });

    const firstA = loader.load('a');
    const secondA = loader.ensure('a');
    expect(firstA).toBe(secondA);
    expect(read).toHaveBeenCalledTimes(1);
    expect(loader.isLoading('a')).toBe(true);
    expect(loader.isLoading('b')).toBe(false);

    a.resolve('alpha');
    await firstA;
    expect(succeeded).toEqual([['a', 'alpha']]);
    expect(settled).toEqual(['a']);
    expect(loader.isLoading('a')).toBe(false);

    await loader.ensure('a');
    expect(read).toHaveBeenCalledTimes(1);

    const pendingB = loader.load('b');
    b.resolve('beta');
    await pendingB;
    expect(succeeded).toEqual([
      ['a', 'alpha'],
      ['b', 'beta'],
    ]);
    expect(started).toEqual(['a', 'b']);
  });

  it('captures per-key errors and force reloads', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce('one')
      .mockRejectedValueOnce({ status: 500, code: 'internal', message: 'boom' })
      .mockResolvedValueOnce('two');
    const errors: Array<[string, string]> = [];
    const values: string[] = [];
    const ready = new Set<string>();
    const loader = createKeyedResourceLoader<'k', string>({
      read,
      isReady: (key) => ready.has(key),
      onSuccess: (_key, value) => {
        ready.add('k');
        values.push(value);
      },
      onError: (_key, error) => errors.push([_key, error.code]),
    });

    await loader.load('k');
    expect(values).toEqual(['one']);
    await loader.load('k', true);
    expect(errors).toEqual([['k', 'internal']]);
    await loader.load('k', true);
    expect(values).toEqual(['one', 'two']);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('invalidates one key, disposes all keys, and ignores late settlements', async () => {
    const pending = deferred<string>();
    const read = vi.fn().mockReturnValue(pending.promise);
    const success = vi.fn();
    const disposed: string[] = [];
    const loader = createKeyedResourceLoader<'a' | 'b', string>({
      read,
      onSuccess: success,
      onDispose: (key) => disposed.push(key),
    });

    const first = loader.load('a');
    loader.invalidate('a');
    expect(loader.isLoading('a')).toBe(false);
    const second = loader.load('b');
    loader.dispose();
    expect(disposed).toEqual(['a', 'b']);

    pending.resolve('late');
    await Promise.all([first, second]);
    expect(success).not.toHaveBeenCalled();
    await loader.load('a');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('invalidating an in-flight key invokes settled cleanup and does not clear a newer request', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const settled: string[] = [];
    let calls = 0;
    const loader = createKeyedResourceLoader<'k', string>({
      read: () => {
        calls++;
        return calls === 1 ? first.promise : second.promise;
      },
      onSuccess: vi.fn(),
      onSettled: (key) => settled.push(key),
    });
    const loading = () => loader.isLoading('k');

    const original = loader.load('k');
    expect(loading()).toBe(true);
    loader.invalidate('k');
    // Settled cleanup clears the loading flag for the invalidated request.
    expect(loading()).toBe(false);
    expect(settled).toEqual(['k']);

    const replacement = loader.load('k');
    expect(loading()).toBe(true);
    // Stale generation settlement must not clear the newer request's tracking
    // or double-invoke cleanup.
    first.resolve('old');
    await original;
    expect(loading()).toBe(true);
    expect(settled).toEqual(['k']);
    second.resolve('new');
    await replacement;
    expect(loading()).toBe(false);
    expect(settled).toEqual(['k', 'k']);
  });
});

describe('createLatestRequest', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('lets only the newest applicable call set state', async () => {
    const latest = createLatestRequest();
    const older = deferred<string>();
    const newer = deferred<string>();
    const seen: string[] = [];
    const first = latest.run(() => older.promise, (value) => seen.push(value));
    const second = latest.run(() => newer.promise, (value) => seen.push(value));
    older.reject(new Error('superseded'));
    await expect(first).resolves.toBeNull();
    expect(latest.loading.value).toBe(true);
    expect(latest.error.value).toBeNull();
    newer.resolve('new');
    await expect(second).resolves.toBe('new');
    expect(seen).toEqual(['new']);
    expect(latest.loading.value).toBe(false);

    await expect(
      latest.run(async () => 'elsewhere', (value) => seen.push(value), () => false),
    ).resolves.toBeNull();
    expect(seen).toEqual(['new']);
    expect(latest.loading.value).toBe(false);

    await latest.run(async () => Promise.reject(new Error('down')), () => undefined);
    expect(latest.error.value?.message).toBe('down');
    latest.reset();
    expect(latest.error.value).toBeNull();
  });
});
