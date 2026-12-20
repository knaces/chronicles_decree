// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const requestLeave = vi.fn();
  return {
    session: {
      initialized: true,
      supported: true,
      authenticated: true,
      needsSetup: false,
      stepUpRequired: false,
      state: 'authenticated',
      isAdmin: true,
      bootstrap: vi.fn(async () => null),
    },
    drafts: {
      hasDirty: false,
      requestLeave,
    },
    requestLeave,
  };
});

vi.mock('@/stores', () => ({
  useSessionStore: () => mocks.session,
  useDraftsStore: () => mocks.drafts,
}));

vi.mock('@/views/LibraryView.vue', () => ({
  default: { name: 'LibraryStub', template: '<div data-stub="library" />' },
}));
vi.mock('@/views/AuthView.vue', () => ({
  default: { name: 'AuthStub', template: '<div data-stub="auth" />' },
}));

import { router } from '../router';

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
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe('router draft leave guard', () => {
  beforeEach(async () => {
    mocks.requestLeave.mockReset();
    mocks.requestLeave.mockResolvedValue(true);
    mocks.drafts.hasDirty = false;
    Object.assign(mocks.session, {
      initialized: true,
      supported: true,
      authenticated: true,
      needsSetup: false,
      stepUpRequired: false,
      state: 'authenticated',
      isAdmin: true,
    });
    await router.replace('/library/universes');
    await router.isReady();
  });

  it('does not consult the guard when clean', async () => {
    mocks.drafts.hasDirty = false;
    await router.push('/library/characters');
    expect(mocks.requestLeave).not.toHaveBeenCalled();
    expect(router.currentRoute.value.path).toBe('/library/characters');
  });

  it('awaits the guard before a path change away from dirty drafts and honors Stay/Save', async () => {
    mocks.drafts.hasDirty = true;
    const stayGate = deferred<boolean>();
    mocks.requestLeave.mockReturnValueOnce(stayGate.promise);

    const aborted = router.push('/library/characters');
    await flushMicrotasks();
    expect(mocks.requestLeave).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe('/library/universes');

    stayGate.resolve(false);
    await aborted;
    expect(router.currentRoute.value.path).toBe('/library/universes');

    const saveGate = deferred<boolean>();
    mocks.requestLeave.mockReturnValueOnce(saveGate.promise);
    const allowed = router.push('/library/characters');
    await flushMicrotasks();
    expect(mocks.requestLeave).toHaveBeenCalledTimes(2);
    expect(router.currentRoute.value.path).toBe('/library/universes');

    saveGate.resolve(true);
    await allowed;
    expect(router.currentRoute.value.path).toBe('/library/characters');
  });

  it('does not prompt on query-only changes', async () => {
    mocks.drafts.hasDirty = true;
    await router.push({ path: '/library/universes', query: { q: 'x' } });
    expect(mocks.requestLeave).not.toHaveBeenCalled();
    expect(router.currentRoute.value.fullPath).toBe('/library/universes?q=x');
  });

  it('keeps auth redirects unblocked when no drafts are dirty and consults the guard when leaving dirty drafts', async () => {
    mocks.drafts.hasDirty = false;
    Object.assign(mocks.session, {
      state: 'anonymous',
      authenticated: false,
      isAdmin: false,
    });
    await router.push('/library/characters');
    expect(mocks.requestLeave).not.toHaveBeenCalled();
    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.redirect).toBe('/library/characters');

    // Return to the dirty library route, then expire the session with dirty drafts.
    Object.assign(mocks.session, {
      state: 'authenticated',
      authenticated: true,
      isAdmin: true,
    });
    await router.replace('/library/universes');
    mocks.drafts.hasDirty = true;
    mocks.requestLeave.mockClear();
    mocks.requestLeave.mockResolvedValue(true);
    Object.assign(mocks.session, {
      state: 'anonymous',
      authenticated: false,
      isAdmin: false,
    });
    await router.push('/library/characters');
    await flushMicrotasks();
    expect(mocks.requestLeave).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe('/login');
  });
});
