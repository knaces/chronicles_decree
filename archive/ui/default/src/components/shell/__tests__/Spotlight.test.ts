// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';

const h = vi.hoisted(() => ({
  push: null as ReturnType<typeof vi.fn> | null,
}));

vi.mock('vue-router', () => {
  const route = reactive({
    name: 'landing',
    path: '/',
    fullPath: '/',
    params: {} as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  h.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ push }),
  };
});

vi.mock('@/stores', () => {
  const chats = { sortedChats: [] };
  const jobs = { toggleDock: vi.fn() };
  const session = {
    isAdmin: false,
    authMode: 'single',
    authStatus: {
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: false,
      auto_login: true,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
    },
    account: null,
  };
  const ui = reactive({
    layout: { leftRailOpen: true, rightRailOpen: true },
    toggleRail: vi.fn(async () => undefined),
  });
  return {
    useChatsStore: () => chats,
    useJobsStore: () => jobs,
    useSessionStore: () => session,
    useUiStateStore: () => ui,
  };
});

vi.mock('@/surfaces', () => ({
  openPageWindow: vi.fn(),
  openSurfaceWindow: vi.fn(),
  restoreWindows: vi.fn(),
  windowSurfaces: () => [],
}));

vi.mock('@/composables/useAppTheme', () => ({
  useAppTheme: () => ({ toggle: vi.fn() }),
}));

vi.mock('@/composables/useLogout', () => ({
  useLogout: () => ({ logout: vi.fn() }),
}));

vi.mock('@/app/auth-modes', () => ({
  logoutAvailable: () => false,
}));

vi.mock('@/app/settings-overlay', () => ({
  openSettingsOverlay: vi.fn(),
}));

vi.mock('@/components/shell/navigation', () => {
  const destinations = [
    { id: 'home', label: 'Home', description: 'Landing', keywords: 'home', to: '/' },
    { id: 'library', label: 'Library', description: 'Library', keywords: 'library', to: '/library/universes' },
    { id: 'new-chat', label: 'New chat', description: 'Start a new chat', keywords: 'new', to: { path: '/', query: { new: '1' } } },
  ];
  return {
    NAV_DESTINATIONS: destinations,
    PRIMARY_DESTINATIONS: destinations.slice(1),
    navDestinationsFor: () => destinations,
    NAV_ACTIONS: [],
    settingsNavTabs: () => [],
    settingsOverlaySlug: (path: string) => {
      if (path === '/settings') return '';
      const match = /^\/settings\/([^/?#]+)/.exec(path);
      return match ? match[1] : null;
    },
  };
});

import Spotlight from '../Spotlight.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

function mountSpotlight() {
  return mount(Spotlight, {
    props: { visible: true },
    global: {
      plugins: [openVueTestPlugin],
      stubs: {
        Dialog: { template: '<div><slot /></div>' },
      },
    },
  });
}

describe('Spotlight vendor Listbox integration', () => {
  it('renders grouped results and preserves Arrow/Enter selection', async () => {
    const wrapper = mountSpotlight();
    await nextTick();
    expect(wrapper.text()).toContain('Home');
    expect(wrapper.text()).toContain('Library');
    expect(wrapper.find('[role="listbox"]').exists()).toBe(true);
    expect(wrapper.findAll('.spotlight-group').length).toBeGreaterThan(0);

    const input = wrapper.find('input');
    await input.trigger('keydown', { key: 'ArrowDown' });
    await nextTick();
    await input.trigger('keydown', { key: 'Enter' });
    expect(h.push).toHaveBeenCalledWith('/library/universes');
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });

  it('preserves Escape close', async () => {
    const wrapper = mountSpotlight();
    await nextTick();
    await wrapper.find('input').trigger('keydown', { key: 'Escape' });
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });
});
