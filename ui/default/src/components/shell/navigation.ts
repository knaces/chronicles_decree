// Single navigation destination registry (remediation Phase 1b): one typed
// source for primary destinations, actions, and settings tab paths feeding
// AppHeader, GlobalMenu, Spotlight, SettingsView, and shell hotkeys.
// Pure data + helpers (no Vue/store runtime imports) so tests run in Node.
import { settingsGroupsFor, settingsTabPath } from '@/components/settings/settings-helpers';
import type { SettingsGroupId, SettingsTabDef } from '@/components/settings/settings-helpers';

export interface NavTarget {
  path: string;
  query?: Record<string, string>;
}

export type PrimaryDestinationId =
  | 'new-chat'
  | 'chats'
  | 'universes'
  | 'characters'
  | 'lorebooks'
  | 'promptbook'
  | 'quick-replies'
  | 'settings';

export type PrimaryNavGroup = 'chats' | 'library' | 'settings';

export interface PrimaryDestinationDef {
  id: PrimaryDestinationId;
  label: string;
  to: NavTarget;
  group: PrimaryNavGroup;
  /** Short descriptor for Spotlight results. */
  description: string;
  keywords: string;
  /** Route-path active match; omitted for action-like targets (new chat). */
  isActive?: (path: string) => boolean;
}

export const PRIMARY_DESTINATIONS: readonly PrimaryDestinationDef[] = Object.freeze([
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
    description: 'Explorer / chat list',
    keywords: 'home landing explorer conversations chats',
    isActive: (path) => path === '/',
  },
  {
    id: 'universes',
    label: 'Universes',
    to: { path: '/library/universes' },
    group: 'library',
    description: 'Library / Universes',
    keywords: 'library cards collections universes',
    isActive: (path) => path === '/library/universes',
  },
  {
    id: 'characters',
    label: 'Characters',
    to: { path: '/library/characters' },
    group: 'library',
    description: 'Library / Characters',
    keywords: 'library cast personas sheets characters',
    isActive: (path) => path === '/library/characters',
  },
  {
    id: 'lorebooks',
    label: 'Lorebooks',
    to: { path: '/library/lorebook' },
    group: 'library',
    description: 'Library / Lorebooks',
    keywords: 'library books entries lorebooks',
    isActive: (path) => path === '/library/lorebook',
  },
  {
    id: 'promptbook',
    label: 'Promptbook',
    to: { path: '/library/promptbook' },
    group: 'library',
    description: 'Library / Promptbook',
    keywords: 'library instructions prompts promptbook',
    isActive: (path) => path === '/library/promptbook',
  },
  {
    id: 'quick-replies',
    label: 'Quick replies',
    to: { path: settingsTabPath('quick-replies') },
    group: 'settings',
    description: 'Settings / Quick replies',
    keywords: 'settings snippets shortcuts quick replies',
    isActive: (path) => path === settingsTabPath('quick-replies'),
  },
  {
    id: 'settings',
    label: 'Settings',
    to: { path: settingsTabPath('profile') },
    group: 'settings',
    description: 'Settings / Chat & Appearance',
    keywords: 'settings preferences configuration profile',
    isActive: (path) =>
      path === '/settings' ||
      (path.startsWith('/settings/') && path !== settingsTabPath('quick-replies')),
  },
]);

const DESTINATION_BY_ID = new Map<PrimaryDestinationId, PrimaryDestinationDef>(
  PRIMARY_DESTINATIONS.map((dest) => [dest.id, dest]),
);

export function getPrimaryDestination(id: PrimaryDestinationId): PrimaryDestinationDef | undefined {
  return DESTINATION_BY_ID.get(id);
}

export function isPrimaryDestinationActive(
  dest: PrimaryDestinationDef,
  path: string,
): boolean {
  return dest.isActive ? dest.isActive(path) : false;
}

/** Settings route target for the global settings shortcut and default tab. */
export function settingsDestinationTarget(): NavTarget {
  const dest = DESTINATION_BY_ID.get('settings');
  return dest ? dest.to : { path: settingsTabPath('profile') };
}

/** Account tab target for the user menu entry (no duplicate Settings item). */
export function accountDestinationTarget(): NavTarget {
  return { path: settingsTabPath('account') };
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
