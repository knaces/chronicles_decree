// Disposal guard for component async handlers and component-owned timers.
// One owner for the chat/turn components: tracks whether the owning component
// or effect scope is still alive, clears and drops tracked timers on dispose,
// and gives post-await continuations one bail-out check before mutating local
// state, focusing, or scheduling feedback.
//
// API:
// - `disposed`: true once the owning scope/component disposed (unmounted).
// - `ifAlive(fn)`: run `fn` only while alive; returns false when skipped.
// - `setTimeout(key, handler, ms)`: tracked timeout keyed per guard instance;
//   replaces a same-key timer; never schedules after dispose.
// - `clearTimeout(key)` / `clearTimers()`: cancel tracked timers now; dispose
//   also clears every tracked timer, so late callbacks never run or leak.
import { getCurrentScope, onScopeDispose } from 'vue';
import { unrefTimer } from '@/shared/timers';

export type DisposedTimerKey = string | symbol;

export interface DisposedGuard {
  readonly disposed: boolean;
  ifAlive(fn: () => void): boolean;
  setTimeout(key: DisposedTimerKey, handler: () => void, ms: number): void;
  clearTimeout(key: DisposedTimerKey): void;
  clearTimers(): void;
}

export function useDisposed(): DisposedGuard {
  let disposed = false;
  const timers = new Map<DisposedTimerKey, ReturnType<typeof setTimeout>>();

  function clearTimer(key: DisposedTimerKey): void {
    const handle = timers.get(key);
    if (handle === undefined) return;
    clearTimeout(handle);
    timers.delete(key);
  }

  function clearTimers(): void {
    for (const handle of timers.values()) clearTimeout(handle);
    timers.clear();
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      clearTimers();
    });
  }

  return {
    get disposed(): boolean {
      return disposed;
    },
    ifAlive(fn: () => void): boolean {
      if (disposed) return false;
      fn();
      return true;
    },
    setTimeout(key: DisposedTimerKey, handler: () => void, ms: number): void {
      if (disposed) return;
      clearTimer(key);
      const handle = setTimeout(() => {
        timers.delete(key);
        if (!disposed) handler();
      }, ms);
      unrefTimer(handle);
      timers.set(key, handle);
    },
    clearTimeout: clearTimer,
    clearTimers,
  };
}
