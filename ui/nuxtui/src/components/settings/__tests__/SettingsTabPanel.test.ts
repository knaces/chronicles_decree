// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import SettingsTabPanel from '../SettingsTabPanel.vue';

enableAutoUnmount(afterEach);

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

describe('SettingsTabPanel', () => {
  it('renders the slot in the single scroll region and falls through data hooks', async () => {
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(SettingsTabPanel, { 'data-settings-tab-body': 'test' }, () =>
            h('p', { 'data-panel-child': '' }, 'Body content'),
          ),
      },
      attachTo: document.body,
    });
    await settle();

    const panel = wrapper.find('[data-settings-tab-body="test"]');
    expect(panel.exists()).toBe(true);
    expect(panel.classes()).toContain('overflow-y-auto');
    expect(panel.classes()).toContain('p-3');
    expect(panel.find('[data-panel-child]').text()).toBe('Body content');
    expect(wrapper.findAll('[class~="overflow-y-auto"]')).toHaveLength(1);
  });

  it('drops the standard padding when padded is false', async () => {
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(SettingsTabPanel, { 'data-settings-tab-body': 'bare', padded: false }, () =>
            h('p', 'Bare'),
          ),
      },
      attachTo: document.body,
    });
    await settle();

    const panel = wrapper.find('[data-settings-tab-body="bare"]');
    expect(panel.exists()).toBe(true);
    expect(panel.classes()).toContain('overflow-y-auto');
    expect(panel.classes()).not.toContain('p-3');
    expect(panel.classes()).not.toContain('sm:p-4');
  });
});
