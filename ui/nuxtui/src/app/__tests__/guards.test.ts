import { describe, expect, it } from 'vitest';
import {
  CONNECTIONS_TABS,
  DEFAULT_CONNECTIONS_TAB,
  DEFAULT_LIBRARY_KIND,
  DEFAULT_SETTINGS_TAB,
  LIBRARY_KINDS,
  SERVER_TABS,
  SETTINGS_TABS,
  normalizeConnectionsTab,
  normalizeLibraryKind,
  normalizeServerTab,
  normalizeSettingsTab,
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
  stepUpRequired: false,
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

  it('leaves the setup for the login once an account exists', () => {
    const setup = { path: '/setup', fullPath: '/setup', meta: { public: true, authMode: 'setup' } };
    expect(resolveAuthRedirect(setup, { ...READY, state: 'anonymous' })).toBe('/login');
    expect(resolveAuthRedirect(setup, { ...READY, state: 'needs_setup', needsSetup: true })).toBeNull();
    expect(resolveAuthRedirect(setup, AUTHED)).toBe('/');
  });

  it('routes to setup when the server needs first-account setup', () => {
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, state: 'needs_setup' })).toBe('/setup');
    expect(resolveAuthRedirect(PRIVATE_ROUTE, { ...READY, needsSetup: true })).toBe('/setup');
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
      resolveAuthRedirect(
        { path: '/setup', fullPath: '/setup', meta: { public: true } },
        { ...READY, state: 'needs_setup' },
      ),
    ).toBeNull();
  });

  it('bounces authenticated users away from public routes and allows private ones', () => {
    expect(resolveAuthRedirect(PUBLIC_ROUTE, AUTHED)).toBe('/');
    expect(
      resolveAuthRedirect({ path: '/setup', fullPath: '/setup', meta: { public: true } }, AUTHED),
    ).toBe('/');
    expect(
      resolveAuthRedirect(
        { path: '/invite/tok', fullPath: '/invite/tok', meta: { public: true } },
        AUTHED,
      ),
    ).toBe('/');
    expect(resolveAuthRedirect(PRIVATE_ROUTE, AUTHED)).toBeNull();
  });

  it('allows the step-up screen only while step-up is required', () => {
    const stepUpRoute: GuardRouteLike = {
      path: '/step-up',
      fullPath: '/step-up',
      meta: { layout: 'minimal', public: true, authMode: 'step_up' },
    };
    const stepUpState: GuardSessionState = { ...READY, stepUpRequired: true, state: 'step_up' };
    expect(resolveAuthRedirect(stepUpRoute, stepUpState)).toBeNull();
    expect(resolveAuthRedirect(stepUpRoute, READY)).toBe('/login');
  });

  it('redirects drifted sessions to step-up with the attempted route', () => {
    const stepUpState: GuardSessionState = { ...READY, stepUpRequired: true, state: 'step_up' };
    expect(resolveAuthRedirect(PRIVATE_ROUTE, stepUpState)).toEqual({
      path: '/step-up',
      query: { redirect: '/chat/c1?turn=2' },
    });
    expect(resolveAuthRedirect({ path: '/', fullPath: '/', meta: {} }, stepUpState)).toBe(
      '/step-up',
    );
    // Auth screens are never worth returning to after stepping up.
    expect(resolveAuthRedirect(PUBLIC_ROUTE, stepUpState)).toBe('/step-up');
  });

  it('sends an authenticated user from a login screen to its safe redirect target', () => {
    const to = { path: '/login', meta: { public: true }, query: { redirect: '/chat/c1' } };
    expect(resolveAuthRedirect(to, AUTHED)).toBe('/chat/c1');
    expect(resolveAuthRedirect({ ...to, query: { redirect: '//evil.example' } }, AUTHED)).toBe('/');
    expect(resolveAuthRedirect({ ...to, query: {} }, AUTHED)).toBe('/');
  });

  it('routes an authenticated user off the step-up screen to the safe redirect or chats root', () => {
    const stepUpRoute: GuardRouteLike = {
      path: '/step-up',
      fullPath: '/step-up?redirect=/chat/c1',
      meta: { layout: 'minimal', public: true, authMode: 'step_up' },
      query: { redirect: '/chat/c1' },
    };
    expect(resolveAuthRedirect(stepUpRoute, AUTHED)).toBe('/chat/c1');
    expect(resolveAuthRedirect({ ...stepUpRoute, fullPath: '/step-up', query: {} }, AUTHED)).toBe(
      '/',
    );
    expect(
      resolveAuthRedirect({ ...stepUpRoute, query: { redirect: '/step-up' } }, AUTHED),
    ).toBe('/');
  });

  it('keeps setup routing ahead of login redirects when no step-up is required', () => {
    expect(
      resolveAuthRedirect(PRIVATE_ROUTE, {
        ...READY,
        needsSetup: true,
        state: 'needs_setup',
      }),
    ).toBe('/setup');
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
  it('accepts the frozen IA library kinds and falls back otherwise', () => {
    expect(LIBRARY_KINDS).toEqual([
      'universes',
      'characters',
      'lorebooks',
      'promptbook',
      'quick-replies',
    ]);
    expect(DEFAULT_LIBRARY_KIND).toBe('universes');
    expect(normalizeLibraryKind('universes')).toBe('universes');
    expect(normalizeLibraryKind('lorebooks')).toBe('lorebooks');
    expect(normalizeLibraryKind('promptbook')).toBe('promptbook');
    expect(normalizeLibraryKind('quick-replies')).toBe('quick-replies');
    expect(normalizeLibraryKind(['characters', 'lorebooks'])).toBe('characters');
    expect(normalizeLibraryKind('lorebook')).toBeNull();
    expect(normalizeLibraryKind('bogus')).toBeNull();
    expect(normalizeLibraryKind(undefined)).toBeNull();
    expect(normalizeLibraryKind(42)).toBeNull();
  });
});

describe('connections and settings tabs', () => {
  it('accepts declared connection tabs', () => {
    expect(CONNECTIONS_TABS).toEqual(['connections', 'defaults', 'global-queue', 'images']);
    expect(DEFAULT_CONNECTIONS_TAB).toBe('connections');
    expect(normalizeConnectionsTab('global-queue')).toBe('global-queue');
    expect(normalizeConnectionsTab(['images'])).toBe('images');
    expect(normalizeConnectionsTab('bogus')).toBeNull();
    expect(normalizeConnectionsTab(undefined)).toBeNull();
  });

  it('accepts declared settings and server tabs', () => {
    expect(SETTINGS_TABS).toEqual([
      'new-chats',
      'prompts',
      'scroll',
      'compression',
      'regex',
      'shared',
      'appearance',
      'account',
      'debug',
      'about',
    ]);
    expect(DEFAULT_SETTINGS_TAB).toBe('new-chats');
    expect(normalizeSettingsTab('appearance')).toBe('appearance');
    expect(normalizeSettingsTab('regex')).toBe('regex');
    expect(normalizeSettingsTab('admin')).toBeNull();
    expect(normalizeSettingsTab('bogus')).toBeNull();
    expect(normalizeSettingsTab(undefined)).toBeNull();
    for (const tab of SERVER_TABS) expect(normalizeServerTab(tab)).toBe(tab);
    expect(normalizeServerTab(['users'])).toBe('users');
    expect(normalizeServerTab('scroll')).toBeNull();
    expect(normalizeServerTab(undefined)).toBeNull();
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
