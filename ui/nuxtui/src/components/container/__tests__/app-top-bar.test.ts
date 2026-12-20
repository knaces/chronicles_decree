// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import AppTopBar from '../AppTopBar.vue';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

describe('AppTopBar', () => {
  it('makes the app-name brand the single Global Dropdown Menu trigger with 44px touch target and accessible label', async () => {
    const wrapper = mountInApp(AppTopBar, {
      props: { menuItems: [{ label: 'Settings' }] },
      slots: {
        status: () => h('button', { 'data-test-status': '' }, 'Status'),
        profile: () => h('button', { 'data-test-profile': '' }, 'Profile'),
        chat: () => h('div', { 'data-test-chat': '' }, 'Chat'),
      },
    });
    await wrapper.vm.$nextTick();

    const bar = wrapper.find('[data-app-top-bar]');
    expect(bar.exists()).toBe(true);
    const brand = wrapper.find('[data-app-top-bar-brand]');
    expect(brand.exists()).toBe(true);
    expect(brand.text()).toContain('Chronicles Decree');
    expect(brand.find('.sr-only').text()).toBe('Chronicles Decree');
    expect(brand.find('[aria-hidden="true"]').exists()).toBe(true);
    expect(brand.findAll('.sm\\:inline').length).toBeGreaterThan(0);
    expect(brand.find('.sm\\:hidden').exists()).toBe(true);

    const trigger = brand.find('button');
    expect(trigger.exists()).toBe(true);
    expect(trigger.attributes('aria-label')).toContain('Chronicles Decree');
    expect(trigger.attributes('aria-label')).toContain('Global menu');
    expect(trigger.classes()).toContain('min-h-11');
    expect(trigger.classes()).toContain('min-w-11');
    // No duplicate icon-only menu trigger outside the brand.
    expect(wrapper.findAll('button[aria-label*="Global menu"]')).toHaveLength(1);

    const menu = wrapper.findComponent(UDropdownMenu as never) as any;
    expect(menu.exists()).toBe(true);
    expect(menu.props('items')).toEqual([{ label: 'Settings' }]);

    expect(wrapper.find('[data-app-top-bar-chat] [data-test-chat]').exists()).toBe(true);
    const right = wrapper.find('[data-app-top-bar-right]');
    expect(right.find('[data-test-status]').exists()).toBe(true);
    expect(right.find('[data-test-profile]').exists()).toBe(true);
  });

  it('renders a non-interactive brand span when no menu items are provided', async () => {
    const wrapper = mountInApp(AppTopBar, {
      slots: { status: () => h('div', { 'data-test-status': '' }) },
    });
    await wrapper.vm.$nextTick();

    const brand = wrapper.find('[data-app-top-bar-brand]');
    expect(brand.find('button').exists()).toBe(false);
    expect(brand.text()).toContain('Chronicles Decree');
  });

  it('accepts a custom brand slot while keeping the menu and right cluster slots', async () => {
    const wrapper = mountInApp(AppTopBar, {
      slots: {
        brand: () => h('span', { 'data-test-brand': '' }, 'Custom Brand'),
        menu: () => h('button', { 'data-test-menu': '' }, 'Menu'),
        status: () => h('div', { 'data-test-status': '' }),
      },
    });
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-test-brand]').text()).toBe('Custom Brand');
    expect(wrapper.find('[data-test-menu]').exists()).toBe(true);
    expect(wrapper.find('[data-app-top-bar-right] [data-test-status]').exists()).toBe(true);
  });
});
