import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { useDisposed } from '../use-disposed';

afterEach(() => {
  vi.useRealTimers();
});

describe('useDisposed', () => {
  it('clears and drops tracked timers on dispose and ignores post-dispose scheduling', () => {
    vi.useFakeTimers();
    const scope = effectScope();
    const guard = scope.run(() => useDisposed())!;
    const fired = vi.fn();
    expect(guard.disposed).toBe(false);
    expect(guard.ifAlive(() => undefined)).toBe(true);

    guard.setTimeout('a', fired, 100);
    expect(vi.getTimerCount()).toBe(1);
    // Same-key scheduling replaces the prior timer.
    guard.setTimeout('a', fired, 200);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(150);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(fired).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    const late = vi.fn();
    guard.setTimeout('b', late, 100);
    scope.stop();
    expect(guard.disposed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(late).not.toHaveBeenCalled();

    const skipped = vi.fn();
    expect(guard.ifAlive(skipped)).toBe(false);
    expect(skipped).not.toHaveBeenCalled();
    guard.setTimeout('c', skipped, 0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a timer by key and lets a fired timer leave no entry', () => {
    vi.useFakeTimers();
    const scope = effectScope();
    const guard = scope.run(() => useDisposed())!;
    const cancelled = vi.fn();
    guard.setTimeout('x', cancelled, 50);
    guard.clearTimeout('x');
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60);
    expect(cancelled).not.toHaveBeenCalled();
    guard.clearTimeout('missing');

    const fired = vi.fn();
    guard.setTimeout('y', fired, 50);
    vi.advanceTimersByTime(50);
    expect(fired).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    const first = vi.fn();
    const second = vi.fn();
    guard.setTimeout('z', first, 100);
    guard.setTimeout('w', second, 100);
    guard.clearTimers();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(200);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    scope.stop();
  });
});
