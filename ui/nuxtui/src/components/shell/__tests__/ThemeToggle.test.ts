// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import { icons } from '@/design/icons';

const mocks = vi.hoisted(() => ({
  ui: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({
    prefs: { theme: 'dark' as string },
    setPref: vi.fn(async (..._args: unknown[]) => true),
  });
  mocks.ui = ui;
  return {
    useUiStateStore: () => ui,
  };
});

import ThemeToggle from '../ThemeToggle.vue';

enableAutoUnmount(afterEach);

function mountToggle() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ThemeToggle) },
    attachTo: document.body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  mocks.ui.prefs.theme = 'dark';
});

describe('ThemeToggle', () => {
  it('reflects the current theme preference on the trigger icon', async () => {
    const app = mountToggle();
    await flushPromises();

    const trigger = app.find('[data-theme-toggle]');
    expect(trigger.exists()).toBe(true);
    expect(trigger.attributes('aria-label')).toBe('Display');
    const button = app.findComponent(UButton as never) as any;
    expect(button.props('icon')).toBe(icons.moon);

    mocks.ui.prefs.theme = 'light';
    await flushPromises();
    expect(button.props('icon')).toBe(icons.sun);

    mocks.ui.prefs.theme = 'system';
    await flushPromises();
    expect(button.props('icon')).toBe(icons.monitor);
    app.unmount();
  });

  it('offers Light/Dark/System and writes the choice through uiState.setPref', async () => {
    const app = mountToggle();
    await flushPromises();

    const menu = app.findComponent(UDropdownMenu as never) as any;
    const [group] = menu.props('items') as Array<Array<{ label?: string; onSelect?: () => void }>>;
    const items = group!.slice(1);
    expect(items.map((item) => item.label)).toEqual(['Light', 'Dark', 'System']);

    items[0]!.onSelect?.();
    items[2]!.onSelect?.();
    await flushPromises();
    expect(mocks.ui.setPref).toHaveBeenNthCalledWith(1, 'theme', 'light');
    expect(mocks.ui.setPref).toHaveBeenNthCalledWith(2, 'theme', 'system');
    app.unmount();
  });
});
