// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import ShellLayout from '@/app/ShellLayout.vue';
import AppHeader from '@/components/shell/AppHeader.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  ui: null as any,
  chat: null as any,
  chats: null as any,
  jobs: null as any,
  session: null as any,
  tour: null as any,
  route: null as any,
  narrow: null as any,
  compact: null as any,
  theme: null as any,
  push: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'chat',
    path: '/chat/c1',
    params: { id: 'c1' } as Record<string, string>,
    query: {} as Record<string, unknown>,
    meta: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  h.route = route;
  h.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ push, replace: vi.fn(async () => undefined) }),
    RouterLink: {
      name: 'RouterLink',
      props: { to: { type: [String, Object], default: '' } },
      template: '<a><slot /></a>',
    },
  };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({
    layout: { leftRailOpen: true, rightRailOpen: true },
    openWindows: [] as { host: string }[],
    toggleRail: vi.fn(async () => undefined),
    setPref: vi.fn(async () => true),
  });
  const chat = reactive({
    activeChatId: 'c1' as string | null,
    chat: { name: 'The Tavern' } as { name: string } | null,
    openChat: vi.fn(async () => null),
    closeChat: vi.fn(),
  });
  const chats = {
    get: (id: string) => (id === 'c1' ? { name: 'The Tavern' } : undefined),
  };
  const jobs = { toggleDock: vi.fn() };
  const session = reactive({
    displayName: 'Ada Lovelace',
    isAdmin: false,
    logout: vi.fn(async () => true),
  });
  const tour = reactive({
    active: false,
    dismiss: vi.fn(async () => true),
    start: vi.fn(),
  });
  h.ui = ui;
  h.chat = chat;
  h.chats = chats;
  h.jobs = jobs;
  h.session = session;
  h.tour = tour;
  return {
    useUiStateStore: () => ui,
    useChatStore: () => chat,
    useChatsStore: () => chats,
    useJobsStore: () => jobs,
    useSessionStore: () => session,
    useTourStore: () => tour,
  };
});

vi.mock('@/surfaces', async () => {
  const { ref } = await import('vue');
  const overlayState = ref(null);
  const closeOverlay = vi.fn(() => {
    overlayState.value = null;
  });
  return { overlayState, closeOverlay, restoreWindows: vi.fn() };
});

vi.mock('@/composables/useMediaQuery', async () => {
  const { ref } = await import('vue');
  const narrow = ref(false);
  const compact = ref(false);
  h.narrow = narrow;
  h.compact = compact;
  return {
    useMediaQuery: (query: string) => (query === '(max-width: 900px)' ? narrow : compact),
  };
});

vi.mock('@/composables/useHotkeys', () => ({
  useHotkeys: vi.fn(),
}));

vi.mock('@/composables/useAppTheme', async () => {
  const { computed, ref } = await import('vue');
  const mode = ref<'light' | 'dark'>('light');
  const toggle = vi.fn();
  const api = {
    mode,
    isDark: computed(() => mode.value === 'dark'),
    toggle,
    setMode: vi.fn(),
  };
  h.theme = api;
  return { useAppTheme: () => api };
});

vi.mock('@/composables/useLogout', async () => {
  const { ref } = await import('vue');
  const logout = vi.fn(async () => true);
  return { useLogout: () => ({ logout, loggingOut: ref(false) }) };
});

vi.mock('@/components/shell/GlobalMenu.vue', () => ({
  default: { name: 'GlobalMenu', template: '<div />' },
}));
vi.mock('@/components/shell/ChatHeaderMenu.vue', () => ({
  default: { name: 'ChatHeaderMenu', template: '<div />' },
}));
vi.mock('@/components/shell/RailPanel.vue', () => ({
  default: { name: 'RailPanel', template: '<div />' },
}));
vi.mock('@/components/shell/OverlayHost.vue', () => ({
  default: { name: 'OverlayHost', template: '<div />' },
}));
vi.mock('@/components/shell/Spotlight.vue', () => ({
  default: { name: 'Spotlight', template: '<div />' },
}));
vi.mock('@/components/shell/ShortcutHelp.vue', () => ({
  default: {
    name: 'ShortcutHelp',
    emits: ['update:visible', 'replay-tour'],
    template: '<div />',
  },
}));
vi.mock('@/components/shell/TourOverlay.vue', () => ({
  default: { name: 'TourOverlay', template: '<div />' },
}));
vi.mock('@/components/jobs/JobDock.vue', () => ({
  default: { name: 'JobDock', template: '<div />' },
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.ui.layout.leftRailOpen = true;
  h.ui.layout.rightRailOpen = true;
  h.ui.openWindows.splice(0);
  h.chat.activeChatId = 'c1';
  h.chat.chat = { name: 'The Tavern' };
  h.tour.active = false;
  h.narrow.value = false;
  h.compact.value = false;
  h.route.name = 'chat';
  h.route.path = '/chat/c1';
  h.route.params = { id: 'c1' };
  h.route.query = {};
  h.theme.mode.value = 'light';
});

function mountShell(
  overrides: {
    leftRailOpen?: boolean;
    rightRailOpen?: boolean;
    narrow?: boolean;
    routeName?: string;
    routePath?: string;
  } = {},
) {
  h.ui.layout.leftRailOpen = overrides.leftRailOpen ?? true;
  h.ui.layout.rightRailOpen = overrides.rightRailOpen ?? true;
  h.narrow.value = overrides.narrow ?? false;
  h.route.name = overrides.routeName ?? 'chat';
  h.route.path = overrides.routePath ?? '/chat/c1';
  h.route.params = h.route.name === 'chat' ? { id: 'c1' } : {};
  return mount(ShellLayout, {
    slots: { default: '<p>Main content</p>' },
    global: {
      plugins: [openVueTestPlugin],
      stubs: {
        AppHeader: true,
        Drawer: true,
      },
    },
  });
}

function mountHeader(
  props: Partial<{
    showRailToggles: boolean;
    narrow: boolean;
    compact: boolean;
    leftOpen: boolean;
    rightOpen: boolean;
  }> = {},
) {
  h.route.name = 'settings';
  h.route.path = '/settings/defaults';
  h.route.params = {};
  h.compact.value = props.compact ?? props.narrow ?? false;
  return mount(AppHeader, {
    props: {
      showRailToggles: true,
      narrow: false,
      leftOpen: true,
      rightOpen: false,
      ...props,
    },
    global: { plugins: [openVueTestPlugin] },
  });
}

describe('ShellLayout landmarks and skip links', () => {
  it('renders the main landmark and ordered skip links for docked rails', () => {
    const wrapper = mountShell();
    const skipLinks = wrapper.findAll('a[href^="#app-"]');
    expect(skipLinks.map((link) => link.attributes('href'))).toEqual([
      '#app-main',
      '#app-rail-left',
      '#app-rail-right',
    ]);
    expect(skipLinks.map((link) => link.text())).toEqual([
      'Skip to main content',
      'Skip to left rail',
      'Skip to right rail',
    ]);
    const main = wrapper.find('main#app-main');
    expect(main.exists()).toBe(true);
    expect(main.attributes('tabindex')).toBe('-1');
    expect(main.text()).toContain('Main content');
    const left = wrapper.find('aside#app-rail-left');
    expect(left.exists()).toBe(true);
    expect(left.attributes('aria-label')).toBe('Left rail');
    const right = wrapper.find('aside#app-rail-right');
    expect(right.exists()).toBe(true);
    expect(right.attributes('aria-label')).toBe('Right rail');
  });

  it('omits rail landmarks and skip links when rails are closed, narrow, or off-chat', async () => {
    const wrapper = mountShell({ leftRailOpen: false, rightRailOpen: true });
    expect(wrapper.find('aside[aria-label="Left rail"]').exists()).toBe(false);
    expect(wrapper.find('a[href="#app-rail-left"]').exists()).toBe(false);
    expect(wrapper.find('aside[aria-label="Right rail"]').exists()).toBe(true);
    expect(wrapper.find('a[href="#app-rail-right"]').exists()).toBe(true);
    expect(wrapper.find('main#app-main').exists()).toBe(true);

    h.narrow.value = true;
    await nextTick();
    expect(wrapper.find('aside[aria-label="Right rail"]').exists()).toBe(false);
    expect(wrapper.find('a[href="#app-rail-right"]').exists()).toBe(false);
    expect(wrapper.find('main#app-main').exists()).toBe(true);

    h.narrow.value = false;
    await nextTick();
    expect(wrapper.find('aside[aria-label="Right rail"]').exists()).toBe(true);

    h.route.name = 'settings';
    h.route.path = '/settings/defaults';
    await nextTick();
    expect(wrapper.find('aside[aria-label="Right rail"]').exists()).toBe(false);
    expect(wrapper.find('a[href="#app-rail-right"]').exists()).toBe(false);
    expect(wrapper.find('main#app-main').exists()).toBe(true);
  });
});

describe('ShellLayout tour wiring', () => {
  it('mounts the tour overlay and replays from shortcut help on tour routes', async () => {
    const wrapper = mountShell({ routeName: 'chat', routePath: '/chat/c1' });
    expect(wrapper.findComponent({ name: 'TourOverlay' }).exists()).toBe(true);
    wrapper.findComponent({ name: 'ShortcutHelp' }).vm.$emit('replay-tour');
    await nextTick();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.tour.start).toHaveBeenCalledTimes(1);
  });

  it('replays from shortcut help after navigating to landing when out of scope', async () => {
    const wrapper = mountShell({ routeName: 'settings', routePath: '/settings/defaults' });
    wrapper.findComponent({ name: 'ShortcutHelp' }).vm.$emit('replay-tour');
    await nextTick();
    expect(h.push).toHaveBeenCalledWith('/');
    expect(h.tour.start).toHaveBeenCalledTimes(1);
  });
});

describe('AppHeader accessible control names', () => {
  it('names icon-only controls and emits rail, spotlight, and theme actions', async () => {
    const wrapper = mountHeader({ showRailToggles: true, narrow: false, leftOpen: true, rightOpen: false });
    const links = wrapper.findAll('a');
    expect(links.some((link) => link.text() === 'Chronicles Decree')).toBe(true);

    const spotlight = wrapper.find('button[aria-label^="Spotlight ("]');
    expect(spotlight.exists()).toBe(true);
    expect(spotlight.attributes('aria-label')).toMatch(/^Spotlight \(.+\)$/);
    await spotlight.trigger('click');
    expect(wrapper.emitted('open-spotlight')).toHaveLength(1);

    const left = wrapper.find('button[aria-label="Toggle left rail"]');
    expect(left.exists()).toBe(true);
    expect(left.attributes('aria-pressed')).toBe('true');
    await left.trigger('click');

    const right = wrapper.find('button[aria-label="Toggle right rail"]');
    expect(right.exists()).toBe(true);
    expect(right.attributes('aria-pressed')).toBe('false');
    await right.trigger('click');
    expect(wrapper.emitted('toggle-rail')).toEqual([['left'], ['right']]);

    const theme = wrapper.find('button[aria-label="Toggle light or dark theme"]');
    expect(theme.exists()).toBe(true);
    await theme.trigger('click');
    expect(h.theme.toggle).toHaveBeenCalledTimes(1);

    const user = wrapper.find('button[aria-label="User menu"]');
    expect(user.exists()).toBe(true);
    expect(user.text()).toContain('Ada Lovelace');
  });

  it('labels narrow rail toggles as open or close panels with pressed state', async () => {
    const wrapper = mountHeader({
      showRailToggles: true,
      narrow: true,
      leftOpen: false,
      rightOpen: true,
    });
    const left = wrapper.find('button[aria-label="Open left panel"]');
    expect(left.exists()).toBe(true);
    expect(left.attributes('aria-pressed')).toBe('false');
    const right = wrapper.find('button[aria-label="Close right panel"]');
    expect(right.exists()).toBe(true);
    expect(right.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('button[aria-label="Toggle left rail"]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label="Toggle right rail"]').exists()).toBe(false);
    await right.trigger('click');
    expect(wrapper.emitted('toggle-rail')).toEqual([['right']]);
  });

  it('renders primary destinations from the registry above the header breakpoint and collapses to the global menu on compact', async () => {
    const wide = mountHeader({ narrow: false, compact: false });
    const wideLabels = wide.findAll('a').map((link) => link.text());
    for (const label of [
      'Chats',
      'Universes',
      'Characters',
      'Lorebooks',
      'Promptbook',
      'Connections',
      'Quick replies',
      'Settings',
    ]) {
      expect(wideLabels).toContain(label);
    }
    expect(wideLabels).not.toContain('New chat');
    const wideNewChat = wide.find('button[aria-label="New chat"]');
    expect(wideNewChat.exists()).toBe(true);
    expect(wideNewChat.text()).toContain('New chat');
    await wideNewChat.trigger('click');
    expect(h.push).toHaveBeenCalledWith({ path: '/', query: { new: '1' } });
    expect(wide.findComponent({ name: 'GlobalMenu' }).exists()).toBe(false);
    wide.unmount();

    const narrow = mountHeader({ narrow: true });
    expect(narrow.findComponent({ name: 'GlobalMenu' }).exists()).toBe(true);
    const narrowLabels = narrow.findAll('a').map((link) => link.text());
    expect(narrowLabels).not.toContain('Universes');
    expect(narrowLabels).not.toContain('Connections');
    expect(narrowLabels).not.toContain('Quick replies');
    expect(narrow.find('button[aria-label="New chat"]').exists()).toBe(true);
    narrow.unmount();
  });

  it('uses the header compact breakpoint independently of the rail narrow prop', async () => {
    const compactWide = mountHeader({ narrow: false, compact: true });
    expect(compactWide.findComponent({ name: 'GlobalMenu' }).exists()).toBe(true);
    const compactLabels = compactWide.findAll('a').map((link) => link.text());
    expect(compactLabels).not.toContain('Universes');
    const compactNewChat = compactWide.find('button[aria-label="New chat"]');
    expect(compactNewChat.exists()).toBe(true);
    expect(compactNewChat.text()).toBe('');
    expect(compactNewChat.classes()).toContain('p-button-rounded');
    // Rail toggles stay tied to the narrow rail breakpoint only.
    expect(compactWide.find('button[aria-label="Toggle left rail"]').exists()).toBe(true);
    expect(compactWide.find('button[aria-label="Open left panel"]').exists()).toBe(false);
    compactWide.unmount();

    const wideNarrow = mountHeader({ narrow: true, compact: false });
    expect(wideNarrow.findComponent({ name: 'GlobalMenu' }).exists()).toBe(false);
    const wideLabels = wideNarrow.findAll('a').map((link) => link.text());
    expect(wideLabels).toContain('Settings');
    expect(wideLabels).toContain('Quick replies');
    wideNarrow.unmount();
  });

  it('hides rail toggles when the header is not on a rail-enabled route', () => {
    const wrapper = mountHeader({ showRailToggles: false });
    for (const label of [
      'Toggle left rail',
      'Toggle right rail',
      'Open left panel',
      'Open right panel',
      'Close left panel',
      'Close right panel',
    ]) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(false);
    }
    expect(wrapper.find('button[aria-label^="Spotlight ("]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label="Toggle light or dark theme"]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label="User menu"]').exists()).toBe(true);
  });
});
