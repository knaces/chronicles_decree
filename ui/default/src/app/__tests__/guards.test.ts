import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIBRARY_KIND,
  LIBRARY_KINDS,
  normalizeLibraryKind,
  resolveAdminRedirect,
  resolveAuthRedirect,
  routeLayout,
  safeRedirectTarget,
} from '../guards';
import type { GuardRouteLike, GuardSessionState } from '../guards';

const READY: GuardSessionState = {
  initialized: true,
  supported: true,
  authenticated: false,
  needsSetup: false,
  state: 'anonymous',
};

const AUTHED: GuardSessionState = { ...READY, authenticated: true, state: 'authenticated' };

const PRIVATE_ROUTE: GuardRouteLike = {
  path: '/chat/c1',
  fullPath: '/chat/c1?turn=2',
  meta: { layout: 'shell' },
};

const PUBLIC_ROUTE: GuardRouteLike = {
  path: '/login',
  fullPath: '/login',
  meta: { layout: 'minimal', public: true, authMode: 'login' },
};

describe('resolveAuthRedirect', () => {
  it('stands down while not supported / not initialized / booting / error', () => {
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, supported: false })).toBeNull();
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, initialized: false })).toBeNull();
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, state: 'booting' })).toBeNull();
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, state: 'error' })).toBeNull();
  });

  it('redirects anonymous private routes to login with the redirect target', () => {
    expect(resolveAuthRedirect(PRIVATE_ROUTE, READY)).toEqual({
      path: '/login',
      query: { redirect: '/chat/c1?turn=2' },
    });
    expect(resolveAuthRedirect({ path: '/', fullPath: '/', meta: {} }, READY)).toBe('/login');
    expect(
      resolveAuthRedirect({ path: '/', fullPath: '/?new=1', meta: {} }, READY),
    ).toEqual({ path: '/login', query: { redirect: '/?new=1' } });
  });

  it('routes to setup when the server needs first-account setup', () => {
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, state: 'needs_setup' })).toBe('/setup');
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, needsSetup: true })).toBe('/setup');
    // Single and multi both boot through the setup screen while setup is allowed.
    expect(
      resolveAuthRedirect(PRIVATE_ROUTE, {
        ...READY,
        state: 'needs_setup',
        needsSetup: true,
      }),
    ).toBe('/setup');
  });

  it('auto-entered single-mode sessions proceed like any authenticated session', () => {
    expect(resolveAuthRedirect(PRIVATE_ROUTE, AUTHED)).toBeNull();
    expect(resolveAuthRedirect(PUBLIC_ROUTE, AUTHED)).toBe('/');
  });

  it('allows public routes when anonymous', () => {
    expect(resolveAuthRedirect(PUBLIC_ROUTE, READY)).toBeNull();
    expect(
      resolveAuthRedirect({ path: '/setup', fullPath: '/setup', meta: { public: true } }, { ...READY, state: 'needs_setup' }),
    ).toBeNull();
  });

  it('bounces authenticated users away from public routes and allows private ones', () => {
    expect(resolveAuthRedirect(PUBLIC_ROUTE, AUTHED)).toBe('/');
    expect(
      resolveAuthRedirect({ path: '/setup', fullPath: '/setup', meta: { public: true } }, AUTHED),
    ).toBe('/');
    expect(
      resolveAuthRedirect({ path: '/invite/tok', fullPath: '/invite/tok', meta: { public: true } }, AUTHED),
    ).toBe('/');
    expect(resolveAuthRedirect(PRIVATE_ROUTE, AUTHED)).toBeNull();
  });
});

const ADMIN_ROUTE: GuardRouteLike = {
  path: '/users',
  fullPath: '/users',
  meta: { layout: 'shell', adminOnly: true },
};

describe('resolveAdminRedirect', () => {
  it('redirects authenticated non-admins away from admin-only routes', () => {
    expect(resolveAdminRedirect(ADMIN_ROUTE, true, false)).toBe('/');
    expect(resolveAdminRedirect(ADMIN_ROUTE, true, true)).toBeNull();
  });

  it('ignores non-admin routes and unauthenticated requests (auth guard owns login)', () => {
    expect(resolveAdminRedirect(PRIVATE_ROUTE, true, false)).toBeNull();
    expect(resolveAdminRedirect(ADMIN_ROUTE, false, false)).toBeNull();
    expect(resolveAdminRedirect(ADMIN_ROUTE, false, true)).toBeNull();
  });
});

describe('safeRedirectTarget', () => {
  it('accepts same-origin app paths and rejects open redirects', () => {
    expect(safeRedirectTarget('/chat/c1?turn=2')).toBe('/chat/c1?turn=2');
    expect(safeRedirectTarget(['/library/universes'])).toBe('/library/universes');
    expect(safeRedirectTarget(undefined)).toBe('/');
    expect(safeRedirectTarget('')).toBe('/');
    expect(safeRedirectTarget('https://example.com')).toBe('/');
    expect(safeRedirectTarget('//example.com/x')).toBe('/');
    expect(safeRedirectTarget('/\\example.com')).toBe('/');
  });
});

describe('library kinds', () => {
  it('accepts the four library kinds and falls back otherwise', () => {
    expect(LIBRARY_KINDS).toEqual(['universes', 'characters', 'lorebook', 'promptbook']);
    expect(DEFAULT_LIBRARY_KIND).toBe('universes');
    expect(normalizeLibraryKind('universes')).toBe('universes');
    expect(normalizeLibraryKind('promptbook')).toBe('promptbook');
    expect(normalizeLibraryKind(['characters', 'lorebook'])).toBe('characters');
    expect(normalizeLibraryKind('bogus')).toBeNull();
    expect(normalizeLibraryKind(undefined)).toBeNull();
    expect(normalizeLibraryKind(42)).toBeNull();
  });
});

describe('routeLayout', () => {
  it('selects shell for authenticated shell routes and minimal otherwise', () => {
    expect(routeLayout({ layout: 'shell' }, true)).toBe('shell');
    expect(routeLayout({}, true)).toBe('shell');
    expect(routeLayout({ layout: 'minimal' }, true)).toBe('minimal');
    expect(routeLayout({ layout: 'shell' }, false)).toBe('minimal');
    expect(routeLayout(undefined, false)).toBe('minimal');
  });
});
