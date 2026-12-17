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
    authMode: 'single',
    authenticated: false,
    loading: false,
    error: null as null | { message: string; code?: string; status?: number },
    needsSetup: false,
    clearError: vi.fn(),
    login: vi.fn(async () => null),
    setup: vi.fn(async () => null),
    inviteAccept: vi.fn(async () => null),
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
  h.session.authMode = 'single';
  h.session.authenticated = false;
  h.session.loading = false;
  h.session.error = null;
  h.session.needsSetup = false;
  h.session.setup.mockImplementation(async () => {
    h.session.authenticated = true;
    return account(false);
  });
});

describe('AuthView auth-mode screens', () => {
  it('hides password fields in single-mode setup and submits username only', async () => {
    const wrapper = mountAuth('setup');
    expect(wrapper.find('#auth-username').exists()).toBe(true);
    expect(wrapper.find('#auth-password').exists()).toBe(false);
    expect(wrapper.find('#auth-confirm-password').exists()).toBe(false);
    expect(wrapper.text()).toContain('no password is required');
    expect(wrapper.text()).toContain('Create local account');

    await wrapper.find('#auth-username').setValue('local');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).toHaveBeenCalledWith('local', '');
    expect(h.replace).toHaveBeenCalledWith('/');
  });

  it('shows required password fields in multi-mode setup and validates locally', async () => {
    h.session.authMode = 'multi';
    const wrapper = mountAuth('setup');
    expect(wrapper.find('#auth-password').exists()).toBe(true);
    expect(wrapper.find('#auth-confirm-password').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('no password is required');

    await wrapper.find('#auth-username').setValue('admin');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Enter a password.');

    await wrapper.find('#auth-password').setValue('password123');
    await wrapper.find('#auth-confirm-password').setValue('password123');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.setup).toHaveBeenCalledWith('admin', 'password123');
  });

  it('keeps password fields on invitation acceptance in single mode', async () => {
    h.session.authMode = 'single';
    const wrapper = mountAuth('invite', 'tok');
    expect(wrapper.find('#auth-password').exists()).toBe(true);
    expect(wrapper.find('#auth-confirm-password').exists()).toBe(true);
    await wrapper.find('#auth-password').setValue('invitepass');
    await wrapper.find('#auth-confirm-password').setValue('invitepass');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.session.inviteAccept).toHaveBeenCalledWith('tok', 'invitepass');
  });
});
