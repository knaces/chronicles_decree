import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEchoGuard } from '../persistence';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('echo guard local/echo freshness', () => {
  it('tracks last local value with injected clock and detects echoes/stale snapshots', () => {
    const guard = createEchoGuard({ now: () => 1000 });
    expect(guard.hasLocal('c1')).toBe(false);
    expect(guard.isEcho('c1', 'hello')).toBe(false);
    expect(guard.isStale('c1', 1)).toBe(false);

    guard.setLocal('c1', 'hello');
    expect(guard.hasLocal('c1')).toBe(true);
    expect(guard.localValue('c1')).toBe('hello');
    expect(guard.isEcho('c1', 'hello')).toBe(true);
    expect(guard.isEcho('c1', 'other')).toBe(false);
    expect(guard.isStale('c1', 1000)).toBe(true);
    expect(guard.isStale('c1', 999)).toBe(true);
    expect(guard.isStale('c1', 1001)).toBe(false);

    vi.advanceTimersByTime(50);
    guard.setLocal('c1', 'newer');
    expect(guard.isEcho('c1', 'hello')).toBe(false);
    expect(guard.isEcho('c1', 'newer')).toBe(true);
  });

  it('tracks concurrent writes per key and counts tracked promises until settle', async () => {
    const guard = createEchoGuard();
    const write = deferred<void>();
    const tracked = guard.trackWrite('c1', write.promise);
    expect(guard.hasInFlight('c1')).toBe(true);
    expect(guard.writesInFlight('c1')).toBe(1);

    guard.beginWrite('c1');
    expect(guard.writesInFlight('c1')).toBe(2);
    write.resolve();
    await tracked;
    expect(guard.writesInFlight('c1')).toBe(1);
    guard.endWrite('c1');
    expect(guard.writesInFlight('c1')).toBe(0);
    expect(guard.hasInFlight('c1')).toBe(false);

    const failing = deferred<void>();
    const failed = guard.trackWrite('c2', failing.promise);
    failing.reject(new Error('write failed'));
    await expect(failed).rejects.toThrow('write failed');
    expect(guard.hasInFlight('c2')).toBe(false);
  });

  it('stores known persisted signatures and deferred-write flags per key', () => {
    const guard = createEchoGuard();
    expect(guard.hasKnownSaved('c1')).toBe(false);
    expect(guard.knownSaved('c1')).toBeUndefined();
    guard.setKnownSaved('c1', 'sig-1');
    expect(guard.hasKnownSaved('c1')).toBe(true);
    expect(guard.knownSaved('c1')).toBe('sig-1');

    expect(guard.isDeferred('c1')).toBe(false);
    guard.defer('c1');
    expect(guard.isDeferred('c1')).toBe(true);
    guard.clearDeferred('c1');
    expect(guard.isDeferred('c1')).toBe(false);
  });
});

describe('echo guard coalesced timers and reset/dispose', () => {
  it('replaces a pending timer per key and exposes scheduled keys', () => {
    const guard = createEchoGuard();
    const first = vi.fn();
    const second = vi.fn();
    const other = vi.fn();

    guard.schedule('c1', 250, first);
    guard.schedule('c1', 100, second);
    guard.schedule('c2', 250, other);
    expect(guard.scheduledKeys().sort()).toEqual(['c1', 'c2']);

    vi.advanceTimersByTime(99);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(guard.scheduledKeys()).toEqual(['c2']);
    vi.advanceTimersByTime(150);
    expect(other).toHaveBeenCalledTimes(1);
    expect(guard.scheduledKeys()).toEqual([]);
  });

  it('cancels scheduled timers, resets one key or all keys, and disposes timers', () => {
    const guard = createEchoGuard();
    const task = vi.fn();
    guard.setLocal('c1', 'v');
    guard.beginWrite('c1');
    guard.setKnownSaved('c1', 'sig');
    guard.defer('c1');
    guard.schedule('c1', 100, task);
    guard.cancelScheduled('c1');
    vi.advanceTimersByTime(200);
    expect(task).not.toHaveBeenCalled();

    guard.schedule('c1', 100, task);
    guard.reset('c1');
    vi.advanceTimersByTime(200);
    expect(task).not.toHaveBeenCalled();
    expect(guard.hasLocal('c1')).toBe(false);
    expect(guard.hasInFlight('c1')).toBe(false);
    expect(guard.hasKnownSaved('c1')).toBe(false);
    expect(guard.isDeferred('c1')).toBe(false);

    guard.schedule('c1', 100, task);
    guard.schedule('c2', 100, task);
    guard.dispose();
    expect(guard.scheduledKeys()).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(task).not.toHaveBeenCalled();

    guard.schedule('c3', 100, task);
    vi.advanceTimersByTime(200);
    expect(task).not.toHaveBeenCalled();
    guard.setLocal('c3', 'ignored');
    expect(guard.hasLocal('c3')).toBe(false);
    guard.beginWrite('c3');
    expect(guard.hasInFlight('c3')).toBe(false);
  });
});
