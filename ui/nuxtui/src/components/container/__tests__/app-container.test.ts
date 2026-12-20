// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import AppContainer from '../AppContainer.vue';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

describe('AppContainer', () => {
  it('renders header actions, tabs, body, and footer in order', async () => {
    const wrapper = mountInApp(AppContainer, {
      props: {
        variant: 'page',
        title: 'Records',
        tabs: [
          { id: 'alpha', label: 'Alpha' },
          { id: 'beta', label: 'Beta' },
        ],
        activeTab: 'alpha',
      },
      slots: {
        actions: () => 'New',
        body: () => 'Body content',
        footer: () => h('div', { 'data-test-footer': '' }, 'Footer content'),
      },
    });
    await wrapper.vm.$nextTick();

    const root = wrapper.find('[data-app-container]');
    expect(root.element.getAttribute('data-variant')).toBe('page');
    expect(wrapper.find('[data-container-header] h1').text()).toBe('Records');
    expect(wrapper.find('[data-container-tabs]').exists()).toBe(true);
    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['Alpha', 'Beta']);
    expect(wrapper.find('[data-container-body]').text()).toContain('Body content');

    const children = Array.from(root.element.children);
    const headerIndex = children.findIndex((el) => el.hasAttribute('data-container-header'));
    const tabsIndex = children.findIndex((el) => el.hasAttribute('data-container-tabs'));
    const bodyIndex = children.findIndex((el) => el.hasAttribute('data-container-body'));
    const footerIndex = children.findIndex((el) => el.textContent?.includes('Footer content'));
    expect(headerIndex).toBeGreaterThanOrEqual(0);
    expect(headerIndex).toBeLessThan(tabsIndex);
    expect(tabsIndex).toBeLessThan(bodyIndex);
    expect(bodyIndex).toBeLessThan(footerIndex);

    // Header action slot lives inside the header, not the body.
    expect(wrapper.find('[data-container-header]').text()).toContain('New');
  });

  it('applies per-variant header chrome and forwards close/back/popout emits', async () => {
    const panel = mountInApp(AppContainer, {
      props: { variant: 'panel', title: 'Panel' },
    });
    await panel.vm.$nextTick();
    expect(panel.find('button[aria-label="Pop out"]').exists()).toBe(true);
    expect(panel.find('button[aria-label="Close"]').exists()).toBe(true);
    expect(panel.find('button[aria-label="Back"]').exists()).toBe(false);
    await panel.find('button[aria-label="Pop out"]').trigger('click');
    await panel.find('button[aria-label="Close"]').trigger('click');
    expect(panel.emitted('popout')).toHaveLength(1);
    expect(panel.emitted('close')).toHaveLength(1);

    const page = mountInApp(AppContainer, {
      props: { variant: 'page', title: 'Page', back: true, split: true },
      slots: { body: () => 'Split body' },
    });
    await page.vm.$nextTick();
    expect(page.find('button[aria-label="Close"]').exists()).toBe(false);
    expect(page.find('button[aria-label="Pop out"]').exists()).toBe(false);
    expect(page.find('[data-container-body]').attributes('data-container-body')).toBe('split');
    await page.find('button[aria-label="Back"]').trigger('click');
    expect(page.emitted('back')).toHaveLength(1);
  });

  it('maps heading levels by variant: page/window top-level h1, panel h2, dialog decorative', async () => {
    const windowShell = mountInApp(AppContainer, {
      props: { variant: 'window', title: 'Cast', closable: true },
    });
    await windowShell.vm.$nextTick();
    expect(windowShell.find('[data-container-header] h1').text()).toBe('Cast');
    expect(windowShell.find('[data-container-header] h2').exists()).toBe(false);

    const panelShell = mountInApp(AppContainer, {
      props: { variant: 'panel', title: 'Scene' },
    });
    await panelShell.vm.$nextTick();
    expect(panelShell.find('[data-container-header] h2').text()).toBe('Scene');
    expect(panelShell.find('[data-container-header] h1').exists()).toBe(false);

    const dialogShell = mountInApp(AppContainer, {
      props: { variant: 'dialog', title: 'Rename' },
    });
    await dialogShell.vm.$nextTick();
    const title = dialogShell.find('[data-container-header] [data-container-title]');
    expect(title.element.tagName).toBe('SPAN');
    expect(title.attributes('aria-hidden')).toBe('true');
    expect(title.text()).toBe('Rename');
    expect(dialogShell.find('[data-container-header] h1, [data-container-header] h2').exists()).toBe(false);
  });

  it('keeps all container tabs in a labelled scroll region that emits the selected tab', async () => {
    const manyTabs = Array.from({ length: 8 }, (_value, index) => ({
      id: `tab-${index}`,
      label: `Tab ${index}`,
    }));
    const wrapper = mountInApp(AppContainer, {
      props: { title: 'Tabs', tabs: manyTabs, activeTab: 'tab-0' },
    });
    await wrapper.vm.$nextTick();

    const region = wrapper.find('[data-container-tabs]');
    expect(region.attributes('role')).toBe('region');
    expect(region.attributes('aria-label')).toBe('Tabs');
    expect(region.attributes('tabindex')).toBe('0');
    expect(region.classes()).toContain('overflow-x-auto');
    expect(region.find('[role="tablist"]').exists()).toBe(true);
    const tabs = region.findAll('[role="tab"]');
    expect(tabs).toHaveLength(8);
    expect(tabs.map((tab) => tab.text().trim())).toEqual(
      manyTabs.map((tab) => tab.label),
    );
    await tabs[7]!.trigger('mousedown', { ctrlKey: false, button: 0 });
    expect(wrapper.emitted('update:activeTab')?.[0]).toEqual(['tab-7']);
  });

  it('emits the selected tab id from ContainerTabs', async () => {
    const wrapper = mountInApp(AppContainer, {
      props: {
        title: 'Tabs',
        tabs: [
          { id: 'one', label: 'One' },
          { id: 'two', label: 'Two' },
        ],
        activeTab: 'one',
      },
    });
    await wrapper.vm.$nextTick();
    const tabs = wrapper.findAll('[role="tab"]');
    expect(tabs).toHaveLength(2);
    await tabs[1]!.trigger('mousedown', { ctrlKey: false, button: 0 });
    expect(wrapper.emitted('update:activeTab')?.[0]).toEqual(['two']);
  });
});
