// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';

const mocks = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  gate: null as Promise<void> | null,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'settings',
    path: '/settings',
    params: {} as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  mocks.route = route;
  mocks.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ currentRoute: { value: route }, push, replace: vi.fn(async () => undefined) }),
  };
});

function stubTab(id: string) {
  return async () => {
    if (mocks.gate) await mocks.gate;
    const { defineComponent, h: createElement } = await import('vue');
    return {
      __esModule: true,
      default: defineComponent({
        name: `SettingsTabStub-${id}`,
        setup() {
          return () => createElement('div', { 'data-tab-stub': id });
        },
      }),
    };
  };
}

vi.mock('@/components/settings/SettingsNewChatsTab.vue', stubTab('new-chats'));
vi.mock('@/components/settings/SettingsPromptsTab.vue', stubTab('prompts'));
vi.mock('@/components/settings/SettingsScrollTab.vue', stubTab('scroll'));
vi.mock('@/components/settings/SettingsCompressionTab.vue', stubTab('compression'));
vi.mock('@/components/settings/SettingsRegexTab.vue', stubTab('regex'));
vi.mock('@/components/settings/SettingsSharedTab.vue', stubTab('shared'));
vi.mock('@/components/settings/SettingsAppearanceTab.vue', stubTab('appearance'));
vi.mock('@/components/settings/SettingsAccountTab.vue', stubTab('account'));
vi.mock('@/components/settings/SettingsDebugTab.vue', stubTab('debug'));
vi.mock('@/components/settings/SettingsAboutTab.vue', stubTab('about'));

import SettingsView from '../SettingsView.vue';

enableAutoUnmount(afterEach);

function resetRoute(params: Record<string, unknown> = {}, query: Record<string, unknown> = {}): void {
  mocks.route.name = 'settings';
  mocks.route.path = '/settings';
  mocks.route.params = params;
  mocks.route.query = query;
  mocks.push.mockReset();
  mocks.push.mockResolvedValue(undefined);
}

function mountView() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SettingsView) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
  await flushPromises();
}

async function waitForStub(wrapper: ReturnType<typeof mountView>, id: string): Promise<void> {
  await vi.waitFor(() => {
    expect(wrapper.find(`[data-tab-stub="${id}"]`).exists()).toBe(true);
  });
}

function tabLabels(wrapper: ReturnType<typeof mountView>): string[] {
  return wrapper.findAll('[role="tab"]').map((tab) => tab.text().trim());
}

beforeEach(() => {
  document.body.innerHTML = '';
  mocks.gate = null;
  resetRoute();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsView container', () => {
  it('renders page chrome and defaults to New chats without nested scroll', async () => {
    const wrapper = mountView();
    await settle();
    await waitForStub(wrapper, 'new-chats');

    expect(wrapper.find('[data-view="settings"]').exists()).toBe(true);
    expect(wrapper.findAll('h1').map((heading) => heading.text())).toEqual(['Settings']);
    expect(wrapper.find('[role="tablist"]').exists()).toBe(true);
    expect(wrapper.find('[data-settings-tab] [role="tablist"]').exists()).toBe(false);
    expect(wrapper.find('[data-settings-tab="new-chats"]').exists()).toBe(true);
    expect(wrapper.find('[data-settings-tab="new-chats"] [data-tab-stub="new-chats"]').exists()).toBe(
      true,
    );
    expect(wrapper.find('[data-view="settings"]').attributes('data-settings-active-tab')).toBe('new-chats');

    const labels = tabLabels(wrapper);
    expect(labels).toEqual([
      'New chats',
      'Prompts',
      'Scroll',
      'Compression',
      'Regex',
      'Shared',
      'Appearance',
      'Account',
      'Debug',
      'About',
    ]);
  });

  it.each(['unknown', 'admin'])('falls back to New chats for the tab %s', async (tab) => {
    resetRoute({ tab });
    const wrapper = mountView();
    await settle();
    await waitForStub(wrapper, 'new-chats');
    expect(wrapper.find('[data-settings-tab="new-chats"]').exists()).toBe(true);
  });

  it('navigates tabs by route name in canonical path form, dropping the query, and swaps the active stub', async () => {
    resetRoute({}, { q: 'needle', sort: 'name' });
    const wrapper = mountView();
    await settle();
    await waitForStub(wrapper, 'new-chats');

    await wrapper.findComponent(UTabs).vm.$emit('update:modelValue', 'debug');
    await settle();

    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith({
      name: 'settings',
      params: { tab: 'debug' },
    });

    mocks.route.params = { tab: 'debug' };
    await settle();
    await waitForStub(wrapper, 'debug');
    expect(wrapper.find('[data-settings-tab="debug"]').exists()).toBe(true);
    expect(wrapper.find('[data-tab-stub="new-chats"]').exists()).toBe(false);

    const debugTab = wrapper.findAll('[role="tab"]').find((tab) => tab.text().trim() === 'Debug');
    expect(debugTab).toBeDefined();
    await debugTab!.trigger('keydown', { key: 'Enter' });
    await settle();
    // Re-selecting the active tab is a no-op (no duplicate navigation).
    expect(mocks.push).toHaveBeenCalledTimes(1);
  });

  it('resolves the initial tab from ?tab= when no path param is present and falls back for unknown query tabs', async () => {
    // Deliberately not 'about': the skeleton test below gates that lazy
    // loader, and resolving it here first would cache the stub.
    resetRoute({}, { tab: 'debug' });
    const queryWrapper = mountView();
    await settle();
    await waitForStub(queryWrapper, 'debug');
    expect(queryWrapper.find('[data-settings-tab="debug"]').exists()).toBe(true);
    expect(queryWrapper.find('[data-view="settings"]').attributes('data-settings-active-tab')).toBe('debug');
    queryWrapper.unmount();

    resetRoute({}, { tab: 'bogus' });
    const fallbackWrapper = mountView();
    await settle();
    await waitForStub(fallbackWrapper, 'new-chats');
    expect(fallbackWrapper.find('[data-settings-tab="new-chats"]').exists()).toBe(true);
    fallbackWrapper.unmount();

    // A canonical path param wins over a stale query tab.
    resetRoute({ tab: 'compression' }, { tab: 'debug' });
    const paramWrapper = mountView();
    await settle();
    await waitForStub(paramWrapper, 'compression');
    expect(paramWrapper.find('[data-settings-tab="compression"]').exists()).toBe(true);
  });

  it('shows a skeleton status region while a lazy tab loads, then swaps in the tab', async () => {
    let release: () => void = () => undefined;
    mocks.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    resetRoute({ tab: 'about' });
    const wrapper = mountView();
    try {
      await settle();
      const loading = wrapper.find('[data-settings-tab-loading]');
      expect(loading.exists()).toBe(true);
      expect(loading.attributes('role')).toBe('status');
      expect(loading.attributes('aria-busy')).toBe('true');
      expect(loading.attributes('aria-label')).toBe('Loading settings');
      expect(loading.text()).toContain('Loading settings...');
      // USkeleton geometry (each vendor skeleton is a busy status atom).
      expect(loading.findAll('[aria-busy="true"]').length).toBeGreaterThanOrEqual(4);
      expect(wrapper.find('[data-tab-stub="about"]').exists()).toBe(false);
      expect(wrapper.find('[data-settings-tab="about"]').exists()).toBe(true);
    } finally {
      release();
      mocks.gate = null;
    }
    await waitForStub(wrapper, 'about');
    expect(wrapper.find('[data-settings-tab-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-tab-stub="about"]').exists()).toBe(true);
  });
});
