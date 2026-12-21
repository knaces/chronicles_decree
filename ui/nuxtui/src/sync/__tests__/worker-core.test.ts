import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CloneUnsafeError,
  createRetryableBoot,
  shouldReconcileChatOnJob,
  toCloneSafe,
  uiStateFrameSeq,
} from '../worker-core';

function deepReactive<T>(value: T): T {
  if (Array.isArray(value)) {
    return new Proxy(value, {
      get(target, prop, receiver) {
        const current: unknown = Reflect.get(target, prop, receiver);
        return current !== null && typeof current === 'object' ? deepReactive(current) : current;
      },
    }) as unknown as T;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return new Proxy(value as Record<string, unknown>, {
      get(target, prop, receiver) {
        const current: unknown = Reflect.get(target, prop, receiver);
        return current !== null && typeof current === 'object' ? deepReactive(current) : current;
      },
    }) as unknown as T;
  }
  return value;
}

describe('createRetryableBoot', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears the latch on a hard timeout so a never-settling run can be retried', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let calls = 0;
    let releaseSecond!: (ok: boolean) => void;
    const onTimeout = vi.fn(async () => {
      await Promise.resolve();
    });
    const boot = createRetryableBoot(
      async () => {
        calls++;
        if (calls === 1) return new Promise<boolean>(() => undefined);
        return new Promise<boolean>((resolve) => {
          releaseSecond = resolve;
        });
      },
      { timeoutMs: 1_000, onTimeout },
    );

    const first = boot.ensure();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toBe(false);
    expect(onTimeout).toHaveBeenCalledTimes(1);

    // The latch is clear: the next caller starts a fresh run and concurrent
    // callers share it instead of observing the timed-out promise.
    const second = boot.ensure();
    const duplicate = boot.ensure();
    expect(calls).toBe(2);
    expect(second).toBe(duplicate);
    releaseSecond(true);
    await expect(second).resolves.toBe(true);
  });

  it('latches successful runs and resets after false results or errors', async () => {
    let calls = 0;
    let succeeds = false;
    const boot = createRetryableBoot(async () => {
      calls++;
      return succeeds;
    });

    await boot.ensure();
    expect(calls).toBe(1);
    // Failed run did not latch: next caller retries.
    succeeds = true;
    await boot.ensure();
    expect(calls).toBe(2);
    // Successful run latches: further callers reuse the promise.
    await boot.ensure();
    expect(calls).toBe(2);

    boot.reset();
    await boot.ensure();
    expect(calls).toBe(3);
  });

  it('dedupes concurrent callers and resets when the run throws', async () => {
    let calls = 0;
    let fail = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const boot = createRetryableBoot(async () => {
      calls++;
      await gate;
      if (fail) throw new Error('network down');
      return true;
    });

    const first = boot.ensure();
    const second = boot.ensure();
    release();
    await expect(first).rejects.toThrow('network down');
    await expect(second).rejects.toThrow('network down');
    expect(calls).toBe(1);

    fail = false;
    await boot.ensure();
    expect(calls).toBe(2);
  });
});

describe('shouldReconcileChatOnJob', () => {
  it('triggers for regenerate/party jobs and not ordinary sends/images', () => {
    expect(shouldReconcileChatOnJob({ kind: 'regenerate' })).toBe(true);
    expect(shouldReconcileChatOnJob({ kind: 'party' })).toBe(true);
    expect(shouldReconcileChatOnJob({ operation: 'regenerate' })).toBe(true);
    expect(shouldReconcileChatOnJob({ operation: 'party' })).toBe(true);
    expect(shouldReconcileChatOnJob({ actionType: 'regenerate' })).toBe(true);
    expect(shouldReconcileChatOnJob({ actionType: 'party' })).toBe(true);
    expect(shouldReconcileChatOnJob({ kind: 'reply', operation: 'send' })).toBe(false);
    expect(shouldReconcileChatOnJob({ kind: 'image' })).toBe(false);
  });
});

describe('toCloneSafe', () => {
  it('unwraps nested reactive proxies into plain structured-clone-safe data', () => {
    const when = new Date('2026-01-02T03:04:05.000Z');
    const source = deepReactive({
      name: 'Realm',
      tags: ['a', { label: 'b' }],
      nested: { sheet: { description: 'x' }, list: [1, { deep: true }] },
      nullable: null,
      missing: undefined as string | undefined,
      createdAt: when,
    });
    expect(() => structuredClone(source)).toThrow();

    const safe = toCloneSafe(source, 'params') as Record<string, unknown>;
    expect(() => structuredClone(safe)).not.toThrow();
    expect(safe).toEqual({
      name: 'Realm',
      tags: ['a', { label: 'b' }],
      nested: { sheet: { description: 'x' }, list: [1, { deep: true }] },
      nullable: null,
      missing: undefined,
      createdAt: when,
    });
    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype);
    const tags = safe.tags as unknown[];
    expect(Object.getPrototypeOf(tags)).toBe(Array.prototype);
    const nested = safe.nested as { sheet: Record<string, unknown> };
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(nested.sheet)).toBe(Object.prototype);
    expect('missing' in safe).toBe(true);
    expect(safe.missing).toBeUndefined();
    expect(safe.createdAt).toBeInstanceOf(Date);
    expect((safe.createdAt as Date).getTime()).toBe(when.getTime());
    expect(safe.createdAt).not.toBe(when);
    expect(structuredClone(safe)).toEqual(safe);
  });

  it('preserves ArrayBuffer, typed-array views and Blob leaves', () => {
    const buffer = new ArrayBuffer(4);
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const blob = new Blob(['hi']);
    const safe = toCloneSafe({ data: buffer, bytes, blob }, 'params') as {
      data: ArrayBuffer;
      bytes: Uint8Array;
      blob: Blob;
    };
    expect(safe.data).toBeInstanceOf(ArrayBuffer);
    expect(safe.data.byteLength).toBe(4);
    expect(safe.bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(safe.bytes)).toEqual([1, 2, 3, 4]);
    expect(safe.blob).toBeInstanceOf(Blob);
    expect(() => structuredClone(safe)).not.toThrow();
  });

  it('rejects functions, symbols, resource objects and cycles with path-qualified errors', () => {
    expect(() => toCloneSafe({ body: { onClick: () => undefined } }, 'params')).toThrow(
      CloneUnsafeError,
    );
    expect(() => toCloneSafe({ body: { onClick: () => undefined } }, 'params')).toThrow(
      /params\.body\.onClick/,
    );
    expect(() => toCloneSafe({ tag: Symbol('x') }, 'params')).toThrow(/symbols/);
    expect(() => toCloneSafe({ map: new Map([['a', 1]]) }, 'params')).toThrow(/Map/);
    const cyclic: Record<string, unknown> = { name: 'loop' };
    cyclic.self = cyclic;
    expect(() => toCloneSafe(cyclic, 'params')).toThrow(/circular/);
  });
});

describe('uiStateFrameSeq', () => {
  it('reads numeric frame ids and JSON payload seq values, ignoring invalid ones', () => {
    expect(uiStateFrameSeq({ id: '12', data: 'not-json' })).toBe(12);
    expect(uiStateFrameSeq({ data: JSON.stringify({ seq: 9 }) })).toBe(9);
    expect(uiStateFrameSeq({ id: '0', data: '{}' })).toBeNull();
    expect(uiStateFrameSeq({ id: 'bad', data: '{}' })).toBeNull();
    expect(uiStateFrameSeq({ data: 'not-json' })).toBeNull();
  });
});

