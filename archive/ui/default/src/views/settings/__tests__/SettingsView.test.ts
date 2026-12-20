// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import SettingsView from '@/views/settings/SettingsView.vue';
import { registerSettingsDraft } from '@/composables/useSettingsDraftGuard';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  replace: null as any,
  leaveGuard: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'settings',
    path: '/settings/unknown',
    params: { tab: 'unknown' } as Record<string, string>,
    query: {} as Record<string, unknown>,
    meta: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  const replace = vi.fn(async () => undefined);
  h.route = route;
  h.push = push;
  h.replace = replace;
  return {
    useRoute: () => route,
    useRouter: () => ({ push, replace }),
    onBeforeRouteLeave: (guard: unknown) => {
      h.leaveGuard = guard;
    },
    RouterLink: {
      name: 'RouterLink',
      props: { to: { type: [String, Object], default: '' } },
      template: '<a><slot /></a>',
    },
  };
});

vi.mock('@/stores', () => {
  const state = new Map<string, unknown>();
  const ui = {
    rowMap: {},
    getSurfaceState: (surfaceId: string, scope?: string) =>
      state.get(`surface|${surfaceId}|${scope ?? 'ui'}`),
    getEditorState: (surfaceId: string, scope?: string) =>
      state.get(`editor|${surfaceId}|${scope ?? 'ui'}`),
    setSurfaceState: vi.fn(async (surfaceId: string, scope: string, value: unknown) => {
      state.set(`surface|${surfaceId}|${scope}`, value);
      return true;
    }),
    recordEditorState: vi.fn(async (surfaceId: string, value: unknown, scope = 'ui') => {
      state.set(`editor|${surfaceId}|${scope}`, value);
      return true;
    }),
  };
  return {
    useSessionStore: () => ({ isAdmin: false }),
    useUiStateStore: () => ui,
  };
});

vi.mock('@/composables/useMediaQuery', async () => {
  const { ref: vueRef } = await import('vue');
  const narrow = vueRef(false);
  return { useMediaQuery: () => narrow };
});

vi.mock('@/components/settings/SettingsGuardDialog.vue', () => ({
  default: {
    name: 'SettingsGuardDialog',
    props: {
      visible: { type: Boolean, default: false },
      summaries: { type: Array, default: () => [] },
      actionLabel: { type: String, default: '' },
      busy: { type: Boolean, default: false },
      error: { type: String, default: null },
    },
    emits: ['save', 'discard', 'stay'],
    template:
      '<div v-if="visible" data-testid="settings-guard">{{ summaries.map((entry) => entry.label).join(", ") }}<button data-testid="guard-discard" @click="$emit(\'discard\')">discard</button></div>',
  },
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.route.name = 'settings';
  h.route.path = '/settings/unknown';
  h.route.params = { tab: 'unknown' };
  h.leaveGuard = null;
});

function mountSettings() {
  return mount(SettingsView, {
    global: { plugins: [openVueTestPlugin] },
  });
}

describe('SettingsView close affordance and dirty guard', () => {
  it('closes cleanly to the app from the persistent close button', async () => {
    const wrapper = mountSettings();
    await flushPromises();
    const close = wrapper.find('button[aria-label="Close settings"]');
    expect(close.exists()).toBe(true);
    expect(wrapper.find('main').exists()).toBe(true);
    await close.trigger('click');
    expect(h.push).toHaveBeenCalledWith('/');
    expect(wrapper.find('[data-testid="settings-guard"]').exists()).toBe(false);
  });

  it('holds close and route leave behind the guard, then discards and continues', async () => {
    const dirty = ref(true);
    let discarded = 0;
    const unregister = registerSettingsDraft({
      id: 'settings-view-test',
      label: 'Test draft',
      dirty: () => dirty.value,
      discard: () => {
        discarded += 1;
        dirty.value = false;
      },
    });
    try {
      const wrapper = mountSettings();
      await flushPromises();

      await wrapper.find('button[aria-label="Close settings"]').trigger('click');
      expect(h.push).not.toHaveBeenCalled();
      const guard = wrapper.find('[data-testid="settings-guard"]');
      expect(guard.exists()).toBe(true);
      expect(guard.text()).toContain('Test draft');

      await wrapper.find('[data-testid="guard-discard"]').trigger('click');
      await nextTick();
      expect(discarded).toBe(1);
      expect(h.push).toHaveBeenCalledWith('/');
      expect(wrapper.find('[data-testid="settings-guard"]').exists()).toBe(false);

      // Route leave path also consults the shared dirty registry.
      expect(typeof h.leaveGuard).toBe('function');
      dirty.value = true;
      const result = h.leaveGuard({ fullPath: '/chat/c1' });
      expect(result).toBe(false);
      await nextTick();
      expect(wrapper.find('[data-testid="settings-guard"]').exists()).toBe(true);
      await wrapper.find('[data-testid="guard-discard"]').trigger('click');
      await flushPromises();
      expect(h.push).toHaveBeenCalledWith('/chat/c1');
    } finally {
      unregister();
    }
  });
});

describe('SettingsView vendor navigation and overlay shell', () => {
  it('renders the grouped settings navigation with vendor PanelMenu', async () => {
    h.route.params = { tab: 'defaults' };
    h.route.path = '/settings/defaults';
    const wrapper = mount(SettingsView, { global: { plugins: [openVueTestPlugin] } });
    await flushPromises();
    const nav = wrapper.find('[aria-label="Settings sections"]');
    expect(nav.exists()).toBe(true);
    for (const label of ['Behavior', 'Generation', 'Data', 'Info']) {
      expect(nav.text()).toContain(label);
    }
    expect(nav.text()).not.toContain('Admin');
    expect(nav.text()).toContain('Defaults');
    expect(nav.text()).toContain('Compression');
    expect(nav.text()).toContain('Scroll');
    expect(nav.text()).not.toContain('Chat & Appearance');
    expect(nav.text()).not.toContain('Connections');
    expect(wrapper.find('h1').text()).toBe('Defaults');
  });

  it('redirects unknown settings tabs to the defaults route', async () => {
    mountSettings();
    await flushPromises();
    expect(h.replace).toHaveBeenCalledWith('/settings/defaults');
  });

  it('opens overlay mode without navigating routes and emits close when clean', async () => {
    h.route.params = { tab: 'unknown' };
    const wrapper = mount(SettingsView, {
      props: { overlay: true, initialTab: 'scroll' },
      global: { plugins: [openVueTestPlugin] },
    });
    await flushPromises();
    expect(wrapper.find('h1').text()).toBe('Scroll');
    expect(h.replace).not.toHaveBeenCalled();
    await wrapper.find('button[aria-label="Close settings"]').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(h.push).not.toHaveBeenCalled();
  });

  it('defaults the overlay to the Defaults page and navigates tabs locally', async () => {
    h.route.params = { tab: 'unknown' };
    const wrapper = mount(SettingsView, {
      props: { overlay: true },
      global: { plugins: [openVueTestPlugin] },
    });
    await flushPromises();
    expect(wrapper.find('h1').text()).toBe('Defaults');
    const link = wrapper
      .findAll('a')
      .find((anchor) => anchor.text().trim() === 'Scroll');
    expect(link).toBeDefined();
    await link?.trigger('click');
    await flushPromises();
    expect(wrapper.find('h1').text()).toBe('Scroll');
    expect(h.push).not.toHaveBeenCalled();
  });

  it('keeps the dirty guard on overlay close and emits close after discard', async () => {
    const dirty = ref(true);
    const unregister = registerSettingsDraft({
      id: 'settings-overlay-test',
      label: 'Overlay draft',
      dirty: () => dirty.value,
      discard: () => {
        dirty.value = false;
      },
    });
    try {
      h.route.params = { tab: 'defaults' };
      const wrapper = mount(SettingsView, {
        props: { overlay: true, initialTab: 'defaults' },
        global: { plugins: [openVueTestPlugin] },
      });
      await flushPromises();
      await wrapper.find('button[aria-label="Close settings"]').trigger('click');
      expect(wrapper.emitted('close')).toBeUndefined();
      expect(wrapper.find('[data-testid="settings-guard"]').exists()).toBe(true);
      await wrapper.find('[data-testid="guard-discard"]').trigger('click');
      await flushPromises();
      expect(wrapper.emitted('close')).toHaveLength(1);
    } finally {
      unregister();
    }
  });
});
