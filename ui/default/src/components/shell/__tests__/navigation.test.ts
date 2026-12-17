import { describe, expect, it } from 'vitest';
import {
  NAV_ACTIONS,
  PRIMARY_DESTINATIONS,
  accountDestinationTarget,
  getNavAction,
  getPrimaryDestination,
  isPrimaryDestinationActive,
  settingsDestinationTarget,
  settingsNavTabs,
} from '../navigation';

describe('primary navigation registry', () => {
  it('defines every primary destination once in display order', () => {
    expect(PRIMARY_DESTINATIONS.map((dest) => dest.id)).toEqual([
      'new-chat',
      'chats',
      'universes',
      'characters',
      'lorebooks',
      'promptbook',
      'quick-replies',
      'settings',
    ]);
    expect(new Set(PRIMARY_DESTINATIONS.map((dest) => dest.label)).size).toBe(
      PRIMARY_DESTINATIONS.length,
    );
    expect(getPrimaryDestination('settings')?.to).toEqual({ path: '/settings/profile' });
    expect(getPrimaryDestination('new-chat')?.to).toEqual({ path: '/', query: { new: '1' } });
    expect(settingsDestinationTarget()).toEqual({ path: '/settings/profile' });
    expect(accountDestinationTarget()).toEqual({ path: '/settings/account' });
  });

  it('matches active destinations by route path without double-highlighting', () => {
    const active = (path: string) =>
      PRIMARY_DESTINATIONS.filter((dest) => isPrimaryDestinationActive(dest, path)).map(
        (dest) => dest.id,
      );
    expect(active('/')).toEqual(['chats']);
    expect(active('/library/universes')).toEqual(['universes']);
    expect(active('/library/lorebook')).toEqual(['lorebooks']);
    expect(active('/settings/profile')).toEqual(['settings']);
    expect(active('/settings/scroll')).toEqual(['settings']);
    expect(active('/settings/quick-replies')).toEqual(['quick-replies']);
    expect(active('/chat/c1')).toEqual([]);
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
    expect(nonAdmin.map((entry) => entry.tab.slug)).not.toContain('system');
    expect(nonAdmin.map((entry) => entry.tab.slug)).not.toContain('audit');
    const admin = settingsNavTabs(true);
    const adminSlugs = admin.map((entry) => entry.tab.slug);
    expect(adminSlugs).toEqual(
      expect.arrayContaining(['system', 'compression-server', 'companion', 'backup', 'users', 'audit']),
    );
    const audit = admin.find((entry) => entry.tab.slug === 'audit');
    expect(audit?.path).toBe('/settings/audit');
    expect(audit?.spotlightLabel).toBe('Settings: Audit');
    expect(audit?.detail).toBe('Settings / Admin / Audit');
  });

  it('keeps spotlights labels unique across profile-tab and account-tab collisions', () => {
    const tabs = settingsNavTabs(true);
    const labels = tabs.map((entry) => entry.spotlightLabel);
    expect(new Set(labels).size).toBe(labels.length);
    const profileTab = tabs.find((entry) => entry.tab.slug === 'profile');
    const accountTab = tabs.find((entry) => entry.tab.slug === 'account');
    expect(profileTab?.tab.label).toBe('Chat & Appearance');
    expect(accountTab?.tab.label).toBe('Profile');
    expect(profileTab?.spotlightLabel).not.toBe(accountTab?.spotlightLabel);
    expect(profileTab?.detail).toBe('Settings / Profile / Chat & Appearance');
    expect(accountTab?.detail).toBe('Settings / Account / Profile');
  });
});
