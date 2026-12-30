// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';

const mocks = vi.hoisted(() => ({
  session: null as any,
  push: vi.fn(async (..._args: unknown[]) => undefined),
  logout: vi.fn(async () => true),
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const session = reactive({
    authenticated: true,
    displayName: 'alice',
    authStatus: null as any,
    account: null as any,
    userCount: 1,
    loginRequired: true,
    autoLogin: false,
    clearError: vi.fn(),
    logout: mocks.logout,
  });
  mocks.session = session;
  return {
    useSessionStore: () => session, useLogoutStore: () => ({ logOut: () => session.logout() }),
  };
});

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock('@nuxt/ui/composables/useToast', () => ({
  useToast: () => ({ add: vi.fn() }),
}));

import ProfileMenu from '../ProfileMenu.vue';

enableAutoUnmount(afterEach);

type MenuItemLike = {
  label?: string;
  type?: string;
  onSelect?: () => void;
};

function mountProfile() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ProfileMenu) },
    attachTo: document.body,
  });
}

function menuItems(app: ReturnType<typeof mountProfile>): MenuItemLike[] {
  const menu = app.findComponent(UDropdownMenu as never) as any;
  expect(menu.exists()).toBe(true);
  return menu.props('items') as MenuItemLike[];
}

function labels(items: MenuItemLike[]): string[] {
  return items.flatMap((item) => (item.label ? [item.label] : []));
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  mocks.session.authenticated = true;
  mocks.session.displayName = 'alice';
  mocks.session.account = { username: 'alice', has_password: true };
  mocks.session.authStatus = { mode: 'single', login_required: true, auto_login: false };
  mocks.session.userCount = 1;
  mocks.session.loginRequired = true;
  mocks.session.autoLogin = false;
});

describe('ProfileMenu', () => {
  it('shows identity, an Account settings link to the settings account tab, and sign out when signed in with a password', async () => {
    const app = mountProfile();
    await flushPromises();

    expect(app.find('[data-profile-trigger]').exists()).toBe(true);

    const items = menuItems(app);
    expect(labels(items)).toEqual([
      'alice',
      'Single user - login required',
      'Account settings',
      'Help / Guide',
      'Log out',
    ]);

    items.find((item) => item.label === 'Account settings')!.onSelect?.();
    expect(mocks.push).toHaveBeenCalledWith({
      name: 'settings',
      params: { tab: 'account' },
    });

    items.find((item) => item.label === 'Log out')!.onSelect?.();
    await flushPromises();
    expect(mocks.logout).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it('hides sign out for the sole passwordless auto-login account but keeps Account settings', async () => {
    mocks.session.account = { username: 'alice', has_password: false };
    mocks.session.authStatus = { mode: 'single', login_required: false, auto_login: true };
    mocks.session.loginRequired = false;
    mocks.session.autoLogin = true;
    const app = mountProfile();
    await flushPromises();

    const items = menuItems(app);
    expect(labels(items)).toEqual([
      'alice',
      'Single user - auto-login at home',
      'Account settings',
      'Help / Guide',
      "Clear this browser's data",
    ]);
    expect(labels(items)).not.toContain('Log out');
    app.unmount();
  });

  it('shows sign in only (no Account settings) when not signed in', async () => {
    mocks.session.authenticated = false;
    mocks.session.displayName = '';
    mocks.session.account = null;
    mocks.session.authStatus = null;
    const app = mountProfile();
    await flushPromises();

    const items = menuItems(app);
    expect(labels(items)).toEqual(['Not logged in', 'Help / Guide', 'Log in']);

    items.find((item) => item.label === 'Log in')!.onSelect?.();
    expect(mocks.push).toHaveBeenCalledWith('/login');
    app.unmount();
  });
});
