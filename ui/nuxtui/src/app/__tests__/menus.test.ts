import { describe, expect, it, vi } from 'vitest';
import {
  APP_NAME,
  MENU_ACTIONS,
  MENU_DESTINATIONS,
  buildTopBarMenuItems,
  destinationForPath,
  getMenuAction,
  getMenuDestination,
  resolveDocumentTitle,
} from '../menus';

describe('menu destination registry', () => {
  it('defines the four global destinations once in display order', () => {
    expect(MENU_DESTINATIONS.map((dest) => dest.id)).toEqual([
      'chats',
      'library',
      'connections',
      'settings',
    ]);
    expect(MENU_DESTINATIONS.map((dest) => dest.label)).toEqual([
      'Chats',
      'Library',
      'Connections',
      'Settings',
    ]);
    expect(MENU_DESTINATIONS.map((dest) => dest.path)).toEqual([
      '/',
      '/library',
      '/connections',
      '/settings',
    ]);
    expect(getMenuDestination('settings')?.path).toBe('/settings');
    expect(getMenuDestination('chats')?.label).toBe('Chats');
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
    expect(active('/settings/appearance')).toEqual(['settings']);
    expect(active('/chat/c1')).toEqual([]);
    expect(active('/popout/chat.party')).toEqual([]);
    expect(destinationForPath('/settings/appearance')?.label).toBe('Settings');
    expect(destinationForPath('/chat/c1')).toBeUndefined();
  });
});

describe('menu action registry', () => {
  it('defines actions once with labels/icons', () => {
    expect(MENU_ACTIONS.map((action) => action.id)).toEqual([
      'new-chat',
      'command-palette',
      'help-shortcuts',
      'restore-windows',
      'activity',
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

describe('top bar menu builder', () => {
  function handlers() {
    return {
      navigate: vi.fn(),
      newChat: vi.fn(),
      commandPalette: vi.fn(),
      helpShortcuts: vi.fn(),
      restoreWindows: vi.fn(),
    };
  }

  function findItem(
    items: ReturnType<typeof buildTopBarMenuItems>,
    label: string,
  ): ReturnType<typeof buildTopBarMenuItems>[number] {
    const item = items.find((entry) => entry.label === label);
    expect(item).toBeDefined();
    return item!;
  }

  it('emits destinations, New chat, palette, help, and restore through handlers', () => {
    const h = handlers();
    const items = buildTopBarMenuItems(h, { restoreCount: 2 });
    expect(items.map((item) => item.label ?? item.type)).toEqual([
      'Chats',
      'Library',
      'Connections',
      'Settings',
      'separator',
      'New chat',
      'separator',
      'Command palette',
      'Help & shortcuts',
      'Restore windows (2)',
    ]);

    findItem(items, 'Chats').onSelect?.({} as Event);
    findItem(items, 'Library').onSelect?.({} as Event);
    expect(h.navigate).toHaveBeenNthCalledWith(1, { path: '/' });
    expect(h.navigate).toHaveBeenNthCalledWith(2, { path: '/library' });

    findItem(items, 'New chat').onSelect?.({} as Event);
    findItem(items, 'Command palette').onSelect?.({} as Event);
    findItem(items, 'Help & shortcuts').onSelect?.({} as Event);
    findItem(items, 'Restore windows (2)').onSelect?.({} as Event);
    expect(h.newChat).toHaveBeenCalledTimes(1);
    expect(h.commandPalette).toHaveBeenCalledTimes(1);
    expect(h.helpShortcuts).toHaveBeenCalledTimes(1);
    expect(h.restoreWindows).toHaveBeenCalledTimes(1);
  });

  it('disables Restore windows when there is nothing to restore', () => {
    const h = handlers();
    const items = buildTopBarMenuItems(h);
    const restore = findItem(items, 'Restore windows');
    expect(restore.disabled).toBe(true);
    restore.onSelect?.({} as Event);
    expect(h.restoreWindows).not.toHaveBeenCalled();
  });
});

describe('document title resolution', () => {
  it('resolves from route meta, popout surface title, and menu destinations', () => {
    expect(resolveDocumentTitle({ meta: { title: 'Chat' }, path: '/chat/c1' })).toBe(
      'Chat - Chronicles Decree',
    );
    expect(resolveDocumentTitle({ meta: {}, path: '/' })).toBe('Chats - Chronicles Decree');
    expect(resolveDocumentTitle({ meta: {}, path: '/library/universes' })).toBe(
      'Library - Chronicles Decree',
    );
    expect(resolveDocumentTitle({ meta: {}, path: '/connections/defaults' })).toBe(
      'Connections - Chronicles Decree',
    );
    expect(resolveDocumentTitle({ meta: {}, path: '/settings/appearance' })).toBe(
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
