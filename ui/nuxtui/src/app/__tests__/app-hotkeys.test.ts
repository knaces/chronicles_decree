// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { closeCommandPalette, commandPaletteOpen } from '@/surfaces/openers';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import {
  getChatPanelDrawerSide,
  resetChatPanelDrawer,
} from '@/components/chat/chat-panel-drawer';

const h_state = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  replace: null as any,
  session: null as any,
  workspace: null as any,
  ui: null as any,
}));

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  return {
    ...actual,
    useRoute: () => h_state.route,
    useRouter: () => ({ currentRoute: { get value() { return h_state.route; } }, push: h_state.push, replace: h_state.replace }),
  };
});

vi.mock('@/app/boot', async () => {
  const { computed } = await import('vue');
  const boot = {
    booting: computed(() => false),
    bootError: computed(() => null),
    initAuthedStores: vi.fn(),
    retryBoot: vi.fn(async () => undefined),
    start: vi.fn(async () => undefined),
  };
  return { useAppBoot: () => boot };
});

vi.mock('@/composables/drafts', () => ({
  useUnloadGuard: vi.fn(),
}));

vi.mock('@/stores', async () => {
  const { reactive: makeReactive } = await import('vue');
  const session = makeReactive({
    supported: true,
    initialized: true,
    state: 'authenticated',
    authenticated: true,
    isAdmin: true,
    loading: false,
    error: null as unknown,
    statusError: null as unknown,
    needsSetup: false,
    stepUpRequired: false,
  });
  const workspace = makeReactive({
    activeChatId: 'c1' as string | null,
    togglePanel: vi.fn((_chatId: string, _side: 'left' | 'right') => undefined),
  });
  const ui = makeReactive({
    hydrated: true,
    prefs: { appearance: {}, customCss: '' },
    windows: [] as unknown[],
    openWindows: [] as unknown[],
  });
  const connections = makeReactive({ select: vi.fn() });
  h_state.session = session;
  h_state.workspace = workspace;
  h_state.ui = ui;
  return {
    CONNECTION_ENTITY_KINDS: ['secret', 'api', 'connection'],
    connectionNewEntityId: (kind: string) => `${kind}:__new__`,
    useSessionStore: () => session, useLogoutStore: () => ({ listenToPeers: () => undefined, forget: () => undefined, limit: 0, question: null }),
    useHealthStore: () => ({ connection: 'ok' }),
    useChatWorkspaceStore: () => workspace,
    useSoundStore: () => ({ muted: false }),
    useUiStateStore: () => ui,
    useConnectionsStore: () => connections,
  };
});

import App from '@/App.vue';

enableAutoUnmount(afterEach);

const CHILD_STUBS = {
  AppTopBar: true,
  ChatMainBar: true,
  DraftGuardHost: true,
  LoadingBar: true,
  OverlayHost: true,
  StarterDialog: true,
  SelfDialogHost: true,
  TerminalToasts: true,
  ProfileMenu: true,
  LogoutHost: true,
  StatusPopover: true,
  SurfaceHost: true,
  RouterView: true,
};

function mountApp() {
  return mount(App, {
    global: { stubs: CHILD_STUBS },
    attachTo: document.body,
  });
}

function pressKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(event);
  return event;
}

const INITIAL_VIEWPORT_WIDTH = window.innerWidth;

function setViewportWidth(width: number): void {
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
  resetChatPanelDrawer();
  setViewportWidth(1024);
  h_state.route = reactive({
    name: 'chat',
    path: '/chat/c1',
    fullPath: '/chat/c1',
    params: { id: 'c1' },
    query: {},
    meta: { layout: 'shell' },
  });
  h_state.push = vi.fn(async () => undefined);
  h_state.replace = vi.fn(async () => undefined);
  Object.assign(h_state.session, {
    supported: true,
    initialized: true,
    state: 'authenticated',
    authenticated: true,
    isAdmin: true,
    loading: false,
    error: null,
    statusError: null,
    needsSetup: false,
    stepUpRequired: false,
  });
  h_state.workspace.activeChatId = 'c1';
  h_state.workspace.togglePanel.mockClear();
  h_state.ui.openWindows = [];
  h_state.ui.windows = [];
  closeCommandPalette();
  closeOverlay();
  document.body.innerHTML = '';
});

afterEach(() => {
  resetChatPanelDrawer();
  setViewportWidth(INITIAL_VIEWPORT_WIDTH);
});

describe('App global hotkeys', () => {
  it('opens the palette, shortcuts help, and navigates to settings', async () => {
    const app = mountApp();
    await flushPromises();

    const modK = pressKey('k', { ctrlKey: true });
    expect(commandPaletteOpen.value).toBe(true);
    expect(modK.defaultPrevented).toBe(true);
    closeCommandPalette();

    const help = pressKey('?', { shiftKey: true });
    expect(overlayState.value).toEqual({
      surfaceId: 'app.shortcuts',
      context: { surfaceId: 'app.shortcuts' },
    });
    expect(help.defaultPrevented).toBe(true);
    closeOverlay();

    const settings = pressKey(',', { ctrlKey: true });
    expect(h_state.push).toHaveBeenCalledWith('/settings');
    expect(settings.defaultPrevented).toBe(true);
    app.unmount();
  });

  it('stays inert while a modal dialog is open, ignoring closed/hidden kept-mounted dialogs', async () => {
    const app = mountApp();
    await flushPromises();

    // Vendor Nuxt UI dialogs render role=dialog/data-state=open without aria-modal.
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('data-state', 'open');
    document.body.appendChild(modal);

    const modK = pressKey('k', { ctrlKey: true });
    const modComma = pressKey(',', { ctrlKey: true });
    const modLeft = pressKey('b', { ctrlKey: true });
    const modRight = pressKey('B', { ctrlKey: true, shiftKey: true });
    const modJ = pressKey('j', { ctrlKey: true });
    const help = pressKey('?', { shiftKey: true });
    expect(commandPaletteOpen.value).toBe(false);
    expect(h_state.push).not.toHaveBeenCalled();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(overlayState.value).toBeNull();
    for (const event of [modK, modComma, modLeft, modRight, modJ, help]) {
      expect(event.defaultPrevented).toBe(false);
    }

    // A kept-mounted closed slideover stays in the DOM but does not guard.
    modal.setAttribute('data-state', 'closed');
    modal.style.display = 'none';
    const updated = pressKey('k', { ctrlKey: true });
    expect(commandPaletteOpen.value).toBe(true);
    expect(updated.defaultPrevented).toBe(true);
    closeCommandPalette();

    // Display:none / visibility:hidden / hidden dialogs also do not guard; an
    // open-state dialog is still ignored while hidden.
    modal.setAttribute('data-state', 'open');
    const displayNone = pressKey('k', { ctrlKey: true });
    expect(displayNone.defaultPrevented).toBe(true);
    closeCommandPalette();

    modal.style.display = '';
    modal.style.visibility = 'hidden';
    const visibilityHidden = pressKey('k', { ctrlKey: true });
    expect(visibilityHidden.defaultPrevented).toBe(true);
    closeCommandPalette();

    modal.style.visibility = '';
    modal.hidden = true;
    expect(pressKey('?', { shiftKey: true }).defaultPrevented).toBe(true);
    closeOverlay();

    // Shortcuts resume once the modal leaves.
    modal.hidden = false;
    modal.remove();
    expect(pressKey(',', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(h_state.push).toHaveBeenCalledWith('/settings');
    app.unmount();
  });

  it('exempts panel-drawer dialogs from rail toggles only', async () => {
    const app = mountApp();
    await flushPromises();

    // The narrow chat panel drawer marks its vendor slideover root.
    const drawer = document.createElement('div');
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('data-state', 'open');
    drawer.setAttribute('data-panel-drawer', 'left');
    document.body.appendChild(drawer);

    // Non-rail shortcuts stay blocked while the drawer is open.
    const modK = pressKey('k', { ctrlKey: true });
    const help = pressKey('?', { shiftKey: true });
    const modJ = pressKey('j', { ctrlKey: true });
    expect(commandPaletteOpen.value).toBe(false);
    expect(overlayState.value).toBeNull();
    for (const event of [modK, help, modJ]) {
      expect(event.defaultPrevented).toBe(false);
    }

    // Rail toggles remain live so Mod+B / Mod+Shift+B can close the drawer.
    const left = pressKey('b', { ctrlKey: true });
    expect(left.defaultPrevented).toBe(true);
    expect(h_state.workspace.togglePanel).toHaveBeenCalledWith('c1', 'left');
    const right = pressKey('B', { ctrlKey: true, shiftKey: true });
    expect(right.defaultPrevented).toBe(true);
    expect(h_state.workspace.togglePanel).toHaveBeenCalledWith('c1', 'right');

    // Off the chat route the rail toggle remains inert.
    h_state.route.name = 'library';
    await nextTick();
    const offRoute = pressKey('b', { ctrlKey: true });
    expect(offRoute.defaultPrevented).toBe(false);
    expect(h_state.workspace.togglePanel).toHaveBeenCalledTimes(2);
    h_state.route.name = 'chat';
    await nextTick();

    // A real modal dialog (without the panel-drawer marker) blocks rail toggles too.
    drawer.removeAttribute('data-panel-drawer');
    const blocked = pressKey('b', { ctrlKey: true });
    expect(blocked.defaultPrevented).toBe(false);
    expect(h_state.workspace.togglePanel).toHaveBeenCalledTimes(2);
    drawer.remove();
    app.unmount();
  });

  it('toggles chat panels only on the chat route with an active chat', async () => {
    const app = mountApp();
    await flushPromises();

    const left = pressKey('b', { ctrlKey: true });
    expect(h_state.workspace.togglePanel).toHaveBeenCalledWith('c1', 'left');
    expect(left.defaultPrevented).toBe(true);
    expect(getChatPanelDrawerSide()).toBeNull();

    const right = pressKey('B', { ctrlKey: true, shiftKey: true });
    expect(h_state.workspace.togglePanel).toHaveBeenCalledWith('c1', 'right');
    expect(right.defaultPrevented).toBe(true);
    expect(getChatPanelDrawerSide()).toBeNull();

    h_state.workspace.togglePanel.mockClear();
    h_state.route.name = 'library';
    await nextTick();
    const offRoute = pressKey('b', { ctrlKey: true });
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(offRoute.defaultPrevented).toBe(false);

    h_state.route.name = 'chat';
    h_state.workspace.activeChatId = null;
    await nextTick();
    const noChat = pressKey('b', { ctrlKey: true });
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(noChat.defaultPrevented).toBe(false);
    app.unmount();
  });

  it('drives the ephemeral drawer below md without mutating persisted panels', async () => {
    setViewportWidth(375);
    const app = mountApp();
    await flushPromises();

    expect(getChatPanelDrawerSide()).toBeNull();
    const left = pressKey('b', { ctrlKey: true });
    expect(left.defaultPrevented).toBe(true);
    expect(getChatPanelDrawerSide()).toBe('left');
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();

    // Same shortcut closes the drawer again.
    const closeLeft = pressKey('b', { ctrlKey: true });
    expect(closeLeft.defaultPrevented).toBe(true);
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();

    // Shift variant opens the right drawer; the other side switches (single active).
    const right = pressKey('B', { ctrlKey: true, shiftKey: true });
    expect(right.defaultPrevented).toBe(true);
    expect(getChatPanelDrawerSide()).toBe('right');
    const switchLeft = pressKey('b', { ctrlKey: true });
    expect(switchLeft.defaultPrevented).toBe(true);
    expect(getChatPanelDrawerSide()).toBe('left');
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();

    // Off-route hotkeys stay inert and leave the drawer untouched.
    h_state.route.name = 'library';
    await nextTick();
    const offRoute = pressKey('b', { ctrlKey: true });
    expect(offRoute.defaultPrevented).toBe(false);
    expect(getChatPanelDrawerSide()).toBe('left');

    // Chat route without an active chat stays inert as well.
    h_state.route.name = 'chat';
    h_state.workspace.activeChatId = null;
    await nextTick();
    const noChat = pressKey('B', { ctrlKey: true, shiftKey: true });
    expect(noChat.defaultPrevented).toBe(false);
    expect(getChatPanelDrawerSide()).toBe('left');
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    app.unmount();
  });

  it('toggles the chat.activity flat overlay with the active chat context', async () => {
    const app = mountApp();
    await flushPromises();

    const open = pressKey('j', { ctrlKey: true });
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity', chatId: 'c1' },
    });
    expect(open.defaultPrevented).toBe(true);

    pressKey('j', { ctrlKey: true });
    expect(overlayState.value).toBeNull();

    h_state.workspace.activeChatId = null;
    pressKey('j', { ctrlKey: true });
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity' },
    });

    // Non-chat shell routes open the profile-scoped activity surface even when
    // the workspace still remembers a chat id.
    closeOverlay();
    h_state.route.name = 'library';
    h_state.route.path = '/library';
    await nextTick();
    h_state.workspace.activeChatId = 'c1';
    pressKey('j', { ctrlKey: true });
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity' },
    });
    expect(overlayState.value?.context?.chatId).toBeUndefined();
    app.unmount();
  });

  it('stays inert outside the authenticated shell (auth/minimal layouts)', async () => {
    h_state.route.meta = { layout: 'minimal', public: true };
    h_state.session.authenticated = false;
    const app = mountApp();
    await flushPromises();

    const modK = pressKey('k', { ctrlKey: true });
    const modJ = pressKey('j', { ctrlKey: true });
    const modB = pressKey('b', { ctrlKey: true });
    expect(commandPaletteOpen.value).toBe(false);
    expect(overlayState.value).toBeNull();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(modK.defaultPrevented).toBe(false);
    expect(modJ.defaultPrevented).toBe(false);
    expect(modB.defaultPrevented).toBe(false);
    app.unmount();
  });

  it('does not register a duplicate window Escape handler', async () => {
    overlayState.value = { surfaceId: 'app.shortcuts', context: { surfaceId: 'app.shortcuts' } };
    const app = mountApp();
    await flushPromises();

    const escape = pressKey('Escape');
    expect(escape.defaultPrevented).toBe(false);
    // The flat overlay state is only dismissed by the vendor dialog/palette
    // owners, never by an App-level Escape listener.
    expect(overlayState.value?.surfaceId).toBe('app.shortcuts');
    closeOverlay();
    app.unmount();
  });
});
