// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import ConnectionsView from '@/views/ConnectionsView.vue';
import QuickRepliesView from '@/views/QuickRepliesView.vue';
import ProfileView from '@/views/ProfileView.vue';
import AccountView from '@/views/AccountView.vue';
import UsersView from '@/views/UsersView.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  push: null as ReturnType<typeof vi.fn> | null,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'profile',
    path: '/profile',
    fullPath: '/profile',
    params: {} as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  h.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ push, replace: vi.fn(async () => undefined) }),
    onBeforeRouteLeave: vi.fn(),
  };
});

vi.mock('@/views/settings/pages/ConnectionsPage.vue', () => ({
  default: { name: 'ConnectionsPage', template: '<div data-testid="connections-page">Connections content</div>' },
}));
vi.mock('@/views/settings/pages/QuickRepliesPage.vue', () => ({
  default: { name: 'QuickRepliesPage', template: '<div data-testid="quick-replies-page">Quick replies content</div>' },
}));
vi.mock('@/views/settings/pages/ProfilePage.vue', () => ({
  default: { name: 'ProfilePage', template: '<div data-testid="profile-page">Profile content</div>' },
}));
vi.mock('@/views/settings/pages/AccountPage.vue', () => ({
  default: { name: 'AccountPage', template: '<div data-testid="account-page">Account content</div>' },
}));
vi.mock('@/views/settings/pages/UsersPage.vue', () => ({
  default: { name: 'UsersPage', template: '<div data-testid="users-page">Users content</div>' },
}));
vi.mock('@/components/settings/SettingsGuardDialog.vue', () => ({
  default: { name: 'SettingsGuardDialog', template: '<div />' },
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
});

const cases = [
  { component: ConnectionsView, title: 'Connections', child: 'connections-page' },
  { component: QuickRepliesView, title: 'Quick replies', child: 'quick-replies-page' },
  { component: ProfileView, title: 'Profile', child: 'profile-page' },
  { component: AccountView, title: 'Account', child: 'account-page' },
  { component: UsersView, title: 'Users', child: 'users-page' },
] as const;

describe('top-level settings-like page routes', () => {
  it.each(cases)('$title renders the shared scaffold around its page content', async ({ component, title, child }) => {
    const wrapper = mount(component, { global: { plugins: [openVueTestPlugin] } });
    expect(wrapper.find('h1').text()).toBe(title);
    expect(wrapper.find(`[data-testid="${child}"]`).exists()).toBe(true);
    const close = wrapper.find('button[aria-label="Back"]');
    expect(close.exists()).toBe(true);
    expect(close.text()).toContain('Back');
    await close.trigger('click');
    expect(h.push).toHaveBeenCalledWith('/');
  });
});
