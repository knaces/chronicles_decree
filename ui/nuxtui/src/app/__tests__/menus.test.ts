import { describe, expect, it } from 'vitest';
import {
  APP_NAME,
  MENU_ACTIONS,
  MENU_DESTINATIONS,
  buildDestinationMenuItems,
  buildTopBarNavItems,
  destinationForPath,
  getMenuAction,
  pagesOverChat,
  resolveDocumentTitle,
} from '../menus';

describe('menu destination registry', () => {
  it('defines the global destinations once in display order', () => {
    expect(MENU_DESTINATIONS.map((dest) => dest.id)).toEqual([
      'chats',
      'library',
      'connections',
      'activity',
      'settings',
      'server',
    ]);
    expect(MENU_DESTINATIONS.map((dest) => dest.label)).toEqual([
      'Chats',
      'Library',
      'Connections',
      'Activity',
      'Settings',
      'Server',
    ]);
    expect(MENU_DESTINATIONS.map((dest) => dest.path)).toEqual([
      '/',
      '/library',
      '/connections',
      '/activity',
      '/settings',
      '/server',
    ]);
  });

  it('matches active destinations by path', () => {
    const active = (path: string) =>
      MENU_DESTINATIONS.filter((dest) => dest.isActive(path)).map((dest) => dest.id);
    expect(active('/')).toEqual(['chats']);
    expect(active('/library')).toEqual(['library']);
    expect(active('/library/universes')).toEqual(['library']);
    expect(active('/connections')).toEqual(['connections']);
    expect(active('/connections/defaults')).toEqual(['connections']);
    expect(active('/settings')).toEqual(['settings']);
    expect(active('/settings/scroll')).toEqual(['settings']);
    expect(active('/server/users')).toEqual(['server']);
    expect(active('/chat/c1')).toEqual(['chats']);
    expect(active('/popout/chat.party')).toEqual([]);
    expect(destinationForPath('/settings/scroll')?.label).toBe('Settings');
    expect(destinationForPath('/chat/c1')?.label).toBe('Chats');
  });
});

describe('menu action registry', () => {
  it('defines actions once with labels/icons', () => {
    expect(MENU_ACTIONS.map((action) => action.id)).toEqual([
      'new-chat',
      'command-palette',
      'guide',
      'help-shortcuts',
      'guided-start',
      'restore-windows',
      'sign-in',
      'sign-out',
    ]);
    for (const action of MENU_ACTIONS) {
      expect(action.label.length).toBeGreaterThan(0);
      expect(action.icon.length).toBeGreaterThan(0);
      expect(getMenuAction(action.id)?.label).toBe(action.label);
    }
  });
});

describe('top bar nav builders', () => {
  it('builds destination nav items with the active route flagged', () => {
    expect(buildTopBarNavItems('/')).toEqual([
      { id: 'chats', group: 'content', label: 'Chats', path: '/', active: true },
      { id: 'library', group: 'content', label: 'Library', path: '/library', active: false },
      { id: 'connections', group: 'content', label: 'Connections', path: '/connections', active: false },
      { id: 'settings', group: 'settings', label: 'Settings', path: '/settings', active: false },
    ]);
    // Activity is reached from the status button.
    expect(buildTopBarNavItems('/activity').some((item) => item.active)).toBe(false);
    expect(resolveDocumentTitle({ meta: {}, path: '/activity' })).toBe('Activity - Chronicles Decree');
    const settings = buildTopBarNavItems('/settings/scroll');
    expect(settings.filter((item) => item.active).map((item) => item.id)).toEqual(['settings']);
    expect(buildTopBarNavItems('/chat/c1').filter((item) => item.active).map((item) => item.id)).toEqual([
      'chats',
    ]);
  });

  it('shows Server to administrators only, right after Settings', () => {
    const labels = (isAdmin: boolean) => buildTopBarNavItems('/', isAdmin).map((item) => item.label);
    expect(labels(false)).toEqual(['Chats', 'Library', 'Connections', 'Settings']);
    expect(labels(true)).toEqual(['Chats', 'Library', 'Connections', 'Settings', 'Server']);
    expect(buildDestinationMenuItems('/server', true).at(-1)).toEqual({
      label: 'Server',
      to: '/server',
      active: true,
      'aria-current': 'page',
    });
    expect(pagesOverChat('/', true).map((page) => page.label)).toEqual([
      'Library',
      'Connections',
      'Settings',
      'Debug',
      'Server',
    ]);
  });

  it("offers the pages of the main menu but the chat list, and Debug beside Settings", () => {
    const pages = pagesOverChat('/library/universes');
    expect(pages.map((page) => [page.label, page.path])).toEqual([
      ['Library', '/library'],
      ['Connections', '/connections'],
      ['Settings', '/settings'],
      ['Debug', '/settings/debug'],
    ]);
    expect(pages.map((page) => page.group)).toEqual(['content', 'content', 'settings', 'settings']);
    const active = (path: string) =>
      pagesOverChat(path).filter((page) => page.active).map((page) => page.id);
    expect(active('/library/universes')).toEqual(['library']);
    expect(active('/chat/c1/settings')).toEqual([]);
    expect(active('/settings/scroll')).toEqual(['settings']);
    expect(active('/settings/debug')).toEqual(['debug']);
  });

  it('builds the same destinations as mobile dropdown link items with the active destination flagged', () => {
    expect(buildDestinationMenuItems('/chat/c1')).toEqual([
      { label: 'Chats', to: '/', active: true, 'aria-current': 'page' },
      { label: 'Library', to: '/library', active: false },
      { label: 'Connections', to: '/connections', active: false },
      { label: 'Settings', to: '/settings', active: false },
    ]);
    // Mobile active flags agree with the desktop nav for the same path.
    const mobile = buildDestinationMenuItems('/settings/scroll');
    const desktop = buildTopBarNavItems('/settings/scroll');
    expect(
      mobile.filter((item) => item.active).map((item) => item.label),
    ).toEqual(desktop.filter((item) => item.active).map((item) => item.label));
    expect(mobile.find((item) => item.active)?.['aria-current']).toBe('page');
  });
});

describe('document title resolution', () => {
  it('resolves from route meta, popout surface title, and menu destinations', () => {
    expect(resolveDocumentTitle({ meta: { title: 'Chat' }, path: '/chat/c1' })).toBe(
      'Chat - Chronicles Decree',
    );
    expect(resolveDocumentTitle({ meta: {}, path: '/' })).toBe('Chats - Chronicles Decree');
    expect(resolveDocumentTitle({ meta: {}, path: '/chat/c1' })).toBe('Chats - Chronicles Decree');
    expect(resolveDocumentTitle({ meta: {}, path: '/library/universes' })).toBe(
      'Library - Chronicles Decree',
    );
    expect(resolveDocumentTitle({ meta: {}, path: '/connections/defaults' })).toBe(
      'Connections - Chronicles Decree',
    );
    expect(resolveDocumentTitle({ meta: {}, path: '/settings/scroll' })).toBe(
      'Settings - Chronicles Decree',
    );
    expect(
      resolveDocumentTitle({ name: 'popout', path: '/popout/chat.party', params: { surface: 'chat.party' } }),
    ).toBe('Party - Chronicles Decree');
    expect(
      resolveDocumentTitle({ name: 'popout', path: '/popout/ghost', params: { surface: 'ghost' } }),
    ).toBe(APP_NAME);
    expect(resolveDocumentTitle({ meta: {}, path: '/unknown' })).toBe(APP_NAME);
  });
});
