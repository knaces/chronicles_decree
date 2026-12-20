// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  session: null as any,
  settings: null as any,
  confirmAction: null as any,
}));

vi.mock('@/stores', () => ({
  useSessionStore: () => h.session,
  useSettingsStore: () => h.settings,
}));

vi.mock('@/composables/useConfirmAction', () => ({
  useConfirmAction: () => h.confirmAction,
}));

vi.mock('@/composables/useLogout', () => ({
  useLogout: () => ({ logout: vi.fn(async () => true), loggingOut: { value: false } }),
}));

import AccountPage from '../pages/AccountPage.vue';

function makeAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acc:1',
    username: 'local',
    is_admin: true,
    active: true,
    has_password: true,
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
  };
}

function mountPage() {
  return mount(AccountPage, {
    global: {
      plugins: [openVueTestPlugin],
      stubs: {
        teleport: true,
        RouterLink: { props: ['to'], template: '<a><slot /></a>' },
        Dialog: {
          props: ['visible'],
          template: '<div v-if="visible" class="dialog-stub"><slot /><slot name="footer" /></div>',
        },
      },
    },
  });
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.confirmAction = vi.fn();
  h.session = reactive({
    account: makeAccount(),
    authStatus: {
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: true,
      auto_login: false,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
    },
    authMode: 'single',
    loginRequired: true,
    autoLogin: false,
    userCount: 1,
    isAdmin: true,
    refreshStatus: vi.fn(async () => null),
  });
  h.settings = reactive({
    account: null,
    sessions: [],
    errorFor: () => null,
    clearError: vi.fn(),
    refreshAccount: vi.fn(async () => null),
    refreshSessions: vi.fn(async () => []),
    updatePassword: vi.fn(async () => true),
    clearPassword: vi.fn(async () => true),
    revokeSession: vi.fn(async () => true),
    revokeOtherSessions: vi.fn(async () => null),
    resetProfile: vi.fn(async () => true),
  });
});

describe('AccountPage derived auth and password controls', () => {
  it('shows derived status, lets the sole user remove the password after confirmation', async () => {
    const wrapper = mountPage();
    await flushPromises();

    expect(wrapper.text()).toContain('Single user - login required');
    expect(wrapper.text()).toContain('Change password');
    const remove = wrapper.findAll('button').find((btn) => btn.text() === 'Remove password (auto-login)');
    expect(remove).toBeDefined();
    expect(remove!.attributes('disabled')).toBeUndefined();

    await remove!.trigger('click');
    await flushPromises();
    expect(wrapper.find('#account-clear-current-password').exists()).toBe(true);
    await wrapper.find('#account-clear-current-password').setValue('localpass1');
    await wrapper
      .findAll('button')
      .filter((btn) => btn.text() === 'Remove password')
      .at(-1)!
      .trigger('click');
    await flushPromises();

    expect(h.settings.clearPassword).toHaveBeenCalledWith({ current_password: 'localpass1' });
    expect(h.session.refreshStatus).toHaveBeenCalled();
  });

  it('disables remove-password with a hint when other users exist', async () => {
    h.session.userCount = 3;
    h.session.authMode = 'multi';
    h.session.authStatus = {
      ...h.session.authStatus,
      mode: 'multi',
      user_count: 3,
      login_required: true,
      auto_login: false,
    };
    const wrapper = mountPage();
    await flushPromises();

    expect(wrapper.text()).toContain('3 users - login required');
    const remove = wrapper.findAll('button').find((btn) => btn.text() === 'Remove password (auto-login)');
    expect(remove?.attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('Remove all other users first');
  });

  it('hides sign out and remove-password for a passwordless single auto-login account', async () => {
    h.session.account = makeAccount({ has_password: false });
    h.session.authStatus = {
      ...h.session.authStatus,
      login_required: false,
      auto_login: true,
    };
    h.session.loginRequired = false;
    h.session.autoLogin = true;
    const wrapper = mountPage();
    await flushPromises();

    expect(wrapper.text()).toContain('Single user - auto-login on this machine');
    expect(wrapper.text()).toContain('Set password');
    expect(wrapper.text()).not.toContain('Remove password (auto-login)');
    expect(wrapper.findAll('button').some((btn) => btn.text() === 'Sign out')).toBe(false);
    expect(wrapper.text()).toContain('Auto-login is active');
  });

  it('states reset deletes libraries while preserving credentials by default', async () => {
    const wrapper = mountPage();
    await flushPromises();
    expect(wrapper.text()).toContain('universes, characters, lorebooks, promptbook entries, and quick replies');
    expect(wrapper.text()).toContain('Credentials (connections and secrets) are kept by default');

    await wrapper.findAll('button').find((btn) => btn.text() === 'Reset profile...')!.trigger('click');
    await flushPromises();
    expect(h.confirmAction).toHaveBeenCalledTimes(1);
    const options = h.confirmAction.mock.calls[0]![0] as { message: string };
    expect(options.message).toContain('libraries: universes, characters, lorebooks, promptbook entries, and quick replies');
    expect(options.message).toContain('API connections and connection roles are kept');
    expect(options.message).toContain('API secrets are kept');
  });
});
