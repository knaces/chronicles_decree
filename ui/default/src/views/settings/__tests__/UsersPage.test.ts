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

import UsersPage from '../pages/UsersPage.vue';

function makeAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acc:admin',
    username: 'admin',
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
  return mount(UsersPage, {
    global: {
      plugins: [openVueTestPlugin],
      stubs: {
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
    account: makeAccount({ has_password: false }),
    authMode: 'single',
    loginRequired: false,
    autoLogin: true,
    userCount: 1,
    refreshStatus: vi.fn(async () => null),
  });
  h.settings = reactive({
    adminAccounts: [
      makeAccount({ has_password: false }),
      makeAccount({
        id: 'acc:bob',
        username: 'bob',
        is_admin: false,
        active: false,
        has_password: false,
      }),
    ],
    account: null,
    errorFor: () => null,
    clearError: vi.fn(),
    refreshAdminAccounts: vi.fn(async () => []),
    refreshAccount: vi.fn(async () => null),
    createAdminAccount: vi.fn(async () => null),
    updateAdminAccount: vi.fn(async () => null),
    deleteAdminAccount: vi.fn(async () => true),
    inviteAccount: vi.fn(async () => ({ token: 'tok', expires_at: 10 })),
    resetAdminPassword: vi.fn(async () => null),
  });
});

describe('UsersPage derived-auth guards and create flow', () => {
  it('disables self role/active controls and self delete with a clear hint', async () => {
    const wrapper = mountPage();
    await flushPromises();

    const rows = wrapper.findAll('.admin-row');
    expect(rows).toHaveLength(2);

    // Self row: delete disabled; other row delete enabled.
    const selfDelete = rows[0]!.findAll('button').find((btn) => btn.text() === 'Delete');
    const otherDelete = rows[1]!.findAll('button').find((btn) => btn.text() === 'Delete');
    expect(selfDelete?.attributes('disabled')).toBeDefined();
    expect(otherDelete?.attributes('disabled')).toBeUndefined();

    // Open Edit on the self row; role/active checkboxes are disabled with hint.
    const selfEdit = rows[0]!.findAll('button').find((btn) => btn.text() === 'Edit');
    await selfEdit!.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Sign in as another admin to change your role');
    const adminInput = wrapper.find('#edit-account-admin');
    const activeInput = wrapper.find('#edit-account-active');
    expect(adminInput.exists()).toBe(true);
    expect(activeInput.exists()).toBe(true);
    expect(adminInput.attributes('disabled')).toBeDefined();
    expect(activeInput.attributes('disabled')).toBeDefined();
  });

  it('collects actor_password when the signed-in admin has no password and sends it atomically', async () => {
    h.settings.createAdminAccount.mockResolvedValue(
      makeAccount({ id: 'acc:new', username: 'bob', is_admin: false }),
    );
    const wrapper = mountPage();
    await flushPromises();

    await wrapper.findAll('button').find((btn) => btn.text() === 'New account')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('#new-account-actor-password').exists()).toBe(true);
    expect(wrapper.text()).toContain('Set your admin password');
    expect(wrapper.find('#new-account-password').exists()).toBe(true);

    await wrapper.find('#new-account-username').setValue('bob');
    await wrapper.find('#new-account-password').setValue('bobpass123');
    await wrapper.find('#new-account-actor-password').setValue('localpass1');
    await wrapper.findAll('button').find((btn) => btn.text() === 'Create account')!.trigger('click');
    await flushPromises();

    expect(h.settings.createAdminAccount).toHaveBeenCalledWith({
      username: 'bob',
      is_admin: false,
      password: 'bobpass123',
      actor_password: 'localpass1',
    });
    expect(h.session.refreshStatus).toHaveBeenCalled();
  });

  it('hides actor_password once the actor has one and creates invited accounts inactive then invites', async () => {
    h.session.account = makeAccount({ has_password: true });
    h.session.autoLogin = false;
    h.session.loginRequired = true;
    h.session.userCount = 2;
    h.settings.createAdminAccount.mockResolvedValue(
      makeAccount({ id: 'acc:new', username: 'carol', is_admin: false, active: false, has_password: false }),
    );
    const wrapper = mountPage();
    await flushPromises();

    await wrapper.findAll('button').find((btn) => btn.text() === 'New account')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('#new-account-actor-password').exists()).toBe(false);

    await wrapper.find('#new-account-username').setValue('carol');
    await wrapper.find('#new-account-invite').setValue(true);
    await flushPromises();
    expect(wrapper.find('#new-account-password').exists()).toBe(false);

    await wrapper.findAll('button').find((btn) => btn.text() === 'Create account')!.trigger('click');
    await flushPromises();
    expect(h.settings.createAdminAccount).toHaveBeenCalledWith({
      username: 'carol',
      is_admin: false,
      invite: true,
    });
    expect(h.settings.inviteAccount).toHaveBeenCalledWith('acc:new');
  });

  it('shows pending invitation status and gates invites to inactive passwordless accounts', async () => {
    h.session.account = makeAccount({ has_password: true });
    h.session.autoLogin = false;
    h.session.loginRequired = true;
    h.settings.adminAccounts = [
      makeAccount({ has_password: true }),
      makeAccount({
        id: 'acc:bob',
        username: 'bob',
        is_admin: false,
        active: false,
        has_password: false,
      }),
    ];
    const wrapper = mountPage();
    await flushPromises();
    expect(wrapper.text()).toContain('invitation pending');
    const rows = wrapper.findAll('.admin-row');
    const selfInvite = rows[0]!.findAll('button').find((btn) => btn.text() === 'Issue invite');
    const pendingInvite = rows[1]!.findAll('button').find((btn) => btn.text() === 'Issue invite');
    expect(selfInvite?.attributes('disabled')).toBeDefined();
    expect(pendingInvite?.attributes('disabled')).toBeUndefined();
  });
});
