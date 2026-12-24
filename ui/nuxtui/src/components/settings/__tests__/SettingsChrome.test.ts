// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import SettingsSectionCard from '../SettingsSectionCard.vue';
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

describe('SettingsSectionCard', () => {
  it('renders the standardized title heading, actions slot, and content without actions', async () => {
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(
            SettingsSectionCard,
            { title: 'Section title', 'data-section-card': '' },
            {
              actions: () => h('button', { 'data-card-action': '' }, 'Act'),
              default: () => h('p', { 'data-card-body': '' }, 'Card body'),
            },
          ),
      },
      attachTo: document.body,
    });
    await settle();

    expect(wrapper.find('[data-section-card]').exists()).toBe(true);
    const heading = wrapper.find('h2');
    expect(heading.text()).toBe('Section title');
    expect(heading.classes()).toContain('text-highlighted');
    expect(wrapper.find('[data-card-action]').text()).toBe('Act');
    expect(wrapper.find('[data-card-body]').text()).toBe('Card body');
  });

  it('applies the heading id used by aria-labelledby owners', async () => {
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(SettingsSectionCard, { title: 'Grouped', headingId: 'group-heading' }, () =>
            h('p', 'Grouped body'),
          ),
      },
      attachTo: document.body,
    });
    await settle();

    expect(wrapper.find('h2#group-heading').text()).toBe('Grouped');
    expect(wrapper.text()).toContain('Grouped body');
  });
});
