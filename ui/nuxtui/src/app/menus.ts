// Single menu registry for the top-bar nav, status/profile menus, command
// palette/help/titles/hotkeys: destinations, actions, top-bar nav builders,
// and document-title resolution. Pure data + helpers (Node-testable).
import type { TopBarMenuItem, TopBarNavItem } from '@/components/container/types';
import type { IconRef } from '@/design/icons';
import { icons } from '@/design/icons';
import { getSurface } from '@/surfaces/registry';

export const APP_NAME = 'Chronicles Decree';
// The AGPL wants users of a hosted copy to reach its source: whoever hosts a changed version points this at theirs.
export const SOURCE_URL = 'https://github.com/knaces/chronicles_decree';
/** How to make an interface of one's own. */
export const OWN_UI_GUIDE_URL = `${SOURCE_URL}/blob/main/docs/own-ui.md`;
export const LICENSE_URL = `${SOURCE_URL}/blob/main/LICENSE`;

export type MenuDestinationId = 'chats' | 'library' | 'connections' | 'activity' | 'settings' | 'server';

export type MenuGroup = 'content' | 'settings' | 'server';

interface MenuDestinationDef {
  id: MenuDestinationId;
  label: string;
  path: string;
  description: string;
  keywords: string;
  icon: IconRef;
  /** Pages of a kind stand together, with a line between the kinds. */
  group: MenuGroup;
  /** False for a page reached from the status button, shortcuts and the palette only. */
  inMenu: boolean;
  /** Shown to administrators only; the route has the same gate. */
  adminOnly?: boolean;
  isActive: (path: string) => boolean;
}

export const MENU_DESTINATIONS: readonly MenuDestinationDef[] = Object.freeze([
  {
    id: 'chats',
    group: 'content',
    label: 'Chats',
    path: '/',
    description: 'Chats home and chat list',
    keywords: 'chats home landing conversations chat list',
    icon: icons.messageSquare,
    inMenu: true,
    isActive: (path) => path === '/' || path.startsWith('/chat/'),
  },
  {
    id: 'library',
    group: 'content',
    label: 'Library',
    path: '/library',
    description: 'Universes, characters, lorebooks, promptbook, quick replies',
    keywords: 'library universes characters lorebooks promptbook quick replies',
    icon: icons.book,
    inMenu: true,
    isActive: (path) => path === '/library' || path.startsWith('/library/'),
  },
  {
    id: 'connections',
    group: 'content',
    label: 'Connections',
    path: '/connections',
    description: 'Connections, defaults, global queue, images',
    keywords: 'connections api endpoints secrets providers models defaults queue images',
    icon: icons.plug,
    inMenu: true,
    isActive: (path) => path === '/connections' || path.startsWith('/connections/'),
  },
  {
    id: 'activity',
    group: 'content',
    label: 'Activity',
    path: '/activity',
    description: 'Running and finished work of every chat, guided add and the library',
    keywords: 'activity jobs queue running finished guided drafts notifications',
    icon: icons.activity,
    inMenu: false,
    isActive: (path) => path === '/activity',
  },
  {
    id: 'settings',
    group: 'settings',
    label: 'Settings',
    path: '/settings',
    description: 'Scroll, compression, regex, shared, appearance, account, debug, about',
    keywords: 'settings preferences configuration scroll compression regex shared appearance account debug about',
    icon: icons.settings,
    inMenu: true,
    isActive: (path) => path === '/settings' || path.startsWith('/settings/'),
  },
  {
    id: 'server',
    group: 'server',
    label: 'Server',
    path: '/server',
    description: 'System, other devices, companion, compression server, backup, users, audit',
    keywords: 'server admin administration system devices https companion compression backup restore users accounts audit',
    icon: icons.server,
    inMenu: true,
    adminOnly: true,
    isActive: (path) => path === '/server' || path.startsWith('/server/'),
  },
]);

export function destinationForPath(path: string): MenuDestinationDef | undefined {
  return MENU_DESTINATIONS.find((dest) => dest.isActive(path));
}

/** The pages this person may open. */
export function destinationsFor(isAdmin: boolean): MenuDestinationDef[] {
  return MENU_DESTINATIONS.filter((dest) => isAdmin || !dest.adminOnly);
}

/** The destinations the top bar offers. */
function menuPages(isAdmin: boolean): MenuDestinationDef[] {
  return destinationsFor(isAdmin).filter((dest) => dest.inMenu);
}

export type MenuActionId =
  | 'new-chat'
  | 'command-palette'
  | 'guide'
  | 'help-shortcuts'
  | 'guided-start'
  | 'restore-windows'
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
    id: 'guide',
    label: 'Help / Guide',
    description: 'How to do things, and what the words mean',
    keywords: 'help guide manual how glossary terms explain tutorial readme',
    icon: icons.circleHelp,
  },
  {
    id: 'help-shortcuts',
    label: 'Keyboard shortcuts',
    description: 'Every shortcut of the app',
    keywords: 'help keyboard shortcuts keys',
    icon: icons.command,
  },
  {
    id: 'guided-start',
    label: 'Guided start',
    description: 'Set up a persona, a connection and starter cards',
    keywords: 'guided start setup first steps wizard onboarding persona connection starter',
    icon: icons.list,
  },
  {
    id: 'restore-windows',
    label: 'Restore windows',
    description: 'Reopen previously popped-out surface windows',
    keywords: 'restore windows popout reopen',
    icon: icons.refreshCw,
  },
  {
    id: 'sign-in',
    label: 'Log in',
    description: 'Log in to your library',
    keywords: 'sign in login account',
    icon: icons.logIn,
  },
  {
    id: 'sign-out',
    label: 'Log out',
    description: 'End this session and remove your data from this browser',
    keywords: 'sign out logout exit',
    icon: icons.logOut,
  },
]);

export function getMenuAction(id: MenuActionId): MenuActionDef | undefined {
  return MENU_ACTIONS.find((action) => action.id === id);
}

/**
 * Desktop top-bar nav entries from the destination registry, with the active
 * destination for `currentPath` flagged. Feeds the inline md+ nav links.
 */
export function buildTopBarNavItems(currentPath: string, isAdmin = false): TopBarNavItem[] {
  return menuPages(isAdmin).map((dest) => ({
    id: dest.id,
    label: dest.label,
    path: dest.path,
    group: dest.group,
    active: dest.isActive(currentPath),
  }));
}

/**
 * Below-md top-bar dropdown entries: the same destinations as link items,
 * with the active destination for `currentPath` flagged exactly as in
 * `buildTopBarNavItems` (`active` + `aria-current="page"`).
 * The hamburger is the only collapsed menu; registry actions (New chat,
 * command palette, Keyboard shortcuts, Restore windows, sign in/out) stay
 * reachable through the command palette and hotkeys, never a second menu.
 */
export function buildDestinationMenuItems(currentPath: string, isAdmin = false): TopBarMenuItem[] {
  return menuPages(isAdmin).map((dest) => {
    const active = dest.isActive(currentPath);
    return {
      label: dest.label,
      to: dest.path,
      active,
      ...(active ? ({ 'aria-current': 'page' as const } satisfies TopBarMenuItem) : {}),
    };
  });
}

export const CHAT_PAGES_TITLE = 'Library & settings';

export interface ChatPage {
  id: string;
  label: string;
  path: string;
  icon: IconRef;
  group: MenuGroup;
  active: boolean;
}

/**
 * The pages of the dialog over an open chat, in the groups and order of the main
 * menu. Not in it: the chat's own settings, which have a dialog of their own, and
 * the work of other chats, which shows in its header only while there is any.
 */
export function pagesOverChat(currentPath: string, isAdmin = false): ChatPage[] {
  const debug = '/settings/debug';
  return menuPages(isAdmin).filter((dest) => dest.id !== 'chats').flatMap((dest) => {
    const { id, label, path, icon, group } = dest;
    const page = { id, label, path, icon, group, active: dest.isActive(currentPath) && currentPath !== debug };
    return id === 'settings'
      ? [page, { id: 'debug', label: 'Debug', path: debug, icon: icons.bug, group, active: currentPath === debug }]
      : [page];
  });
}

export interface TitleRouteLike {
  meta?: { title?: unknown };
  name?: unknown;
  path?: string;
  params?: Record<string, unknown>;
}

/** Route title from route meta, popout surface registry, or menu destinations. */
function pageTitleFor(to: TitleRouteLike): string {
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
