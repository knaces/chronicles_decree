// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouteLocationNormalized } from 'vue-router';

const mocks = vi.hoisted(() => ({
  uis: { state: null as null | { landing: string }, usable: [] as { id: string }[], load: vi.fn(async () => undefined) },
}));
vi.mock('@/stores', () => ({ useInstalledUisStore: () => mocks.uis, useSessionStore: vi.fn() }));

import { goToOwnUi, takeLandingMark } from '../landing';

const at = (query: Record<string, string>): RouteLocationNormalized =>
  ({ path: '/chat/c1', query, hash: '' }) as unknown as RouteLocationNormalized;
const replace = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(window.location, 'replace').mockImplementation(replace);
  mocks.uis.state = { landing: 'my-ui' };
  mocks.uis.usable = [{ id: 'nuxtui' }, { id: 'my-ui' }];
});

describe('going to the own interface after login', () => {
  it('takes the mark off the address and goes on once, to the same page', async () => {
    expect(takeLandingMark(at({ landing: '1', turn: '2' }))).toMatchObject({ path: '/chat/c1', query: { turn: '2' }, replace: true });
    expect(await goToOwnUi('/chat/c1?turn=2')).toBe(true);
    expect(replace).toHaveBeenCalledWith('/my-ui/chat/c1?turn=2');
    expect(await goToOwnUi('/')).toBe(false);
  });

  it('stays when opened at its own address', async () => {
    expect(takeLandingMark(at({}))).toBeNull();
    expect(await goToOwnUi('/')).toBe(false);
    expect(mocks.uis.load).not.toHaveBeenCalled();
  });

  it('forgets a mark when its own address is opened afterwards, but not on a reload', async () => {
    for (const [type, goesOn] of [['navigate', false], ['reload', true]] as const) {
      sessionStorage.setItem('chronicles-landing', '1');
      vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type }] as unknown as PerformanceEntryList);
      vi.resetModules();
      const opened = await import('../landing');
      opened.takeLandingMark(at({}));
      expect(await opened.goToOwnUi('/'), type).toBe(goesOn);
    }
  });

  it('stays when this is the one, or the other cannot work', async () => {
    mocks.uis.state = { landing: 'nuxtui' };
    takeLandingMark(at({ landing: '1' }));
    expect(await goToOwnUi('/')).toBe(false);
    mocks.uis.state = { landing: 'gone' };
    takeLandingMark(at({ landing: '1' }));
    expect(await goToOwnUi('/')).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });
});
