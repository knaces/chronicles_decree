// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';

const mocks = vi.hoisted(() => ({ ui: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({
    prefs: { theme: 'system' },
    errorFor: vi.fn((..._args: unknown[]): any => null),
    setPref: vi.fn(async (_key: string, _value: unknown) => true),
  });
  ui.setPref.mockImplementation(async (key: string, value: unknown) => {
    (ui.prefs as Record<string, unknown>)[key] = value;
    return true;
  });
  mocks.ui = ui;
  return { useUiStateStore: () => ui };
});

import SettingsAppearanceTab from '../SettingsAppearanceTab.vue';

enableAutoUnmount(afterEach);

function resetMocks(): void {
  mocks.ui.prefs = { theme: 'system' };
  mocks.ui.errorFor.mockReset();
  mocks.ui.errorFor.mockReturnValue(null);
  mocks.ui.setPref.mockReset();
  mocks.ui.setPref.mockImplementation(async (key: string, value: unknown) => {
    (mocks.ui.prefs as Record<string, unknown>)[key] = value;
    return true;
  });
}

function mountTab() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SettingsAppearanceTab) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsAppearanceTab', () => {
  it('renders the theme mode select bound to uiState prefs with an immediate-apply hint and no Save footer', async () => {
    const wrapper = mountTab();
    await settle();

    expect(wrapper.find('[data-settings-appearance]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Applies immediately');
    expect(wrapper.find('[data-footer-save]').exists()).toBe(false);
    expect(wrapper.find('button[type="submit"]').exists()).toBe(false);

    const select = wrapper.findComponent(USelect) as any;
    expect(select.exists()).toBe(true);
    expect(wrapper.find('[data-appearance-theme]').exists()).toBe(true);
    expect(select.props('modelValue')).toBe('system');
    expect(
      (select.props('items') as Array<{ label: string; value: string }>).map((item) => ({
        label: item.label,
        value: item.value,
      })),
    ).toEqual([
      { label: 'System', value: 'system' },
      { label: 'Light', value: 'light' },
      { label: 'Dark', value: 'dark' },
    ]);
  });

  it('persists theme changes immediately through uiState.setPref and ignores no-op selections', async () => {
    const wrapper = mountTab();
    await settle();
    const select = wrapper.findComponent(USelect) as any;

    await select.vm.$emit('update:modelValue', 'system');
    await settle();
    expect(mocks.ui.setPref).not.toHaveBeenCalled();

    await select.vm.$emit('update:modelValue', 'dark');
    await settle();
    expect(mocks.ui.setPref).toHaveBeenCalledWith('theme', 'dark');
    expect(mocks.ui.prefs.theme).toBe('dark');
    expect(select.props('modelValue')).toBe('dark');

    await select.vm.$emit('update:modelValue', 'light');
    await settle();
    expect(mocks.ui.setPref).toHaveBeenCalledWith('theme', 'light');
    expect(mocks.ui.prefs.theme).toBe('light');
    expect(select.props('modelValue')).toBe('light');
    expect(mocks.ui.setPref).toHaveBeenCalledTimes(2);
  });

  it('shows an inline error when saving the theme pref fails and clears it on the next successful change', async () => {
    mocks.ui.setPref.mockResolvedValueOnce(false);
    mocks.ui.errorFor.mockReturnValueOnce({
      message: 'Failed to save theme preference.',
      code: 'ui_state',
      requestId: 'req-theme',
    });
    const wrapper = mountTab();
    await settle();
    const select = wrapper.findComponent(USelect) as any;

    await select.vm.$emit('update:modelValue', 'dark');
    await settle();
    expect(mocks.ui.errorFor).toHaveBeenCalledWith('ui.prefs', 'theme', 'ui');
    const alert = wrapper.find('[data-appearance-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Failed to save theme preference.');
    expect(alert.text()).toContain('Request ID: req-theme');
    expect(mocks.ui.prefs.theme).toBe('system');

    await select.vm.$emit('update:modelValue', 'light');
    await settle();
    expect(wrapper.find('[data-appearance-error]').exists()).toBe(false);
    expect(mocks.ui.prefs.theme).toBe('light');
  });
});
