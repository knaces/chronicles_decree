import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { FileInfo } from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  sharedList: vi.fn(),
  sharedDownloadUrl: vi.fn(),
  sharedUpload: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      library: {
        shared: {
          list: mocks.sharedList,
          downloadUrl: mocks.sharedDownloadUrl,
          upload: mocks.sharedUpload,
        },
      },
    },
  };
});

vi.mock('../step-up', () => ({ withStepUp: (run: () => unknown) => run() }));

import { useSharedStore } from '../shared';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fileInfo(name: string, overrides: Partial<FileInfo> = {}): FileInfo {
  return { modified_at: 10, name, size: 128, ...overrides };
}

beforeEach(() => {
  setActivePinia(createPinia());
  for (const fn of Object.values(mocks)) fn.mockReset();
});

describe('shared store', () => {
  it('uploads every file, hands back those already there, and stops at any other error with the list read again', async () => {
    const conflict = Object.assign(new Error('shared file already exists'), { code: 'conflict', status: 409 });
    mocks.sharedList.mockResolvedValue([fileInfo('a.json')]);
    mocks.sharedUpload.mockImplementation(async (_scope: string, name: string) => {
      if (name === 'a.json') throw conflict;
      if (name === 'bad.json') throw Object.assign(new Error('too large'), { code: 'validation', status: 400 });
    });
    const store = useSharedStore();
    const [a, b, bad] = ['a.json', 'b.json', 'bad.json'].map((name) => new File(['x'], name)) as [File, File, File];
    const refused = await store.upload('public', [a, b]);
    expect(store.writeError).toBeNull();
    expect(refused).toEqual([a]);
    expect(store.writeError).toBeNull();
    expect(mocks.sharedUpload).toHaveBeenCalledTimes(2);

    mocks.sharedList.mockClear();
    await store.upload('public', [bad, b]);
    expect(store.writeError?.message).toBe('too large');
    expect(mocks.sharedUpload).toHaveBeenCalledTimes(3);
    expect(mocks.sharedList).toHaveBeenCalledTimes(1);
  });

  it('starts with empty per-scope state and loads each scope single-flight/independently', async () => {
    const first = deferred<FileInfo[]>();
    mocks.sharedList
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce([fileInfo('profile.json')])
      .mockResolvedValueOnce([fileInfo('public-v2.json')]);

    const store = useSharedStore();
    expect(store.files).toEqual({ public: [], profile: [] });
    expect(store.loaded).toEqual({ public: false, profile: false });
    expect(store.loading).toEqual({ public: false, profile: false });
    expect(store.errors).toEqual({ public: null, profile: null });

    const a = store.loadFiles('public');
    const b = store.loadFiles('public');
    expect(store.loading.public).toBe(true);
    expect(store.loading.profile).toBe(false);
    expect(mocks.sharedList).toHaveBeenCalledTimes(1);
    expect(mocks.sharedList).toHaveBeenCalledWith('public');

    first.resolve([fileInfo('public.json')]);
    await Promise.all([a, b]);
    expect(store.files.public).toEqual([fileInfo('public.json')]);
    expect(store.loaded.public).toBe(true);
    expect(store.loading.public).toBe(false);
    expect(store.errors.public).toBeNull();
    // Loading one scope does not touch the other scope.
    expect(store.files.profile).toEqual([]);
    expect(store.loaded.profile).toBe(false);

    // Idempotent once loaded.
    await store.loadFiles('public');
    expect(mocks.sharedList).toHaveBeenCalledTimes(1);

    await store.loadFiles('profile');
    expect(mocks.sharedList).toHaveBeenLastCalledWith('profile');
    expect(mocks.sharedList).toHaveBeenCalledTimes(2);
    expect(store.files.profile).toEqual([fileInfo('profile.json')]);
    expect(store.loaded.profile).toBe(true);

    // Forced reload replaces only that scope's list.
    await store.loadFiles('public', true);
    expect(mocks.sharedList).toHaveBeenCalledTimes(3);
    expect(store.files.public).toEqual([fileInfo('public-v2.json')]);
    expect(store.files.profile).toEqual([fileInfo('profile.json')]);
  });

  it('captures per-scope errors, keeps prior files, clears errors, and retries', async () => {
    mocks.sharedList
      .mockResolvedValueOnce([fileInfo('public.json')])
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'shared offline' })
      .mockResolvedValueOnce([fileInfo('retry.json')]);

    const store = useSharedStore();
    await store.loadFiles('public');
    await store.loadFiles('public', true);
    expect(store.errors.public).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'shared offline',
    });
    expect(store.errors.profile).toBeNull();
    expect(store.files.public).toEqual([fileInfo('public.json')]);
    expect(store.loaded.public).toBe(true);

    store.clearError('public');
    expect(store.errors.public).toBeNull();

    const retryDeferred = deferred<FileInfo[]>();
    mocks.sharedList.mockReturnValueOnce(retryDeferred.promise);
    const retry = store.loadFiles('public', true);
    expect(store.loading.public).toBe(true);
    expect(store.errors.public).toBeNull();
    retryDeferred.resolve([fileInfo('retry.json')]);
    await retry;
    expect(store.files.public).toEqual([fileInfo('retry.json')]);
    expect(store.loading.public).toBe(false);
    expect(store.errors.public).toBeNull();
  });

  it('delegates download URL construction to the facade with the scope and guards empty names', () => {
    mocks.sharedDownloadUrl.mockImplementation(
      (name: string, root: 'public' | 'profile') => `/shared-files/${name}?root=${root}`,
    );
    const store = useSharedStore();
    expect(store.downloadUrl('public', 'starter.json')).toBe(
      '/shared-files/starter.json?root=public',
    );
    expect(mocks.sharedDownloadUrl).toHaveBeenLastCalledWith('starter.json', 'public');
    expect(store.downloadUrl('profile', 'my-replies.json')).toBe(
      '/shared-files/my-replies.json?root=profile',
    );
    expect(mocks.sharedDownloadUrl).toHaveBeenLastCalledWith('my-replies.json', 'profile');
    expect(store.downloadUrl('public', '')).toBe('');
    expect(mocks.sharedDownloadUrl).toHaveBeenCalledTimes(2);
  });
});
