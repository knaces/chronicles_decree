import { describe, expect, it, vi } from 'vitest';
import { unrefTimer } from '../timers';

describe('unrefTimer', () => {
  it('calls unref on timer-like objects', () => {
    const unref = vi.fn();
    unrefTimer({ unref });
    expect(unref).toHaveBeenCalledTimes(1);
  });

  it('ignores primitive, nullish, and non-unref timers', () => {
    expect(() => unrefTimer(42)).not.toThrow();
    expect(() => unrefTimer('timer')).not.toThrow();
    expect(() => unrefTimer(null)).not.toThrow();
    expect(() => unrefTimer(undefined)).not.toThrow();
    expect(() => unrefTimer({})).not.toThrow();
    const unref = vi.fn();
    expect(() => unrefTimer({ unref: 'not-a-function' })).not.toThrow();
    expect(unref).not.toHaveBeenCalled();
  });

  it('accepts function objects exposing unref', () => {
    const unref = vi.fn();
    const timer = Object.assign(() => undefined, { unref });
    unrefTimer(timer);
    expect(unref).toHaveBeenCalledTimes(1);
  });
});
