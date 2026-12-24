// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import AppTopBar from '../AppTopBar.vue';
import type { TopBarMenuItem, TopBarNavItem } from '../types';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

const navItems: TopBarNavItem[] = [
  { id: 'chats', label: 'Chats', path: '/', active: false },
  { id: 'library', label: 'Library', path: '/library', active: true },
  { id: 'connections', label: 'Connections', path: '/connections', active: false },
  { id: 'settings', label: 'Settings', path: '/settings', active: false },
];
const mobileMenuItems: TopBarMenuItem[] = navItems.map((item) => ({
  label: item.label,
  to: item.path,
  active: item.active,
  ...(item.active ? ({ 'aria-current': 'page' as const } satisfies TopBarMenuItem) : {}),
}));

// Brand/nav links render through RouterLink, so mounts need a real router.
async function memoryRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: navItems.map((item) => ({
      path: item.path,
      component: { template: '<div />' },
    })),
  });
  await router.push('/');
  await router.isReady();
  return router;
}

describe('AppTopBar', () => {
  it('renders brand as a non-menu link button, inline md+ nav with active highlight, one below-md hamburger, and theme/status/profile right cluster', async () => {
    const wrapper = mountInApp(AppTopBar, {
      props: { brandTo: '/', navItems, mobileMenuItems },
      plugins: [await memoryRouter()],
      slots: {
        theme: () => h('button', { 'data-test-theme': '' }, 'Theme'),
        status: () => h('button', { 'data-test-status': '' }, 'Status'),
        profile: () => h('button', { 'data-test-profile': '' }, 'Profile'),
        chat: () => h('div', { 'data-test-chat': '' }, 'Chat'),
      },
    });
    await wrapper.vm.$nextTick();

    const brand = wrapper.find('[data-app-top-bar-brand]');
    expect(brand.exists()).toBe(true);
    expect(brand.text()).toContain('Chronicles Decree');
    expect(brand.find('.sr-only').text()).toBe('Chronicles Decree');
    expect(brand.findAll('.sm\\:inline').length).toBeGreaterThan(0);
    expect(brand.find('.sm\\:hidden').exists()).toBe(true);

    // Brand is a link button with visible affordance, never a menu trigger.
    const brandLink = brand.find('[data-app-top-bar-brand-link]');
    expect(brandLink.exists()).toBe(true);
    expect(brandLink.attributes('href')).toBe('/');
    expect(brandLink.attributes('aria-haspopup')).toBeUndefined();
    expect(brand.find('[aria-haspopup]').exists()).toBe(false);
    expect(
      wrapper.findAll('button[aria-label*="Global menu"], a[aria-label*="Global menu"]'),
    ).toHaveLength(0);

    // Inline destination nav links with exactly one active route.
    const links = wrapper.findAll('[data-app-nav-item]');
    expect(links.map((link) => link.text().trim())).toEqual([
      'Chats',
      'Library',
      'Connections',
      'Settings',
    ]);
    expect(links.map((link) => link.attributes('href'))).toEqual([
      '/',
      '/library',
      '/connections',
      '/settings',
    ]);
    const active = links.filter((link) => link.attributes('aria-current') === 'page');
    expect(active).toHaveLength(1);
    expect(active[0]!.text()).toContain('Library');

    // Exactly one hamburger toggling the same destinations.
    const toggle = wrapper.findAll('[data-app-nav-toggle]');
    expect(toggle).toHaveLength(1);
    expect(toggle[0]!.attributes('aria-label')).toBe('Menu');
    const menu = wrapper.findComponent(UDropdownMenu as never) as any;
    expect(menu.exists()).toBe(true);
    expect(menu.props('items')).toEqual(mobileMenuItems);
    // Mobile dropdown carries the same active destination as the inline nav.
    const mobileActive = (menu.props('items') as TopBarMenuItem[]).filter((item) => item.active);
    expect(mobileActive).toHaveLength(1);
    expect(mobileActive[0]!.label).toBe('Library');
    expect(mobileActive[0]!['aria-current']).toBe('page');

    const chat = wrapper.find('[data-app-top-bar-chat]');
    expect(chat.find('[data-test-chat]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test-chat]')).toHaveLength(1);
    const right = wrapper.find('[data-app-top-bar-right]');
    expect(right.find('[data-test-theme]').exists()).toBe(true);
    expect(right.find('[data-test-status]').exists()).toBe(true);
    expect(right.find('[data-test-profile]').exists()).toBe(true);
    const html = right.html();
    const order = ['data-test-theme', 'data-test-status', 'data-test-profile'].map((name) =>
      html.indexOf(name),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('renders a non-interactive brand span and no nav when no brand/nav items are provided', async () => {
    const wrapper = mountInApp(AppTopBar, {
      plugins: [await memoryRouter()],
      slots: { status: () => h('div', { 'data-test-status': '' }) },
    });
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll('header[data-app-top-bar]')).toHaveLength(1);
    expect(wrapper.find('[data-app-top-bar-chat]').exists()).toBe(false);

    const brand = wrapper.find('[data-app-top-bar-brand]');
    expect(brand.find('button').exists()).toBe(false);
    expect(brand.find('a').exists()).toBe(false);
    expect(brand.text()).toContain('Chronicles Decree');
    expect(wrapper.findAll('[data-app-nav-item]')).toHaveLength(0);
    expect(wrapper.findAll('[data-app-nav-toggle]')).toHaveLength(0);
  });

  it('accepts custom brand and menu slots replacing the default nav', async () => {
    const wrapper = mountInApp(AppTopBar, {
      props: { brandTo: '/', navItems, mobileMenuItems },
      plugins: [await memoryRouter()],
      slots: {
        brand: () => h('span', { 'data-test-brand': '' }, 'Custom Brand'),
        menu: () => h('button', { 'data-test-menu': '' }, 'Menu'),
        status: () => h('div', { 'data-test-status': '' }),
      },
    });
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-test-brand]').text()).toBe('Custom Brand');
    expect(wrapper.find('[data-test-menu]').exists()).toBe(true);
    expect(wrapper.findAll('[data-app-nav-item]')).toHaveLength(0);
    expect(wrapper.find('[data-app-top-bar-right] [data-test-status]').exists()).toBe(true);
  });
});
