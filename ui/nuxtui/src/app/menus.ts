// Single menu registry for the global dropdown, status/profile menus, later
// command palette/help/titles/hotkeys: destinations, actions, top-bar item
// builder, and document-title resolution. Pure data + helpers (Node-testable).
import type { TopBarMenuItem } from '@/components/container/types';
import type { IconRef } from '@/design/icons';
import { icons } from '@/design/icons';
import { getSurface } from '@/surfaces/registry';

export const APP_NAME = 'Chronicles Decree';

export interface NavTarget {
  path: string;
  query?: Record<string, string>;
}

export type MenuDestinationId = 'chats' | 'library' | 'connections' | 'settings';

export interface MenuDestinationDef {
  id: MenuDestinationId;
  label: string;
  path: string;
  description: string;
  keywords: string;
  isActive: (path: string) => boolean;
}

export const MENU_DESTINATIONS: readonly MenuDestinationDef[] = Object.freeze([
  {
    id: 'chats',
    label: 'Chats',
    path: '/',
    description: 'Chats home and chat list',
    keywords: 'chats home landing conversations chat list',
    isActive: (path) => path === '/',
  },
  {
    id: 'library',
    label: 'Library',
    path: '/library',
    description: 'Universes, characters, lorebooks, promptbook, quick replies',
    keywords: 'library universes characters lorebooks promptbook quick replies',
    isActive: (path) => path === '/library' || path.startsWith('/library/'),
  },
  {
    id: 'connections',
    label: 'Connections',
    path: '/connections',
    description: 'Connections, defaults, global queue, images',
    keywords: 'connections api endpoints secrets providers models defaults queue images',
    isActive: (path) => path === '/connections' || path.startsWith('/connections/'),
  },
  {
    id: 'settings',
    label: 'Settings',
    path: '/settings',
    description: 'Appearance, scroll, compression, regex, shared, account, admin, debug, about',
    keywords: 'settings preferences configuration appearance scroll compression regex shared account admin debug about',
    isActive: (path) => path === '/settings' || path.startsWith('/settings/'),
  },
]);

const DESTINATION_BY_ID = new Map<MenuDestinationId, MenuDestinationDef>(
  MENU_DESTINATIONS.map((dest) => [dest.id, dest]),
);

export function getMenuDestination(id: MenuDestinationId): MenuDestinationDef | undefined {
  return DESTINATION_BY_ID.get(id);
}

export function destinationForPath(path: string): MenuDestinationDef | undefined {
  return MENU_DESTINATIONS.find((dest) => dest.isActive(path));
}

export type MenuActionId =
  | 'new-chat'
  | 'command-palette'
  | 'help-shortcuts'
  | 'restore-windows'
  | 'activity'
  | 'sign-in'
  | 'sign-out';

export interface MenuActionDef {
  id: MenuActionId;
  label: string;
  description: string;
  keywords: string;
  icon: IconRef;
}

export const MENU_ACTIONS: readonly MenuActionDef[] = Object.freeze([
  {
    id: 'new-chat',
    label: 'New chat',
    description: 'Start a new chat',
    keywords: 'create start new chat',
    icon: icons.plus,
  },
  {
    id: 'command-palette',
    label: 'Command palette',
    description: 'Search destinations and commands',
    keywords: 'command palette spotlight search',
    icon: icons.command,
  },
  {
    id: 'help-shortcuts',
    label: 'Help & shortcuts',
    description: 'Keyboard shortcuts help',
    keywords: 'help keyboard shortcuts keys',
    icon: icons.circleHelp,
  },
  {
    id: 'restore-windows',
    label: 'Restore windows',
    description: 'Reopen previously popped-out surface windows',
    keywords: 'restore windows popout reopen',
    icon: icons.refreshCw,
  },
  {
    id: 'activity',
    label: 'Activity',
    description: 'Active and completed jobs, queue, notifications',
    keywords: 'activity jobs queue notifications',
    icon: icons.activity,
  },
  {
    id: 'sign-in',
    label: 'Sign in',
    description: 'Sign in to your library',
    keywords: 'sign in login account',
    icon: icons.logIn,
  },
  {
    id: 'sign-out',
    label: 'Sign out',
    description: 'Sign out of this session',
    keywords: 'sign out logout exit',
    icon: icons.logOut,
  },
]);

export function getMenuAction(id: MenuActionId): MenuActionDef | undefined {
  return MENU_ACTIONS.find((action) => action.id === id);
}

export interface MenuHandlers {
  navigate: (target: NavTarget) => void;
  newChat: () => void;
  commandPalette: () => void;
  helpShortcuts: () => void;
  restoreWindows: () => void;
}

export interface TopBarMenuOptions {
  restoreCount?: number;
}

/**
 * Build top-bar Global Dropdown Menu items from the registry: destinations
 * (Chats/Library/Connections/Settings), New chat primary, command palette,
 * Help & shortcuts, Restore windows (disabled when there is nothing to restore).
 */
export function buildTopBarMenuItems(
  handlers: MenuHandlers,
  options: TopBarMenuOptions = {},
): TopBarMenuItem[] {
  const items: TopBarMenuItem[] = [];

  for (const dest of MENU_DESTINATIONS) {
    items.push({
      label: dest.label,
      onSelect: () => handlers.navigate({ path: dest.path }),
    });
  }

  items.push({ type: 'separator' });

  const newChat = getMenuAction('new-chat');
  if (newChat) {
    items.push({
      label: newChat.label,
      icon: newChat.icon,
      onSelect: () => handlers.newChat(),
    });
  }

  items.push({ type: 'separator' });

  const palette = getMenuAction('command-palette');
  if (palette) {
    items.push({
      label: palette.label,
      icon: palette.icon,
      onSelect: () => handlers.commandPalette(),
    });
  }

  const help = getMenuAction('help-shortcuts');
  if (help) {
    items.push({
      label: help.label,
      icon: help.icon,
      onSelect: () => handlers.helpShortcuts(),
    });
  }

  const restore = getMenuAction('restore-windows');
  if (restore) {
    const count = options.restoreCount ?? 0;
    items.push({
      label: count > 0 ? `${restore.label} (${count})` : restore.label,
      icon: restore.icon,
      disabled: count === 0,
      onSelect: () => {
        if (count > 0) handlers.restoreWindows();
      },
    });
  }

  return items;
}

export interface TitleRouteLike {
  meta?: { title?: unknown };
  name?: unknown;
  path?: string;
  params?: Record<string, unknown>;
}

/** Route title from route meta, popout surface registry, or menu destinations. */
export function pageTitleFor(to: TitleRouteLike): string {
  if (typeof to.meta?.title === 'string' && to.meta.title.length > 0) return to.meta.title;
  if (to.name === 'popout') {
    const rawSurface = to.params?.surface;
    const id = Array.isArray(rawSurface) ? rawSurface[0] : rawSurface;
    if (typeof id === 'string' && id.length > 0) {
      const def = getSurface(id);
      if (def) return def.title();
    }
    return '';
  }
  if (typeof to.path === 'string') {
    const dest = destinationForPath(to.path);
    if (dest) return dest.label;
  }
  return '';
}

/** Full document title (`<page> - Chronicles Decree` or bare app name). */
export function resolveDocumentTitle(to: TitleRouteLike): string {
  const title = pageTitleFor(to);
  return title.length > 0 ? `${title} - ${APP_NAME}` : APP_NAME;
}
