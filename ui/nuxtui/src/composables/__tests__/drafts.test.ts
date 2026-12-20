// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { installUnloadGuard } from '../drafts';
import { useDraftsStore } from '@/stores/drafts';

interface Value {
  name: string;
}

function value(name: string): Value {
  return { name };
}

describe('unload guard registration', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.restoreAllMocks();
  });

  it('registers one beforeunload listener and blocks only when drafts are dirty', async () => {
    const store = useDraftsStore();
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save: vi.fn(async (payload: Value, expected: number) => ({
        value: payload,
        revision: expected + 1,
      })),
    });

    const disposeA = installUnloadGuard(store);
    const disposeB = installUnloadGuard(store);
    cleanups.push(disposeA, disposeB);
    const beforeUnloadAdds = addSpy.mock.calls.filter(([type]) => type === 'beforeunload');
    expect(beforeUnloadAdds).toHaveLength(1);

    const cleanEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    store.setValue<Value>(key, value('local'));
    const dirtyEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    disposeA();
    const stillRegistered = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(stillRegistered);
    expect(stillRegistered.defaultPrevented).toBe(true);
    expect(removeSpy.mock.calls.filter(([type]) => type === 'beforeunload')).toHaveLength(0);

    disposeB();
    expect(removeSpy.mock.calls.filter(([type]) => type === 'beforeunload')).toHaveLength(1);
    const removedEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(removedEvent);
    expect(removedEvent.defaultPrevented).toBe(false);
  });
});
