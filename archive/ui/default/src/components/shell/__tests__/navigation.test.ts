import { describe, expect, it } from 'vitest';
import {
  NAV_ACTIONS,
  NAV_DESTINATIONS,
  PRIMARY_DESTINATIONS,
  accountDestinationTarget,
  getNavAction,
  getNavDestination,
  isDestinationActive,
  navDestinationsFor,
  newChatTarget,
  profileDestinationTarget,
  settingsDestinationTarget,
  settingsNavTabs,
  settingsOverlaySlug,
  userMenuDestinations,
  usersDestinationTarget,
} from '../navigation';

describe('navigation destination registry', () => {
  it('defines primary header destinations once in display order', () => {
    expect(PRIMARY_DESTINATIONS.map((dest) => dest.id)).toEqual([
      'chats',
      'universes',
      'characters',
      'lorebooks',
      'promptbook',
      'connections',
      'quick-replies',
      'settings',
    ]);
    expect(new Set(PRIMARY_DESTINATIONS.map((dest) => dest.label)).size).toBe(
      PRIMARY_DESTINATIONS.length,
    );
    expect(PRIMARY_DESTINATIONS.map((dest) => dest.label)).not.toContain('New chat');
    expect(PRIMARY_DESTINATIONS.every((dest) => dest.primaryNav === true)).toBe(true);
    expect(getNavDestination('settings')?.to).toEqual({ path: '/settings/defaults' });
    expect(newChatTarget()).toEqual({ path: '/', query: { new: '1' } });
    expect(getNavDestination('new-chat')?.to).toEqual({ path: '/', query: { new: '1' } });
    expect(settingsDestinationTarget()).toEqual({ path: '/settings/defaults' });
    expect(profileDestinationTarget()).toEqual({ path: '/profile' });
    expect(accountDestinationTarget()).toEqual({ path: '/account' });
    expect(usersDestinationTarget()).toEqual({ path: '/users' });
    expect(getNavDestination('connections')?.to).toEqual({ path: '/connections' });
    expect(getNavDestination('quick-replies')?.to).toEqual({ path: '/quick-replies' });
  });

  it('keeps New chat and user-menu pages in the registry with admin gating', () => {
    const ids = NAV_DESTINATIONS.map((dest) => dest.id);
    expect(ids).toEqual(
      expect.arrayContaining(['new-chat', 'profile', 'account', 'users', 'connections', 'quick-replies']),
    );
    expect(userMenuDestinations(false).map((dest) => dest.label)).toEqual(['Profile', 'Account']);
    expect(userMenuDestinations(true).map((dest) => dest.label)).toEqual([
      'Profile',
      'Account',
      'Users',
    ]);
    expect(navDestinationsFor(false).map((dest) => dest.id)).not.toContain('users');
    expect(navDestinationsFor(false).map((dest) => dest.id)).toContain('new-chat');
    expect(navDestinationsFor(true).map((dest) => dest.id)).toContain('users');
  });

  it('matches active primary destinations by route path without double-highlighting', () => {
    const active = (path: string) =>
      PRIMARY_DESTINATIONS.filter((dest) => isDestinationActive(dest, path)).map((dest) => dest.id);
    expect(active('/')).toEqual(['chats']);
    expect(active('/library/universes')).toEqual(['universes']);
    expect(active('/library/lorebook')).toEqual(['lorebooks']);
    expect(active('/connections')).toEqual(['connections']);
    expect(active('/quick-replies')).toEqual(['quick-replies']);
    expect(active('/settings/defaults')).toEqual(['settings']);
    expect(active('/settings/scroll')).toEqual(['settings']);
    expect(active('/profile')).toEqual([]);
    expect(active('/account')).toEqual([]);
    expect(active('/users')).toEqual([]);
    expect(active('/chat/c1')).toEqual([]);
  });

  it('intercepts only /settings paths for chat overlay navigation', () => {
    expect(settingsOverlaySlug('/settings/defaults')).toBe('defaults');
    expect(settingsOverlaySlug('/settings/roles')).toBe('roles');
    expect(settingsOverlaySlug('/settings')).toBe('');
    expect(settingsOverlaySlug('/settings/')).toBe('');
    expect(settingsOverlaySlug('/connections')).toBeNull();
    expect(settingsOverlaySlug('/quick-replies')).toBeNull();
    expect(settingsOverlaySlug('/profile')).toBeNull();
    expect(settingsOverlaySlug('/account')).toBeNull();
    expect(settingsOverlaySlug('/users')).toBeNull();
  });

  it('defines exactly the shell action metadata once', () => {
    expect(NAV_ACTIONS.map((action) => action.id)).toEqual(['shortcuts', 'toggle-theme', 'logout']);
    for (const action of NAV_ACTIONS) {
      expect(action.label.length).toBeGreaterThan(0);
      expect(getNavAction(action.id)?.label).toBe(action.label);
    }
  });
});

describe('settings navigation resolution', () => {
  it('hides admin tabs for non-admins and includes the audit tab for admins', () => {
    const nonAdmin = settingsNavTabs(false);
    const nonAdminSlugs = nonAdmin.map((entry) => entry.tab.slug);
    for (const slug of ['system', 'compression-server', 'companion', 'backup', 'audit']) {
      expect(nonAdminSlugs).not.toContain(slug);
    }
    for (const slug of ['profile', 'account', 'connections', 'users', 'quick-replies']) {
      expect(nonAdminSlugs).not.toContain(slug);
    }
    const admin = settingsNavTabs(true);
    const adminSlugs = admin.map((entry) => entry.tab.slug);
    expect(adminSlugs).toEqual(
      expect.arrayContaining(['system', 'compression-server', 'companion', 'backup', 'audit']),
    );
    const audit = admin.find((entry) => entry.tab.slug === 'audit');
    expect(audit?.path).toBe('/settings/audit');
    expect(audit?.spotlightLabel).toBe('Settings: Audit');
    expect(audit?.detail).toBe('Settings / Admin / Audit');
  });

  it('labels settings tabs cleanly without moved-page collisions', () => {
    const tabs = settingsNavTabs(true);
    const labels = tabs.map((entry) => entry.spotlightLabel);
    expect(new Set(labels).size).toBe(labels.length);
    const defaultsTab = tabs.find((entry) => entry.tab.slug === 'defaults');
    expect(defaultsTab?.path).toBe('/settings/defaults');
    expect(defaultsTab?.spotlightLabel).toBe('Settings: Defaults');
    expect(defaultsTab?.detail).toBe('Settings / Behavior / Defaults');
    for (const removed of ['profile', 'account', 'connections', 'users', 'quick-replies']) {
      expect(tabs.some((entry) => entry.tab.slug === removed)).toBe(false);
      expect(tabs.some((entry) => entry.tab.label === removed)).toBe(false);
    }
  });
});
