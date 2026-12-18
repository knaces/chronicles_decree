// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  route: null as any,
  replace: null as any,
  session: null as any,
}));

vi.mock('vue-router', async () => {
  const route = reactive({
    fullPath: '/setup',
    meta: { authMode: 'setup' } as Record<string, unknown>,
    params: {} as Record<string, string>,
    query: {} as Record<string, unknown>,
  });
  const replace = vi.fn(async () => undefined);
  h.route = route;
  h.replace = replace;
  return {
    useRoute: () => route,
    useRouter: () => ({ replace, push: vi.fn(async () => undefined) }),
    RouterLink: {
      name: 'RouterLink',
      props: { to: { type: [String, Object], default: '' } },
      template: '<a><slot /></a>',
    },
  };
});

vi.mock('@/stores', async () => {
  const session = reactive({
    authenticated: false,
    loading: false,
    error: null as null | { message: string; code?: string; status?: number },
    needsSetup: false,
    clearError: vi.fn(),
    login: vi.fn(async () => null),
    setup: vi.fn(async () => null),
    inviteAccept: vi.fn(async () => null),
  });
  session.clearError = vi.fn(() => {
    session.error = null;
  });
  h.session = session;
  return { useSessionStore: () => session };
});

vi.mock('@/composables/useAppTheme', async () => {
  const { computed, ref } = await import('vue');
  const mode = ref<'light' | 'dark'>('light');
  return {
    useAppTheme: () => ({
      mode,
      isDark: computed(() => mode.value === 'dark'),
      toggle: vi.fn(),
      setMode: vi.fn(),
    }),
  };
});

import AuthView from '../AuthView.vue';

function account(hasPassword: boolean) {
  return {
    id: 'acc:1',
    username: 'local',
    is_admin: true,
    active: true,
    has_password: hasPassword,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function mountAuth(mode: 'setup' | 'login' | 'invite', token?: string) {
  h.route.meta.authMode = mode;
  h.route.fullPath = token ? `/invite/${token}` : `/${mode}`;
  h.route.params = token ? { token } : {};
  h.route.query = {};
  return mount(AuthView, { global: { plugins: [openVueTestPlugin] } });
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.session.authenticated = false;
  h.session.loading = false;
  h.session.error = null;
  h.session.needsSetup = false;
  h.session.clearError = vi.fn(() => {
    h.session.error = null;
  });
  h.session.setup.mockImplementation(async () => {
    h.session.authenticated = true;
    return account(false);
  });
});

describe('AuthView auth screens', () => {
  it('shows optional password fields on setup and submits username only when blank', async () => {
    const wrapper = mountAuth('setup');
    expect(wrapper.find('#auth-username').exists()).toBe(true);
    expect(wrapper.find('#auth-password').exists()).toBe(true);
    expect(wrapper.find('#auth-confirm-password').exists()).toBe(true);
    expect(wrapper.text()).toContain('Leave blank to auto-login on this machine');
    expect(wrapper.text()).toContain('require login');
    expect(wrapper.text()).toContain('Password (optional)');

    await wrapper.find('#auth-username').setValue('local');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).toHaveBeenCalledWith('local', '');
    expect(h.replace).toHaveBeenCalledWith('/');
  });

  it('validates optional setup password length and confirmation locally', async () => {
    const wrapper = mountAuth('setup');
    await wrapper.find('#auth-username').setValue('admin');
    await wrapper.find('#auth-password').setValue('short');
    await wrapper.find('#auth-confirm-password').setValue('short');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('at least 8 characters');

    await wrapper.find('#auth-password').setValue('password123');
    await wrapper.find('#auth-confirm-password').setValue('password124');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Passwords do not match.');

    await wrapper.find('#auth-confirm-password').setValue('password123');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).toHaveBeenCalledWith('admin', 'password123');
  });

  it('rejects a confirmation without a setup password', async () => {
    const wrapper = mountAuth('setup');
    await wrapper.find('#auth-username').setValue('admin');
    await wrapper.find('#auth-confirm-password').setValue('password123');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Enter a password or leave both password fields blank.');
  });

  it('uses plain login copy, requires a password, and clears errors on input', async () => {
    const wrapper = mountAuth('login');
    expect(wrapper.text()).toContain('Log in');
    expect(wrapper.text()).not.toContain('Single-user mode');
    expect(wrapper.text()).not.toContain('Multi-user mode');
    expect(wrapper.find('#auth-confirm-password').exists()).toBe(false);

    await wrapper.find('#auth-username').setValue('admin');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.login).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Enter a password.');

    // Typing clears the local validation error.
    await wrapper.find('#auth-password').setValue('secret123');
    await flushPromises();
    expect(wrapper.text()).not.toContain('Enter a password.');

    // A 401 server error maps to a clear invalid-credentials message.
    h.session.login.mockImplementation(async () => {
      h.session.error = { message: 'unauthorized', code: 'unauthorized', status: 401 };
      return null;
    });
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.login).toHaveBeenCalledWith('admin', 'secret123');
    expect(wrapper.text()).toContain('Invalid username or password.');

    // Editing any field clears the server error too.
    await wrapper.find('#auth-username').setValue('admin2');
    await flushPromises();
    expect(h.session.clearError).toHaveBeenCalled();
    expect(wrapper.text()).not.toContain('Invalid username or password.');
  });

  it('accepts invitations by setting a validated password and activating the account', async () => {
    h.session.inviteAccept.mockImplementation(async () => {
      h.session.authenticated = true;
      return account(true);
    });
    const wrapper = mountAuth('invite', 'tok');
    expect(wrapper.find('#auth-username').exists()).toBe(false);
    expect(wrapper.find('#auth-password').exists()).toBe(true);
    expect(wrapper.find('#auth-confirm-password').exists()).toBe(true);
    expect(wrapper.text()).toContain('activate your account');

    await wrapper.find('#auth-password').setValue('short');
    await wrapper.find('#auth-confirm-password').setValue('short');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.inviteAccept).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('at least 8 characters');

    await wrapper.find('#auth-password').setValue('invitepass');
    await wrapper.find('#auth-confirm-password').setValue('invitepass');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.inviteAccept).toHaveBeenCalledWith('tok', 'invitepass');
  });
});
