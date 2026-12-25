// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import type { Router } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import { closeCommandPalette, commandPaletteOpen, openCommandPalette } from '@/surfaces/openers';
import type { WindowRecord } from '@/stores/uistate-core';

const mocks = vi.hoisted(() => ({
  chats: null as any,
  session: null as any,
  ui: null as any,
  workspace: null as any,
  toastAdd: vi.fn(),
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chats = reactive({
    chats: [
      { id: 'c1', name: 'Ember Tavern', created_at: 1, updated_at: 5, revision: 1 },
      { id: 'c2', name: 'Quiet Harbor', created_at: 2, updated_at: 4, revision: 1 },
    ] as any[],
    filterChats: vi.fn((text: string) => {
      const needle = text.trim().toLowerCase();
      if (!needle) return chats.chats;
      return chats.chats.filter((chat: any) =>
        [chat.id, chat.name].join(' ').toLowerCase().includes(needle),
      );
    }),
    get: vi.fn((id: string) => chats.chats.find((chat: any) => chat.id === id)),
    searchGlobalChats: vi.fn(async (_q: string, _limit?: number): Promise<any[]> => []),
  });
  const session = reactive({
    isAdmin: true,
    authenticated: true,
    authStatus: {
      mode: 'multi',
      has_accounts: true,
      user_count: 2,
      login_required: true,
      auto_login: false,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
    } as any,
    account: {
      id: 'a1',
      username: 'owner',
      is_admin: true,
      active: true,
      has_password: true,
      created_at: 1,
      updated_at: 1,
      revision: 1,
    } as any,
    error: null as { message: string } | null,
    clearError: vi.fn(() => {
      session.error = null;
    }),
    logout: vi.fn(async () => true),
  });
  const ui = reactive({ openWindows: [] as WindowRecord[] });
  const workspace = reactive({ activeChatId: 'c1' as string | null });
  mocks.chats = chats;
  mocks.session = session;
  mocks.ui = ui;
  mocks.workspace = workspace;
  return {
    useChatsStore: () => chats,
    useChatWorkspaceStore: () => workspace,
    useSessionStore: () => session,
    useUiStateStore: () => ui,
  };
});

vi.mock('@nuxt/ui/composables/useToast', () => ({
  useToast: () => ({ add: mocks.toastAdd }),
}));

import CommandPaletteDialog from '../CommandPaletteDialog.vue';

enableAutoUnmount(afterEach);

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/library', component: { template: '<div />' } },
      { path: '/connections', component: { template: '<div />' } },
      { path: '/settings/:tab?', component: { template: '<div />' } },
      { path: '/chat/:id', name: 'chat', component: { template: '<div />' } },
      { path: '/login', component: { template: '<div />' } },
    ],
  });
}

async function mountPalette(initialPath = '/') {
  openCommandPalette();
  expect(commandPaletteOpen.value).toBe(true);
  const router = makeRouter();
  await router.push(initialPath);
  await router.isReady();
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [router] },
    slots: {
      default: () =>
        h(CommandPaletteDialog, { context: { surfaceId: 'app.command-palette' } }),
    },
    attachTo: document.body,
  });
  await vi.waitFor(() => {
    expect(document.body.querySelector('[data-command-palette]')).not.toBeNull();
    expect(document.body.querySelectorAll('[data-slot="group"]').length).toBeGreaterThan(0);
  });
  return { app, router };
}

function groupsByLabel(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const group of Array.from(document.body.querySelectorAll<HTMLElement>('[data-slot="group"]'))) {
    const label = group.querySelector('[data-slot="label"]')?.textContent?.trim() ?? '';
    const items = Array.from(group.querySelectorAll<HTMLElement>('[data-slot="item"]')).map(
      (item) => item.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    );
    out.set(label, items);
  }
  return out;
}

function itemElement(groupLabel: string, label: string): HTMLElement | null {
  for (const group of Array.from(document.body.querySelectorAll<HTMLElement>('[data-slot="group"]'))) {
    const current = group.querySelector('[data-slot="label"]')?.textContent?.trim() ?? '';
    if (current !== groupLabel) continue;
    const match = Array.from(group.querySelectorAll<HTMLElement>('[data-slot="item"]')).find(
      (item) => item.textContent?.includes(label),
    );
    if (match) return match;
  }
  return null;
}

async function clickItem(groupLabel: string, label: string): Promise<void> {
  const item = itemElement(groupLabel, label);
  expect(item, `item ${groupLabel}/${label}`).not.toBeNull();
  item!.click();
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  closeOverlay();
  closeCommandPalette();
  document.body.innerHTML = '';
  mocks.session.isAdmin = true;
  mocks.session.authenticated = true;
  mocks.session.error = null;
  mocks.session.authStatus = {
    mode: 'multi',
    has_accounts: true,
    user_count: 2,
    login_required: true,
    auto_login: false,
    setup_allowed: false,
    authenticated: true,
    step_up_required: false,
  };
  mocks.session.account = {
    id: 'a1',
    username: 'owner',
    is_admin: true,
    active: true,
    has_password: true,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
  mocks.session.logout.mockResolvedValue(true);
  mocks.ui.openWindows = [] as WindowRecord[];
  mocks.workspace.activeChatId = 'c1';
  mocks.chats.filterChats.mockReset();
  mocks.chats.filterChats.mockImplementation((text: string) => {
    const needle = text.trim().toLowerCase();
    if (!needle) return mocks.chats.chats;
    return mocks.chats.chats.filter((chat: any) =>
      [chat.id, chat.name].join(' ').toLowerCase().includes(needle),
    );
  });
  mocks.chats.get.mockClear();
  mocks.chats.searchGlobalChats.mockReset();
  mocks.chats.searchGlobalChats.mockResolvedValue([]);
});

function typeQuery(text: string): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>('[data-command-palette] input');
  expect(input).not.toBeNull();
  input!.value = text;
  input!.dispatchEvent(new Event('input', { bubbles: true }));
  return input!;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function searchHit(chatId: string, rowId: string, text: string, turnOrdinal = 3) {
  return {
    chat_id: chatId,
    row: {
      author: 'Mara',
      created_at: 1,
      id: rowId,
      member_id: '',
      meta: {},
      origin: '',
      parent: '',
      position: 1,
      revision: 1,
      role: 'assistant',
      text,
      turn_ordinal: turnOrdinal,
      updated_at: 1,
    },
  };
}

describe('CommandPaletteDialog registry-derived groups', () => {
  it('renders destinations, settings tabs, chats, and actions from the registries', async () => {
    await mountPalette();
    const groups = groupsByLabel();
    expect(Array.from(groups.keys())).toEqual(['Pages', 'Settings', 'Chats', 'Actions']);
    expect(groups.get('Pages')).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Chats'),
        expect.stringContaining('Library'),
        expect.stringContaining('Connections'),
        expect.stringContaining('Settings'),
      ]),
    );
    const settingsItems = groups.get('Settings') ?? [];
    for (const label of [
      'Scroll',
      'Compression',
      'Regex',
      'Shared',
      'Account',
      'Admin',
      'Debug',
      'About',
    ]) {
      expect(settingsItems.some((text) => text.startsWith(label))).toBe(true);
    }
    const chatItems = groups.get('Chats') ?? [];
    expect(chatItems.some((text) => text.includes('Ember Tavern'))).toBe(true);
    expect(chatItems.some((text) => text.includes('Quiet Harbor'))).toBe(true);
    const actionItems = groups.get('Actions') ?? [];
    expect(actionItems.some((text) => text.includes('New chat'))).toBe(true);
    expect(actionItems.some((text) => text.includes('Help & shortcuts'))).toBe(true);
    expect(actionItems.some((text) => text.includes('Activity'))).toBe(true);
    expect(actionItems.some((text) => text.includes('Restore windows'))).toBe(true);
    expect(actionItems.some((text) => text.includes('Sign out'))).toBe(true);
    // The palette never lists itself as an action; sign-in is only for anonymous.
    expect(actionItems.some((text) => text.includes('Command palette'))).toBe(false);
    expect(actionItems.some((text) => text.includes('Sign in'))).toBe(false);
  });

  it('hides the admin settings tab from non-admins', async () => {
    mocks.session.isAdmin = false;
    await mountPalette();
    const settings = groupsByLabel().get('Settings') ?? [];
    expect(settings.some((text) => text.startsWith('Admin'))).toBe(false);
    expect(settings.some((text) => text.startsWith('About'))).toBe(true);
    expect(settings.some((text) => text.startsWith('Account'))).toBe(true);
  });

  it('hides Sign out when only a sole passwordless auto-login account exists', async () => {
    mocks.session.authStatus = {
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: false,
      auto_login: true,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
    };
    mocks.session.account = {
      id: 'a1',
      username: 'local',
      is_admin: true,
      active: true,
      has_password: false,
      created_at: 1,
      updated_at: 1,
      revision: 1,
    };
    await mountPalette();
    const actions = groupsByLabel().get('Actions') ?? [];
    expect(actions.some((text) => text.includes('Sign out'))).toBe(false);
    expect(actions.some((text) => text.includes('New chat'))).toBe(true);
  });
});

describe('CommandPaletteDialog selection', () => {
  it('navigates to destinations, settings tabs, and chats and closes the palette', async () => {
    const { router } = await mountPalette();
    await clickItem('Pages', 'Library');
    expect(commandPaletteOpen.value).toBe(false);
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/library');
    });

    await mountPalette();
    await clickItem('Settings', 'Regex');
    expect(commandPaletteOpen.value).toBe(false);
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/settings/regex');
    });

    await mountPalette();
    await clickItem('Chats', 'Ember Tavern');
    expect(commandPaletteOpen.value).toBe(false);
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/chat/c1');
    });
  });

  it('filters chats locally by name/id through the chats store and opens the chat route', async () => {
    const { router } = await mountPalette();
    const input = document.body.querySelector<HTMLInputElement>(
      '[data-command-palette] input',
    );
    expect(input).not.toBeNull();
    input!.value = 'Quiet';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => {
      const chats = groupsByLabel().get('Chats') ?? [];
      expect(chats.some((text) => text.includes('Quiet Harbor'))).toBe(true);
      expect(chats.some((text) => text.includes('Ember Tavern'))).toBe(false);
    });
    expect(mocks.chats.filterChats).toHaveBeenCalledWith('Quiet');

    await clickItem('Chats', 'Quiet Harbor');
    expect(commandPaletteOpen.value).toBe(false);
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/chat/c2');
    });
  });

  it('runs actions through the shared openers for overlays and sign-out', async () => {
    await mountPalette();
    await clickItem('Actions', 'New chat');
    expect(commandPaletteOpen.value).toBe(false);
    expect(overlayState.value?.surfaceId).toBe('chats.new');

    await mountPalette();
    await clickItem('Actions', 'Activity');
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity' },
    });

    await mountPalette();
    await clickItem('Actions', 'Help & shortcuts');
    expect(overlayState.value?.surfaceId).toBe('app.shortcuts');

    await mountPalette();
    await clickItem('Actions', 'Sign out');
    expect(commandPaletteOpen.value).toBe(false);
    expect(mocks.session.logout).toHaveBeenCalledTimes(1);
  });

  it('opens activity with the active chat context only on the chat route', async () => {
    const chatPalette = await mountPalette('/chat/c1');
    mocks.workspace.activeChatId = 'c1';
    await clickItem('Actions', 'Activity');
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity', chatId: 'c1' },
    });
    closeOverlay();
    chatPalette.app.unmount();
    document.body.innerHTML = '';

    closeCommandPalette();
    const noChatPalette = await mountPalette('/chat/c2');
    mocks.workspace.activeChatId = null;
    await clickItem('Actions', 'Activity');
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity' },
    });
    noChatPalette.app.unmount();
  });

  it('enables Restore windows only when open window records exist and opens the dialog', async () => {
    mocks.ui.openWindows = [
      {
        surface: 'chat.party',
        instanceKey: 'chat:c1',
        host: 'window',
        context: { chat: 'c1' },
        open: true,
      },
    ];
    await mountPalette();
    await clickItem('Actions', 'Restore windows');
    expect(overlayState.value).toEqual({
      surfaceId: 'app.restore-windows',
      context: { surfaceId: 'app.restore-windows' },
    });
  });
});

describe('CommandPaletteDialog profile-wide chat search', () => {
  it('adds a Chat matches group from the chats store and navigates to the hit turn', async () => {
    mocks.chats.searchGlobalChats.mockResolvedValue([
      {
        ...searchHit('c2', 'r7', 'Fog drifted over the quiet harbor.', 7),
        snippet: [
          { text: 'Fog', match: true },
          { text: ' drifted over the quiet harbor.', match: false },
        ],
      },
    ]);
    const { router } = await mountPalette();
    typeQuery('fog');
    await vi.waitFor(
      () => {
        const matches = groupsByLabel().get('Chat matches') ?? [];
        expect(matches.length).toBeGreaterThan(0);
      },
      { timeout: 2000 },
    );
    expect(mocks.chats.searchGlobalChats).toHaveBeenCalledWith('fog', 10);
    const matches = groupsByLabel().get('Chat matches') ?? [];
    expect(matches[0]).toContain('Quiet Harbor');
    expect(matches[0]).toContain('Turn 7: Fog drifted over the quiet harbor.');

    expect([...document.body.querySelectorAll('mark')].map((node) => node.textContent)).toEqual([
      'Fog',
    ]);

    await clickItem('Chat matches', 'Quiet Harbor');
    expect(commandPaletteOpen.value).toBe(false);
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/chat/c2');
      expect(router.currentRoute.value.query).toMatchObject({ turn: '7', row: 'r7' });
    });
  });

  it('clears stale results on query change so an older response cannot win', async () => {
    const first = deferred<any[]>();
    const second = deferred<any[]>();
    mocks.chats.searchGlobalChats
      .mockReset()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    await mountPalette();
    typeQuery('fo');
    await vi.waitFor(
      () => {
        expect(mocks.chats.searchGlobalChats).toHaveBeenCalledTimes(1);
      },
      { timeout: 2000 },
    );
    typeQuery('fog');
    await vi.waitFor(
      () => {
        expect(mocks.chats.searchGlobalChats).toHaveBeenCalledTimes(2);
      },
      { timeout: 2000 },
    );

    first.resolve([searchHit('c1', 'r1', 'Obsolete match text', 2)]);
    await flushPromises();
    await nextTick();
    expect(groupsByLabel().get('Chat matches')).toBeUndefined();

    second.resolve([searchHit('c2', 'r2', 'Fresh match text', 4)]);
    await flushPromises();
    await vi.waitFor(() => {
      const matches = groupsByLabel().get('Chat matches') ?? [];
      expect(matches.some((text) => text.includes('Fresh match text'))).toBe(true);
    });
  });

  it('drops results that arrive after the palette closes', async () => {
    const pending = deferred<any[]>();
    mocks.chats.searchGlobalChats.mockReset().mockImplementationOnce(() => pending.promise);
    await mountPalette();
    typeQuery('fog');
    await vi.waitFor(
      () => {
        expect(mocks.chats.searchGlobalChats).toHaveBeenCalledTimes(1);
      },
      { timeout: 2000 },
    );
    closeCommandPalette();
    await nextTick();
    pending.resolve([searchHit('c2', 'r7', 'Late fog result', 7)]);
    await flushPromises();

    openCommandPalette();
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-command-palette]')).not.toBeNull();
      expect(document.body.querySelectorAll('[data-slot="group"]').length).toBeGreaterThan(0);
    });
    expect(groupsByLabel().get('Chat matches')).toBeUndefined();
  });

  it('closes when Escape is pressed in the palette search input', async () => {
    await mountPalette();
    const input = document.body.querySelector(
      '[data-command-palette] input',
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    const bubbled = vi.fn();
    document.body.addEventListener('keydown', bubbled);
    try {
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      input!.dispatchEvent(escape);
      await nextTick();
      expect(escape.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
      expect(commandPaletteOpen.value).toBe(false);
    } finally {
      document.body.removeEventListener('keydown', bubbled);
    }
  });

  it('closes on the legacy Esc alias and stops propagation', async () => {
    await mountPalette();
    const input = document.body.querySelector(
      '[data-command-palette] input',
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    const bubbled = vi.fn();
    document.body.addEventListener('keydown', bubbled);
    try {
      const alias = new KeyboardEvent('keydown', {
        key: 'Esc',
        bubbles: true,
        cancelable: true,
      });
      input!.dispatchEvent(alias);
      await nextTick();
      expect(alias.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
      expect(commandPaletteOpen.value).toBe(false);
    } finally {
      document.body.removeEventListener('keydown', bubbled);
    }
  });

  it('ignores modified, already-prevented, and unrelated keys without swallowing them', async () => {
    await mountPalette();
    const input = document.body.querySelector(
      '[data-command-palette] input',
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    const bubbled = vi.fn();
    document.body.addEventListener('keydown', bubbled);
    try {
      for (const init of [
        { key: 'Escape', ctrlKey: true },
        { key: 'Escape', metaKey: true },
        { key: 'Escape', altKey: true },
        { key: 'Escape', shiftKey: true },
      ]) {
        const modified = new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        input!.dispatchEvent(modified);
        await nextTick();
        expect(modified.defaultPrevented).toBe(false);
        expect(commandPaletteOpen.value).toBe(true);
      }

      const prevented = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      prevented.preventDefault();
      input!.dispatchEvent(prevented);
      await nextTick();
      expect(prevented.defaultPrevented).toBe(true);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(commandPaletteOpen.value).toBe(true);

      const unrelated = new KeyboardEvent('keydown', {
        key: 'a',
        bubbles: true,
        cancelable: true,
      });
      input!.dispatchEvent(unrelated);
      await nextTick();
      expect(unrelated.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(2);
      expect(commandPaletteOpen.value).toBe(true);
    } finally {
      document.body.removeEventListener('keydown', bubbled);
    }
  });

  it('ignores IME composition Escape events in the palette search input', async () => {
    await mountPalette();
    const input = document.body.querySelector(
      '[data-command-palette] input',
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();

    const composing = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    input!.dispatchEvent(composing);
    await nextTick();
    expect(composing.defaultPrevented).toBe(false);
    expect(commandPaletteOpen.value).toBe(true);

    const legacy = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    input!.dispatchEvent(legacy);
    await nextTick();
    expect(legacy.defaultPrevented).toBe(false);
    expect(commandPaletteOpen.value).toBe(true);

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    input!.dispatchEvent(escape);
    await nextTick();
    expect(escape.defaultPrevented).toBe(true);
    expect(commandPaletteOpen.value).toBe(false);
  });
});
