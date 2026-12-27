// @vitest-environment happy-dom
// ConnectionsView container: page chrome + route tab registry + full-pane tab
// content region. Config tabs (Defaults/Global Queue/Images) mount their
// ConfigFormShell directly as the sole child of the tab-content region (same
// body wrapper contract as SettingsView) so the form body scrolls at the
// container edge and the footer Save spans the pane; no split pane is nested
// inside form tabs. Connections tab keeps its own master-detail workspace.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';

const mocks = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  replace: null as any,
}));

vi.mock('vue-router', async () => {
  const { defineComponent, h: createElement, reactive } = await import('vue');
  const route = reactive({
    name: 'connections',
    path: '/connections',
    params: {} as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  mocks.route = route;
  mocks.push = push;
  const replace = vi.fn(async () => undefined);
  mocks.replace = replace;
  return {
    RouterLink: defineComponent({
      setup: (_props, { slots }) => () => createElement('span', slots.default?.({ href: '#' })),
    }),
    useRoute: () => route,
    useRouter: () => ({ currentRoute: { value: route }, push, replace }),
  };
});

vi.mock('@/sync', async () =>
  (await import('../../composables/__tests__/profile-test-utils')).createProfileSyncModule(),
);

vi.mock('@/components/connections/ConnectionsTab.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  return {
    default: defineComponent({
      name: 'ConnectionsTabStub',
      props: { narrow: { type: Boolean, default: undefined } },
      setup(props) {
        return () =>
          createElement('div', {
            'data-connections-tab-stub': 'connections',
            'data-connections-tab-stub-narrow':
              props.narrow === undefined ? '' : String(props.narrow),
          });
      },
    }),
  };
});

import ConnectionsView from '../ConnectionsView.vue';
import {
  makeConfig,
  makeDefaults,
  makeEffective,
  profileHarness,
  resetProfileHarness,
  settleProfile,
} from '../../composables/__tests__/profile-test-utils';

enableAutoUnmount(afterEach);

const CONFIG_TABS = [
  {
    tab: 'defaults',
    saveLabel: 'Save defaults',
    hook: '[data-role-default="chat"]',
  },
  {
    tab: 'global-queue',
    saveLabel: 'Save queue settings',
    hook: '[data-profile-input="generation.adaptive.enabled"]',
  },
  {
    tab: 'images',
    saveLabel: 'Save image defaults',
    hook: '[data-profile-input="image.cfg"]',
  },
] as const;

function resetRoute(
  params: Record<string, unknown> = {},
  query: Record<string, unknown> = {},
): void {
  mocks.route.name = 'connections';
  mocks.route.path = '/connections';
  mocks.route.params = params;
  mocks.route.query = query;
  mocks.push.mockReset();
  mocks.push.mockResolvedValue(undefined);
}

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  return mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(ConnectionsView) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
  await flushPromises();
  await settleProfile();
}

function tabLabels(wrapper: ReturnType<typeof mountView>): string[] {
  return wrapper.findAll('[role="tab"]').map((tab) => tab.text().trim());
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetProfileHarness();
  profileHarness.connectionsList.mockResolvedValue([]);
  profileHarness.configGet.mockResolvedValue(makeConfig({}, 1));
  profileHarness.effectiveGet.mockResolvedValue(makeEffective({}));
  profileHarness.defaultsGet.mockResolvedValue(makeDefaults());
  resetRoute();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ConnectionsView container', () => {
  it('renders page chrome, route tabs, and the Connections workspace in the single tab-content region', async () => {
    const wrapper = mountView();
    await settle();

    expect(wrapper.find('[data-view="connections"]').exists()).toBe(true);
    expect(wrapper.find('[data-connections-page-body]').exists()).toBe(true);

    const labels = tabLabels(wrapper);
    expect(labels).toEqual(['Connections', 'Defaults', 'Global Queue', 'Images']);

    const region = wrapper.find('[data-connections-tab-content]');
    expect(region.exists()).toBe(true);
    expect(region.attributes('data-connections-tab')).toBe('connections');
    // The tab-content region is the body region and directly holds the active
    // tab (no sibling pane or extra wrapper).
    const body = wrapper.find('[data-connections-page-body]');
    expect(body.element.children).toHaveLength(1);
    expect(body.element.firstElementChild).toBe(region.element);
    expect(
      wrapper.find('[data-connections-tab-content] > [data-connections-tab-stub="connections"]').exists(),
    ).toBe(true);
  });

  it('mounts each config tab form as the sole direct child of the full-pane tab region with one footer Save', async () => {
    for (const { tab, saveLabel, hook } of CONFIG_TABS) {
      resetRoute({ tab });
      const wrapper = mountView();
      await settle();

      const region = wrapper.find('[data-connections-tab-content]');
      expect(region.exists(), tab).toBe(true);
      expect(region.attributes('data-connections-tab'), tab).toBe(tab);
      // No split pane/second pane inside a config tab: the shared form shell
      // is the region's only child, so body scroll and footer span the pane.
      expect(wrapper.findComponent(SplitPaneLayout).exists(), tab).toBe(false);
      expect(region.element.children, tab).toHaveLength(1);

      const form = wrapper.find(`[data-connections-tab-content] > [data-profile-form="${tab}"]`);
      expect(form.exists(), tab).toBe(true);
      expect(region.element.firstElementChild, tab).toBe(form.element);
      expect(form.find('[data-profile-body]').exists(), tab).toBe(true);
      expect(form.find(hook).exists(), tab).toBe(true);

      const footer = form.find(':scope > [data-container-footer]');
      expect(footer.exists(), tab).toBe(true);
      const save = footer.find('[data-footer-save]');
      expect(save.exists(), tab).toBe(true);
      expect(save.text(), tab).toContain(saveLabel);
      expect(save.attributes('data-dirty'), tab).toBe('false');
      expect(form.findAll('[data-footer-save]'), tab).toHaveLength(1);
      // Footer stays outside the scrolling body region.
      expect(form.find('[data-profile-body] [data-footer-save]').exists(), tab).toBe(false);

      wrapper.unmount();
    }
  });

  it('navigates tabs by route name preserving the query, swaps the active tab, and falls back for unknown tabs', async () => {
    resetRoute({}, { q: 'needle', sort: 'name' });
    const wrapper = mountView();
    await settle();

    await wrapper.findComponent(UTabs).vm.$emit('update:modelValue', 'defaults');
    await settle();

    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith({
      name: 'connections',
      params: { tab: 'defaults' },
      query: { q: 'needle', sort: 'name' },
    });

    mocks.route.params = { tab: 'defaults' };
    await settle();
    expect(wrapper.find('[data-connections-tab-content]').attributes('data-connections-tab')).toBe(
      'defaults',
    );
    expect(wrapper.find('[data-profile-form="defaults"]').exists()).toBe(true);
    expect(wrapper.find('[data-connections-tab-stub="connections"]').exists()).toBe(false);

    // Re-selecting the active tab is a no-op; unknown ids never navigate.
    await wrapper.findComponent(UTabs).vm.$emit('update:modelValue', 'defaults');
    await wrapper.findComponent(UTabs).vm.$emit('update:modelValue', 'bogus');
    await settle();
    expect(mocks.push).toHaveBeenCalledTimes(1);
    wrapper.unmount();

    resetRoute({ tab: 'unknown' });
    const unknownWrapper = mountView();
    await settle();
    expect(
      unknownWrapper.find('[data-connections-tab-content]').attributes('data-connections-tab'),
    ).toBe('connections');
    expect(unknownWrapper.find('[data-connections-tab-stub="connections"]').exists()).toBe(true);
  });

  it('opens the section of the field a link names, once', async () => {
    mocks.route.params = { tab: 'defaults' };
    mocks.route.query = { field: 'prompting.scene.cot_instruction' };
    const app = mountView();
    await settleProfile();
    const field = app.find('[data-profile-field="prompting.scene.cot_instruction"]');
    expect(field.element.closest('[data-form-section]')?.getAttribute('data-open')).toBe('true');
    await vi.waitFor(() => expect(field.element.contains(document.activeElement)).toBe(true));
    expect(mocks.replace).toHaveBeenCalledWith({ params: { tab: 'defaults' }, query: {} });
    mocks.route.query = {};
  });
});
