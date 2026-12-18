// Single navigation destination registry: one typed source for primary
// header destinations, user-menu destinations, actions, overlay-slug parsing,
// and settings tab paths feeding AppHeader, GlobalMenu, Spotlight,
// SettingsView, and shell hotkeys. Pure data + helpers (no Vue/store runtime
// imports) so tests run in Node.
import { settingsGroupsFor, settingsTabPath } from '@/components/settings/settings-helpers';
import type { SettingsGroupId, SettingsTabDef } from '@/components/settings/settings-helpers';

export interface NavTarget {
  path: string;
  query?: Record<string, string>;
}

export type NavDestinationId =
  | 'new-chat'
  | 'chats'
  | 'universes'
  | 'characters'
  | 'lorebooks'
  | 'promptbook'
  | 'connections'
  | 'quick-replies'
  | 'profile'
  | 'account'
  | 'users'
  | 'settings';

export type NavDestinationGroup = 'chats' | 'library' | 'tools' | 'account' | 'settings';

export interface NavDestinationDef {
  id: NavDestinationId;
  label: string;
  to: NavTarget;
  group: NavDestinationGroup;
  /** Short descriptor for Spotlight results. */
  description: string;
  keywords: string;
  /** Included in the wide header Menubar and narrow GlobalMenu. */
  primaryNav?: boolean;
  /** Included in the header user menu. */
  userMenu?: boolean;
  /** Hidden from non-admin users (user menu and Spotlight). */
  adminOnly?: boolean;
  /** Route-path active match; omitted for action-like targets (new chat). */
  isActive?: (path: string) => boolean;
}

export const NAV_DESTINATIONS: readonly NavDestinationDef[] = Object.freeze([
  {
    id: 'new-chat',
    label: 'New chat',
    to: { path: '/', query: { new: '1' } },
    group: 'chats',
    description: 'Start a new chat in the explorer',
    keywords: 'create start new chat',
  },
  {
    id: 'chats',
    label: 'Chats',
    to: { path: '/' },
    group: 'chats',
    primaryNav: true,
    description: 'Explorer / chat list',
    keywords: 'home landing explorer conversations chats',
    isActive: (path) => path === '/',
  },
  {
    id: 'universes',
    label: 'Universes',
    to: { path: '/library/universes' },
    group: 'library',
    primaryNav: true,
    description: 'Library / Universes',
    keywords: 'library cards collections universes',
    isActive: (path) => path === '/library/universes',
  },
  {
    id: 'characters',
    label: 'Characters',
    to: { path: '/library/characters' },
    group: 'library',
    primaryNav: true,
    description: 'Library / Characters',
    keywords: 'library cast personas sheets characters',
    isActive: (path) => path === '/library/characters',
  },
  {
    id: 'lorebooks',
    label: 'Lorebooks',
    to: { path: '/library/lorebook' },
    group: 'library',
    primaryNav: true,
    description: 'Library / Lorebooks',
    keywords: 'library books entries lorebooks',
    isActive: (path) => path === '/library/lorebook',
  },
  {
    id: 'promptbook',
    label: 'Promptbook',
    to: { path: '/library/promptbook' },
    group: 'library',
    primaryNav: true,
    description: 'Library / Promptbook',
    keywords: 'library instructions prompts promptbook',
    isActive: (path) => path === '/library/promptbook',
  },
  {
    id: 'connections',
    label: 'Connections',
    to: { path: '/connections' },
    group: 'tools',
    primaryNav: true,
    description: 'Connections, API endpoints, secrets, and default roles',
    keywords: 'connections api endpoints secrets providers models',
    isActive: (path) => path === '/connections',
  },
  {
    id: 'quick-replies',
    label: 'Quick replies',
    to: { path: '/quick-replies' },
    group: 'tools',
    primaryNav: true,
    description: 'Quick replies / snippets',
    keywords: 'snippets shortcuts quick replies responses',
    isActive: (path) => path === '/quick-replies',
  },
  {
    id: 'profile',
    label: 'Profile',
    to: { path: '/profile' },
    group: 'account',
    userMenu: true,
    description: 'Profile / behavior and UI preferences',
    keywords: 'profile behavior preferences appearance theme promptbook lorebook config',
    isActive: (path) => path === '/profile',
  },
  {
    id: 'account',
    label: 'Account',
    to: { path: '/account' },
    group: 'account',
    userMenu: true,
    description: 'Account identity, password, sessions, and reset',
    keywords: 'account identity password sessions reset security',
    isActive: (path) => path === '/account',
  },
  {
    id: 'users',
    label: 'Users',
    to: { path: '/users' },
    group: 'account',
    userMenu: true,
    adminOnly: true,
    description: 'Users, roles, invitations, and admin password resets',
    keywords: 'users accounts admin invitations roles',
    isActive: (path) => path === '/users',
  },
  {
    id: 'settings',
    label: 'Settings',
    to: { path: settingsTabPath('defaults') },
    group: 'settings',
    primaryNav: true,
    description: 'Settings / Defaults',
    keywords: 'settings preferences configuration defaults engine admin',
    isActive: (path) => path === '/settings' || path.startsWith('/settings/'),
  },
]);

/** Primary header/navigation destinations in display order. */
export const PRIMARY_DESTINATIONS: readonly NavDestinationDef[] = Object.freeze(
  NAV_DESTINATIONS.filter((dest) => dest.primaryNav === true),
);

const DESTINATION_BY_ID = new Map<NavDestinationId, NavDestinationDef>(
  NAV_DESTINATIONS.map((dest) => [dest.id, dest]),
);

export function getNavDestination(id: NavDestinationId): NavDestinationDef | undefined {
  return DESTINATION_BY_ID.get(id);
}

/** Visible destinations for Spotlight pages, admin-gated. */
export function navDestinationsFor(isAdmin: boolean): NavDestinationDef[] {
  return NAV_DESTINATIONS.filter((dest) => !dest.adminOnly || isAdmin);
}

/** User-menu destinations in display order, admin-gated. */
export function userMenuDestinations(isAdmin: boolean): NavDestinationDef[] {
  return NAV_DESTINATIONS.filter(
    (dest) => dest.userMenu === true && (!dest.adminOnly || isAdmin),
  );
}

export function isDestinationActive(dest: NavDestinationDef, path: string): boolean {
  return dest.isActive ? dest.isActive(path) : false;
}

/**
 * Settings overlay tab slug for a `/settings` path, or null when the path is
 * not a settings route. The chat workspace intercepts only these paths.
 */
export function settingsOverlaySlug(path: string): string | null {
  if (path === '/settings' || path === '/settings/') return '';
  const match = /^\/settings\/([^/?#]+)/.exec(path);
  return match ? match[1] : null;
}

function destinationTarget(id: NavDestinationId, fallback: NavTarget): NavTarget {
  const dest = DESTINATION_BY_ID.get(id);
  return dest ? dest.to : fallback;
}

/** New-chat target for the primary header button and Spotlight. */
export function newChatTarget(): NavTarget {
  return destinationTarget('new-chat', { path: '/', query: { new: '1' } });
}

/** Settings route target for the global settings shortcut and default tab. */
export function settingsDestinationTarget(): NavTarget {
  return destinationTarget('settings', { path: settingsTabPath('defaults') });
}

export function profileDestinationTarget(): NavTarget {
  return destinationTarget('profile', { path: '/profile' });
}

export function accountDestinationTarget(): NavTarget {
  return destinationTarget('account', { path: '/account' });
}

export function usersDestinationTarget(): NavTarget {
  return destinationTarget('users', { path: '/users' });
}

// --- Actions owned by the shell menus / Spotlight ---------------------------

export type NavActionId = 'shortcuts' | 'toggle-theme' | 'logout';

export interface NavActionDef {
  id: NavActionId;
  label: string;
  description: string;
  keywords: string;
}

export const NAV_ACTIONS: readonly NavActionDef[] = Object.freeze([
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    description: 'Keyboard shortcuts help',
    keywords: 'keyboard keys help shortcuts',
  },
  {
    id: 'toggle-theme',
    label: 'Toggle light/dark theme',
    description: 'Switch between light and dark appearance',
    keywords: 'appearance dark light theme',
  },
  {
    id: 'logout',
    label: 'Log out',
    description: 'End this session',
    keywords: 'sign out logout exit',
  },
]);

export function getNavAction(id: NavActionId): NavActionDef | undefined {
  return NAV_ACTIONS.find((action) => action.id === id);
}

// --- Settings tab navigation (delegates metadata to settings-helpers) -------

export interface SettingsNavTab {
  tab: SettingsTabDef;
  groupId: SettingsGroupId;
  groupLabel: string;
  path: string;
  /** Collision-free Spotlight label (`Settings: <tab label>`). */
  spotlightLabel: string;
  /** Full trail (`Settings / <group> / <tab>`). */
  detail: string;
}

/**
 * Visible settings tabs resolved through the settings metadata owner and
 * gated by admin visibility. Admin tabs appear only for admins.
 */
export function settingsNavTabs(isAdmin: boolean): SettingsNavTab[] {
  const out: SettingsNavTab[] = [];
  for (const group of settingsGroupsFor(isAdmin)) {
    for (const tab of group.tabs) {
      out.push({
        tab,
        groupId: group.id,
        groupLabel: group.label,
        path: settingsTabPath(tab.slug),
        spotlightLabel: `Settings: ${tab.label}`,
        detail: `Settings / ${group.label} / ${tab.label}`,
      });
    }
  }
  return out;
}
