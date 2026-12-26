// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { DEFAULT_APPEARANCE } from '@/shared/appearance';

const mocks = vi.hoisted(() => ({
  ui: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({
    prefs: { theme: 'dark', look: 'dusk', appearance: {} as object },
    setPref: vi.fn(async (..._args: unknown[]) => true),
    patchValue: vi.fn(async (..._args: unknown[]) => true),
    errorFor: () => null,
  });
  mocks.ui = ui;
  return {
    useUiStateStore: () => ui,
  };
});

import ThemeToggle from '../ThemeToggle.vue';

enableAutoUnmount(afterEach);

function mountToggle(props = {}) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ThemeToggle, props) },
    attachTo: document.body,
    global: { stubs: { RouterLink: true } },
  });
}

async function openMenu(props = {}): Promise<HTMLElement> {
  const app = mountToggle(props);
  await flushPromises();
  await app.find('[data-theme-toggle]').trigger('click');
  await flushPromises();
  return document.querySelector<HTMLElement>('[data-display-menu]')!;
}

function press(root: HTMLElement, group: string, label: string): void {
  const button = [...root.querySelectorAll<HTMLElement>(`${group} button`)].find(
    (item) => item.textContent?.trim() === label,
  );
  button!.click();
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  mocks.ui.prefs.theme = 'dark';
  mocks.ui.prefs.look = 'dusk';
  mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE };
});

describe('ThemeToggle', () => {
  it('reflects the current theme preference on the trigger icon', async () => {
    const app = mountToggle();
    await flushPromises();

    expect(app.find('[data-theme-toggle]').attributes('aria-label')).toBe('Display');
    const button = app.findComponent(UButton as never) as any;
    expect(button.props('icon')).toBe(icons.moon);

    mocks.ui.prefs.theme = 'light';
    await flushPromises();
    expect(button.props('icon')).toBe(icons.sun);

    mocks.ui.prefs.theme = 'system';
    await flushPromises();
    expect(button.props('icon')).toBe(icons.monitor);
  });

  it('writes theme and look, and nothing when the chosen one is pressed again', async () => {
    const menu = await openMenu();
    press(menu, '[data-themes]', 'Light');
    press(menu, '[data-looks]', 'Velvet');
    press(menu, '[data-themes]', 'Dark');
    await flushPromises();
    expect(mocks.ui.setPref.mock.calls).toEqual([
      ['theme', 'light'],
      ['look', 'velvet'],
    ]);
  });

  it('changes one size at a time and offers a reset only for a changed one', async () => {
    mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE, chatSize: 20 };
    const menu = await openMenu();
    expect(menu.querySelectorAll('[data-size-reset]')).toHaveLength(1);
    menu.querySelector<HTMLElement>('[data-chat-size] [data-size-reset]')!.click();
    await flushPromises();
    expect(mocks.ui.patchValue).toHaveBeenCalledWith('ui.prefs', 'appearance', 'ui', {
      chatSize: 16,
    });
  });

  it('offers the message width only in a chat', async () => {
    expect((await openMenu({ readingWidth: true })).querySelector('[data-reading-widths]')).not.toBeNull();
  });

  it('leaves the message width out elsewhere', async () => {
    expect((await openMenu()).querySelector('[data-reading-widths]')).toBeNull();
  });
});
