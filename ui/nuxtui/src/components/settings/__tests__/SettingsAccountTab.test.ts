// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';

const mocks = vi.hoisted(() => ({
  account: null as any,
  session: null as any,
}));

// The shipped-defaults card has its own test.
vi.mock('../account/ShippedDefaultsCard.vue', () => ({ default: { render: () => null } }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.account = reactive({
    account: null as any,
    accountLoaded: false,
    accountLoading: false,
    accountError: null as any,
    sessions: [] as any[],
    currentFamilyId: null as string | null,
    sessionsLoaded: false,
    sessionsLoading: false,
    sessionsError: null as any,
    loadAccount: vi.fn(async () => undefined),
    loadSessions: vi.fn(async () => undefined),
    updateProfile: vi.fn(),
    changePassword: vi.fn(async () => ({ ok: true, value: true })),
    clearPassword: vi.fn(async () => ({ ok: true, value: true })),
    revokeSession: vi.fn(async () => ({ ok: true, value: { revoked: null } })),
    revokeOtherSessions: vi.fn(async () => ({ ok: true, value: { revoked: 1 } })),
    resetProfile: vi.fn(async () => ({
      ok: true,
      value: { values: {}, revision: 2, catalog_hash: 'catalog' },
    })),
  });
  mocks.session = reactive({
    account: null as any,
    authStatus: null as any,
    userCount: 0,
    loginRequired: false,
    autoLogin: false,
    isAdmin: false,
    error: null as any,
    refreshStatus: vi.fn(async () => null),
    logout: vi.fn(async () => true),
    clearError: vi.fn(() => {
      mocks.session.error = null;
    }),
  });
  return {
    useAccountStore: () => mocks.account,
    useSessionStore: () => mocks.session,
  };
});

import SettingsAccountTab from '../SettingsAccountTab.vue';

enableAutoUnmount(afterEach);

const CREATED_AT = 1_700_000_000_000;
const ISSUED_AT = 1_700_000_100_000;
const EXPIRES_AT = 1_700_100_000_000;

function makeAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acc:1',
    username: 'local',
    is_admin: true,
    active: true,
    has_password: true,
    created_at: CREATED_AT,
    updated_at: CREATED_AT + 5,
    revision: 4,
    ...overrides,
  };
}

function makeSession(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    device_id: `dev-${id}`,
    signing_key_id: 'key-1',
    current: false,
    generation: 1,
    bound_user_agent_hash: 'abcdef1234567890abcdef',
    bound_ip_prefix: '10.0.0.0/24',
    issued_at: ISSUED_AT,
    expires_at: EXPIRES_AT,
    grace_until: 0,
    step_up_at: 0,
    revoked_at: 0,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    revision: 1,
    ...overrides,
  };
}

function makeAuthStatus(overrides: Record<string, unknown> = {}) {
  return {
    account: makeAccount(),
    authenticated: true,
    auto_login: false,
    has_accounts: true,
    login_required: true,
    mode: 'single',
    setup_allowed: false,
    step_up_required: false,
    user_count: 1,
    ...overrides,
  };
}

function makeSessions() {
  return [
    makeSession('s1', {
      device_id: 'dev-current',
      current: true,
      generation: 2,
      bound_ip_prefix: '127.0.0.0/24',
    }),
    makeSession('s2', {
      device_id: 'dev-other',
      current: false,
      generation: 1,
    }),
  ];
}

function resetMocks(): void {
  mocks.account.account = makeAccount();
  mocks.account.accountLoaded = true;
  mocks.account.accountLoading = false;
  mocks.account.accountError = null;
  mocks.account.sessions = makeSessions();
  mocks.account.currentFamilyId = 's1';
  mocks.account.sessionsLoaded = true;
  mocks.account.sessionsLoading = false;
  mocks.account.sessionsError = null;
  mocks.account.loadAccount.mockReset();
  mocks.account.loadAccount.mockResolvedValue(undefined);
  mocks.account.loadSessions.mockReset();
  mocks.account.loadSessions.mockResolvedValue(undefined);
  mocks.account.updateProfile.mockReset();
  mocks.account.changePassword.mockReset();
  mocks.account.changePassword.mockResolvedValue({ ok: true, value: true });
  mocks.account.clearPassword.mockReset();
  mocks.account.clearPassword.mockResolvedValue({ ok: true, value: true });
  mocks.account.revokeSession.mockReset();
  mocks.account.revokeSession.mockResolvedValue({
    ok: true,
    value: { revoked: makeSession('s2', { revoked_at: 9 }) },
  });
  mocks.account.revokeOtherSessions.mockReset();
  mocks.account.revokeOtherSessions.mockResolvedValue({ ok: true, value: { revoked: 1 } });
  mocks.account.resetProfile.mockReset();
  mocks.account.resetProfile.mockResolvedValue({
    ok: true,
    value: { values: {}, revision: 2, catalog_hash: 'catalog' },
  });

  mocks.session.account = makeAccount();
  mocks.session.authStatus = makeAuthStatus();
  mocks.session.userCount = 1;
  mocks.session.loginRequired = true;
  mocks.session.autoLogin = false;
  mocks.session.isAdmin = true;
  mocks.session.error = null;
  mocks.session.refreshStatus.mockReset();
  mocks.session.refreshStatus.mockResolvedValue(null);
  mocks.session.logout.mockReset();
  mocks.session.logout.mockResolvedValue(true);
  mocks.session.clearError.mockReset();
  mocks.session.clearError.mockImplementation(() => {
    mocks.session.error = null;
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetMocks();
});

function mountTab() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SettingsAccountTab) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
  await flushPromises();
}

function inputByHook(selector: string): HTMLInputElement {
  const el = document.body.querySelector<HTMLInputElement>(selector);
  expect(el, `input ${selector}`).not.toBeNull();
  return el!;
}

function buttonByHook(selector: string): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(selector);
  expect(el, `button ${selector}`).not.toBeNull();
  return el!;
}

async function setInput(selector: string, value: string): Promise<void> {
  const el = inputByHook(selector);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

async function click(selector: string): Promise<void> {
  buttonByHook(selector).click();
  await settle();
}

async function submitPasswordForm(wrapper: ReturnType<typeof mountTab>): Promise<void> {
  await wrapper.find('[data-account-password-form] form').trigger('submit');
  await settle();
}

function dialogOpen(): boolean {
  return document.body.querySelector('[role="dialog"]') !== null;
}

function dialogSurfaceText(): string {
  return document.body.querySelector('[role="dialog"]')?.textContent ?? '';
}

function detailValue(wrapper: ReturnType<typeof mountTab>, label: string): string {
  const terms = wrapper.findAll('[data-account-details] dt');
  const index = terms.findIndex((term) => term.text().trim() === label);
  expect(index, `detail row ${label}`).toBeGreaterThanOrEqual(0);
  return wrapper.findAll('[data-account-details] dd')[index]!.text().trim();
}

describe('SettingsAccountTab account details', () => {
  it('mounts, loads account and sessions, and renders details with derived auth summary', async () => {
    const wrapper = mountTab();
    await settle();

    expect(mocks.account.loadAccount).toHaveBeenCalledTimes(1);
    expect(mocks.account.loadSessions).toHaveBeenCalledTimes(1);
    expect(mocks.account.loadSessions).toHaveBeenCalledWith(true);

    expect(wrapper.find('[data-settings-account]').exists()).toBe(true);
    expect(wrapper.find('[data-account-details]').exists()).toBe(true);
    expect(detailValue(wrapper, 'Username')).toBe('local');
    expect(detailValue(wrapper, 'Role')).toBe('Admin');
    expect(detailValue(wrapper, 'Auth')).toBe('Single user - login required');
    expect(detailValue(wrapper, 'Users')).toBe('1');
    expect(detailValue(wrapper, 'Status')).toBe('active');
    expect(detailValue(wrapper, 'Password')).toBe('set');
    expect(detailValue(wrapper, 'Created')).not.toBe('n/a');
    expect(detailValue(wrapper, 'Revision')).toBe('4');
    expect(wrapper.find('[data-account-details]').text()).toContain(
      'Usernames, roles, activation, and admin password resets are managed in Settings > Admin > Users.',
    );
  });

  it('renders non-admin role/note and multi-user derived summary', async () => {
    const account = makeAccount({ is_admin: false });
    mocks.account.account = account;
    mocks.session.account = account;
    mocks.session.isAdmin = false;
    mocks.session.userCount = 3;
    mocks.session.loginRequired = true;
    mocks.session.autoLogin = false;
    mocks.session.authStatus = makeAuthStatus({
      account,
      mode: 'multi',
      user_count: 3,
      login_required: true,
      auto_login: false,
    });
    const wrapper = mountTab();
    await settle();

    expect(detailValue(wrapper, 'Role')).toBe('User');
    expect(detailValue(wrapper, 'Auth')).toBe('3 users - login required');
    expect(detailValue(wrapper, 'Users')).toBe('3');
    expect(wrapper.find('[data-account-details]').text()).toContain(
      'Usernames, roles, activation, and admin password resets are managed by an administrator.',
    );
  });

  it('Refresh account forces account reload and refreshes session status; error Retry uses the same path', async () => {
    const wrapper = mountTab();
    await settle();
    expect(mocks.account.loadAccount).toHaveBeenCalledTimes(1);
    expect(mocks.session.refreshStatus).not.toHaveBeenCalled();

    await click('[data-account-refresh]');
    expect(mocks.account.loadAccount).toHaveBeenCalledTimes(2);
    expect(mocks.account.loadAccount).toHaveBeenLastCalledWith(true);
    expect(mocks.session.refreshStatus).toHaveBeenCalledTimes(1);

    mocks.account.accountError = {
      message: 'Account load failed',
      code: 'internal',
      requestId: 'req-a',
    };
    await nextTick();
    const alert = wrapper.find('[data-account-details-error]');
    expect(alert.text()).toContain('Account load failed');
    expect(alert.text()).toContain('Request ID: req-a');
    mocks.account.loadAccount.mockClear();
    mocks.session.refreshStatus.mockClear();
    await click('[data-account-details-retry]');
    expect(mocks.account.loadAccount).toHaveBeenCalledWith(true);
    expect(mocks.session.refreshStatus).toHaveBeenCalledTimes(1);
  });

  it('shows details loading skeleton and account/password empty states', async () => {
    mocks.account.account = null;
    mocks.account.accountLoaded = false;
    mocks.account.accountLoading = true;
    const wrapper = mountTab();
    await settle();

    const loading = wrapper.find('[data-account-details-loading]');
    expect(loading.exists()).toBe(true);
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(wrapper.find('[data-account-details] dl').exists()).toBe(false);
    expect(wrapper.find('[data-account-details]').text()).not.toContain(
      'Account details have not loaded yet.',
    );
    expect(wrapper.find('[data-account-password-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-account-password-form] form').exists()).toBe(false);

    mocks.account.accountLoading = false;
    await nextTick();
    expect(wrapper.find('[data-account-details-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-account-details]').text()).toContain(
      'Account details have not loaded yet.',
    );
    expect(wrapper.find('[data-account-password-empty]').exists()).toBe(true);
  });
});

describe('SettingsAccountTab password form', () => {
  it('saves the display name and note with the revision, and offers Reset only when changed', async () => {
    const wrapper = mountTab();
    await settle();
    expect(wrapper.find('[data-account-profile-reset]').exists()).toBe(false);
    await wrapper.find('input[data-account-display-name], [data-account-display-name] input').setValue(' Ada ');
    mocks.account.updateProfile.mockResolvedValueOnce({
      ok: false,
      error: { message: 'account was modified', code: 'conflict' },
    });
    await wrapper.find('[data-account-profile]').trigger('submit');
    await settle();
    expect(mocks.account.updateProfile).toHaveBeenCalledWith({
      expected_revision: mocks.account.account.revision,
      display_name: 'Ada',
      note: mocks.account.account.note ?? '',
    });
    expect(wrapper.find('[data-account-profile]').text()).toContain('account was modified');
    await wrapper.find('[data-account-profile-reset]').trigger('click');
    expect(wrapper.find('[data-account-profile-save]').exists()).toBe(false);
  });

  it('validates passworded change inline, clears errors on input, sends current + new and clears fields', async () => {
    const wrapper = mountTab();
    await settle();

    expect(wrapper.find('[data-account-password-form]').text()).toContain('Change password');
    expect(inputByHook('[data-account-current-password]')).toBeDefined();

    await submitPasswordForm(wrapper);
    expect(wrapper.find('[data-account-password-error]').text()).toContain(
      'Enter your current password',
    );
    expect(mocks.account.changePassword).not.toHaveBeenCalled();

    await setInput('[data-account-current-password]', 'oldpass1');
    expect(wrapper.find('[data-account-password-error]').exists()).toBe(false);

    await setInput('[data-account-new-password]', 'short');
    await setInput('[data-account-confirm-password]', 'short');
    await submitPasswordForm(wrapper);
    expect(wrapper.find('[data-account-password-error]').text()).toContain(
      'Password must be at least 8 characters.',
    );

    await setInput('[data-account-new-password]', 'newpass1');
    expect(wrapper.find('[data-account-password-error]').exists()).toBe(false);
    await setInput('[data-account-confirm-password]', 'newpass2');
    await submitPasswordForm(wrapper);
    expect(wrapper.find('[data-account-password-error]').text()).toContain(
      'New password and confirmation do not match',
    );

    await setInput('[data-account-confirm-password]', 'newpass1');
    await setInput('[data-account-new-password]', 'oldpass1');
    await setInput('[data-account-confirm-password]', 'oldpass1');
    await submitPasswordForm(wrapper);
    expect(wrapper.find('[data-account-password-error]').text()).toContain(
      'New password must differ from the current password',
    );

    await setInput('[data-account-new-password]', 'newpass1');
    await setInput('[data-account-confirm-password]', 'newpass1');
    await submitPasswordForm(wrapper);

    expect(mocks.account.changePassword).toHaveBeenCalledTimes(1);
    expect(mocks.account.changePassword).toHaveBeenCalledWith({
      current_password: 'oldpass1',
      new_password: 'newpass1',
    });
    expect(inputByHook('[data-account-current-password]').value).toBe('');
    expect(inputByHook('[data-account-new-password]').value).toBe('');
    expect(inputByHook('[data-account-confirm-password]').value).toBe('');
    expect(wrapper.find('[data-account-password-feedback]').text()).toContain(
      'Password updated. All session families were revoked; sign in again with the new password.',
    );
  });

  it('renders the retry_after wait hint for throttled change-password errors', async () => {
    mocks.account.changePassword.mockResolvedValueOnce({
      ok: false,
      error: {
        message: 'too many attempts; try again later',
        code: 'throttled',
        status: 429,
        retryAfter: 60,
        requestId: 'req-throttle',
      },
    });
    const wrapper = mountTab();
    await settle();

    await setInput('[data-account-current-password]', 'oldpass1');
    await setInput('[data-account-new-password]', 'newpass1');
    await setInput('[data-account-confirm-password]', 'newpass1');
    await submitPasswordForm(wrapper);

    const alert = wrapper.find('[data-account-password-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Too many attempts. Try again in 60 seconds.');
    expect(alert.text()).toContain('Request ID: req-throttle');
    expect(alert.text()).not.toContain('too many attempts; try again later');
  });

  it('shows server errors inline without clearing fields and clears them on input', async () => {
    mocks.account.changePassword.mockResolvedValueOnce({
      ok: false,
      error: {
        message: 'current password is incorrect',
        code: 'unauthorized',
        status: 401,
        requestId: 'req-pw',
      },
    });
    const wrapper = mountTab();
    await settle();

    await setInput('[data-account-current-password]', 'wrongpass');
    await setInput('[data-account-new-password]', 'newpass1');
    await setInput('[data-account-confirm-password]', 'newpass1');
    await submitPasswordForm(wrapper);

    const alert = wrapper.find('[data-account-password-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('current password is incorrect');
    expect(alert.text()).toContain('Request ID: req-pw');
    expect(inputByHook('[data-account-current-password]').value).toBe('wrongpass');
    expect(inputByHook('[data-account-new-password]').value).toBe('newpass1');
    expect(wrapper.find('[data-account-password-feedback]').exists()).toBe(false);

    await setInput('[data-account-current-password]', 'otherpass');
    expect(wrapper.find('[data-account-password-error]').exists()).toBe(false);
  });

  it('disables the password submit while busy', async () => {
    let resolveChange!: (value: { ok: true; value: true }) => void;
    mocks.account.changePassword.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveChange = resolve;
      }),
    );
    const wrapper = mountTab();
    await settle();

    await setInput('[data-account-current-password]', 'oldpass1');
    await setInput('[data-account-new-password]', 'newpass1');
    await setInput('[data-account-confirm-password]', 'newpass1');
    await wrapper.find('[data-account-password-form] form').trigger('submit');
    await nextTick();

    expect(mocks.account.changePassword).toHaveBeenCalledTimes(1);
    const submit = buttonByHook('[data-account-password-submit]');
    expect(submit.disabled).toBe(true);
    expect(inputByHook('[data-account-new-password]').disabled).toBe(true);

    resolveChange({ ok: true, value: true });
    await settle();
    expect(buttonByHook('[data-account-password-submit]').disabled).toBe(false);
    expect(wrapper.find('[data-account-password-feedback]').exists()).toBe(true);
  });

  it('sets an initial password for a passwordless account with an empty current_password', async () => {
    const passwordless = makeAccount({ has_password: false });
    mocks.account.account = passwordless;
    mocks.session.account = passwordless;
    const wrapper = mountTab();
    await settle();

    const card = wrapper.find('[data-account-password-form]');
    expect(card.text()).toContain('Set password');
    expect(card.text()).toContain('requires no current password');
    expect(wrapper.find('[data-account-current-password]').exists()).toBe(false);
    expect(wrapper.find('[data-account-password-remove]').exists()).toBe(false);
    expect(card.find('[data-account-password-submit]').text()).toContain('Set password');

    await submitPasswordForm(wrapper);
    expect(wrapper.find('[data-account-password-error]').text()).toContain(
      'Enter a new password',
    );

    await setInput('[data-account-new-password]', 'newpass1');
    await setInput('[data-account-confirm-password]', 'newpass1');
    await submitPasswordForm(wrapper);

    expect(mocks.account.changePassword).toHaveBeenCalledWith({
      current_password: '',
      new_password: 'newpass1',
    });
    expect(inputByHook('[data-account-new-password]').value).toBe('');
    expect(inputByHook('[data-account-confirm-password]').value).toBe('');
    expect(wrapper.find('[data-account-password-feedback]').text()).toContain(
      'Initial password set. All session families were revoked; sign in with the new password.',
    );
  });
});

describe('SettingsAccountTab remove password', () => {
  it('renders a disabled remove-password button with the sole-account hint when other users exist', async () => {
    mocks.session.userCount = 3;
    mocks.session.loginRequired = true;
    mocks.session.autoLogin = false;
    mocks.session.authStatus = makeAuthStatus({
      mode: 'multi',
      user_count: 3,
      login_required: true,
      auto_login: false,
    });
    const wrapper = mountTab();
    await settle();

    const button = buttonByHook('[data-account-password-remove]');
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('Remove all other users first');
    expect(wrapper.find('[data-account-password-remove-hint]').text()).toContain(
      'Remove all other users first',
    );
    expect(detailValue(wrapper, 'Auth')).toBe('3 users - login required');

    button.click();
    await settle();
    expect(document.body.querySelector('[data-account-clear-dialog]')).toBeNull();
    expect(mocks.account.clearPassword).not.toHaveBeenCalled();
  });

  it('opens the remove-password modal, validates current password, sends payload, and shows removed feedback', async () => {
    const wrapper = mountTab();
    await settle();
    expect(buttonByHook('[data-account-password-remove]').disabled).toBe(false);
    expect(wrapper.find('[data-account-password-form]').text()).toContain(
      'Only available while this is the sole account',
    );

    await click('[data-account-password-remove]');
    const dialog = () => document.body.querySelector('[data-account-clear-dialog]');
    expect(dialog()).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toContain(
      'Remove password (auto-login)',
    );
    expect(dialog()!.textContent).toContain("Remove this account's password?");
    expect(dialog()!.textContent).toContain('only allowed while no other users exist');
    expect(dialog()!.textContent).toContain('current session stays signed in');
    expect(dialog()!.textContent).toContain('sign out is hidden');

    await click('[data-account-clear-submit]');
    expect(document.body.querySelector('[data-account-clear-error]')?.textContent).toContain(
      'Enter your current password',
    );
    expect(mocks.account.clearPassword).not.toHaveBeenCalled();

    await setInput('[data-account-clear-current-password]', 'oldpass1');
    expect(document.body.querySelector('[data-account-clear-error]')).toBeNull();
    await click('[data-account-clear-submit]');

    expect(mocks.account.clearPassword).toHaveBeenCalledTimes(1);
    expect(mocks.account.clearPassword).toHaveBeenCalledWith({ current_password: 'oldpass1' });
    expect(dialog()).toBeNull();
    expect(wrapper.find('[data-account-password-feedback]').text()).toContain(
      'Password removed. This machine signs in automatically while this is the only account; sign out is hidden.',
    );
  });

  it('renders the retry_after wait hint for throttled clear-password errors', async () => {
    mocks.account.clearPassword.mockResolvedValueOnce({
      ok: false,
      error: {
        message: 'too many attempts; try again later',
        code: 'throttled',
        status: 429,
        retryAfter: 90,
      },
    });
    mountTab();
    await settle();

    await click('[data-account-password-remove]');
    await setInput('[data-account-clear-current-password]', 'oldpass1');
    await click('[data-account-clear-submit]');

    const alert = document.body.querySelector('[data-account-clear-error]');
    expect(alert).not.toBeNull();
    expect(alert!.textContent).toContain('Too many attempts. Try again in 90 seconds.');
    expect(alert!.textContent).not.toContain('too many attempts; try again later');
  });

  it('keeps the remove-password modal open with the inline server error and clears it on input/cancel', async () => {
    mocks.account.clearPassword.mockResolvedValueOnce({
      ok: false,
      error: {
        message: 'remove all other users before clearing the password',
        code: 'conflict',
        status: 409,
      },
    });
    mountTab();
    await settle();

    await click('[data-account-password-remove]');
    await setInput('[data-account-clear-current-password]', 'oldpass1');
    await click('[data-account-clear-submit]');

    const dialog = document.body.querySelector('[data-account-clear-dialog]');
    expect(dialog).not.toBeNull();
    const alert = document.body.querySelector('[data-account-clear-error]');
    expect(alert).not.toBeNull();
    expect(alert!.getAttribute('role')).toBe('alert');
    expect(alert!.textContent).toContain('remove all other users before clearing the password');

    await setInput('[data-account-clear-current-password]', 'oldpass1x');
    expect(document.body.querySelector('[data-account-clear-error]')).toBeNull();

    await click('[data-account-clear-cancel]');
    expect(document.body.querySelector('[data-account-clear-dialog]')).toBeNull();
  });
});

describe('SettingsAccountTab sessions', () => {
  it('lists rows with current tag/disabled revoke reason and current-family fallback', async () => {
    const wrapper = mountTab();
    await settle();

    const rows = wrapper.findAll('[data-account-session-row]');
    expect(rows).toHaveLength(2);
    const currentRow = rows.find((row) => row.attributes('data-session-id') === 's1')!;
    expect(currentRow.attributes('data-current')).toBe('true');
    expect(currentRow.text()).toContain('Signed in ');
    expect(currentRow.find('[data-account-session-current]').text()).toContain('Current');
    expect(currentRow.text()).toContain('generation 2');
    expect(currentRow.text()).toContain('IP prefix 127.0.0.0/24');
    expect(currentRow.text()).toContain('UA hash abcdef123456');
    expect(currentRow.text()).toContain('Created');
    expect(currentRow.text()).toContain('issued');
    expect(currentRow.text()).toContain('expires');

    const currentButton = currentRow.find('[data-account-session-revoke]');
    expect(currentButton.attributes('disabled')).toBeDefined();
    expect(currentButton.attributes('title')).toBe('Use Sign out to end the current session');

    const otherRow = rows.find((row) => row.attributes('data-session-id') === 's2')!;
    expect(otherRow.attributes('data-current')).toBe('false');
    expect(otherRow.text()).toContain('Signed in ');
    expect(otherRow.find('[data-account-session-current]').exists()).toBe(false);
    expect(otherRow.find('[data-account-session-revoke]').attributes('disabled')).toBeUndefined();

    mocks.account.sessions = [
      makeSession('s9', { device_id: '', current: false }),
      makeSession('s2', { current: false }),
    ];
    mocks.account.currentFamilyId = 's9';
    await nextTick();
    const fallback = wrapper.findAll('[data-account-session-row]')[0]!;
    expect(fallback.text()).toContain('Signed in ');
    expect(fallback.attributes('data-current')).toBe('true');
    expect(fallback.find('[data-account-session-current]').exists()).toBe(true);
    expect(fallback.find('[data-account-session-revoke]').attributes('disabled')).toBeDefined();
  });

  it('shows sessions loading, empty, and error-with-retry states', async () => {
    mocks.account.sessions = [];
    mocks.account.sessionsLoading = true;
    const loading = mountTab();
    await settle();
    expect(loading.find('[data-account-sessions-loading]').exists()).toBe(true);
    expect(loading.find('[data-account-sessions-loading]').attributes('aria-busy')).toBe('true');
    expect(loading.find('[data-account-sessions-empty]').exists()).toBe(false);
    loading.unmount();

    resetMocks();
    mocks.account.sessions = [];
    mocks.account.sessionsLoading = false;
    mocks.account.sessionsError = {
      message: 'Sessions load failed',
      code: 'internal',
      requestId: 'req-s',
    };
    const errored = mountTab();
    await settle();
    const alert = errored.find('[data-account-sessions-error]');
    expect(alert.text()).toContain('Sessions load failed');
    expect(alert.text()).toContain('Request ID: req-s');
    expect(errored.find('[data-account-sessions-empty]').text()).toContain('No sessions reported.');
    mocks.account.loadSessions.mockClear();
    await click('[data-account-sessions-retry]');
    expect(mocks.account.loadSessions).toHaveBeenCalledWith(true);
  });

  it('confirms and revokes another session, keeping inline dialog errors on failure', async () => {
    const wrapper = mountTab();
    await settle();

    await click('[data-account-session-row][data-session-id="s2"] [data-account-session-revoke]');
    expect(dialogOpen()).toBe(true);
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toContain(
      'Revoke session',
    );
    expect(dialogSurfaceText()).toContain(
      'That device is signed out immediately and must authenticate again.',
    );
    expect(buttonByHook('[data-confirm-dialog-confirm]').textContent).toContain('Revoke session');

    mocks.account.revokeSession.mockResolvedValueOnce({
      ok: false,
      error: { message: 'Session revoke failed', code: 'internal', status: 500 },
    });
    await click('[data-confirm-dialog-confirm]');
    expect(mocks.account.revokeSession).toHaveBeenCalledWith('s2');
    expect(dialogOpen()).toBe(true);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Session revoke failed',
    );
    expect(wrapper.find('[data-account-sessions-feedback]').exists()).toBe(false);

    mocks.account.revokeSession.mockResolvedValueOnce({
      ok: true,
      value: { revoked: makeSession('s2', { revoked_at: 9 }) },
    });
    await click('[data-confirm-dialog-confirm]');
    expect(mocks.account.revokeSession).toHaveBeenCalledTimes(2);
    expect(dialogOpen()).toBe(false);
    expect(wrapper.find('[data-account-sessions-feedback]').text()).toContain('Session revoked.');
  });

  it('cancels revoke confirmation without calling the store', async () => {
    mountTab();
    await settle();
    await click('[data-account-session-row][data-session-id="s2"] [data-account-session-revoke]');
    expect(dialogOpen()).toBe(true);
    await click('[data-confirm-dialog-cancel]');
    expect(dialogOpen()).toBe(false);
    expect(mocks.account.revokeSession).not.toHaveBeenCalled();
  });

  it('confirms revoke-others with count copy, sends the payload, and shows plural feedback', async () => {
    mocks.account.sessions = [
      makeSession('s1', { device_id: 'dev-current', current: true }),
      makeSession('s2', { device_id: 'dev-other' }),
      makeSession('s3', { device_id: 'dev-third' }),
    ];
    mocks.account.revokeOtherSessions.mockResolvedValueOnce({ ok: true, value: { revoked: 2 } });
    const wrapper = mountTab();
    await settle();

    expect(buttonByHook('[data-account-revoke-others]').disabled).toBe(false);
    await click('[data-account-revoke-others]');
    expect(dialogOpen()).toBe(true);
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toContain(
      'Revoke other sessions',
    );
    expect(dialogSurfaceText()).toContain(
      'Revoke 2 other sessions? Every other device is signed out immediately; this session stays active.',
    );
    expect(buttonByHook('[data-confirm-dialog-confirm]').textContent).toContain('Revoke others');

    await click('[data-confirm-dialog-confirm]');
    expect(mocks.account.revokeOtherSessions).toHaveBeenCalledTimes(1);
    expect(mocks.account.revokeOtherSessions).toHaveBeenCalledWith();
    expect(dialogOpen()).toBe(false);
    expect(wrapper.find('[data-account-sessions-feedback]').text()).toContain(
      'Revoked 2 other sessions.',
    );
  });

  it('uses singular revoke-others copy, disables with no other sessions, and surfaces errors inline', async () => {
    const wrapper = mountTab();
    await settle();

    mocks.account.revokeOtherSessions.mockResolvedValueOnce({
      ok: false,
      error: { message: 'Revoke others failed', code: 'internal', status: 500 },
    });
    await click('[data-account-revoke-others]');
    expect(dialogSurfaceText()).toContain('Revoke 1 other session?');
    await click('[data-confirm-dialog-confirm]');
    expect(dialogOpen()).toBe(true);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Revoke others failed',
    );
    await click('[data-confirm-dialog-cancel]');
    expect(dialogOpen()).toBe(false);

    mocks.account.sessions = [makeSession('s1', { current: true })];
    mocks.account.currentFamilyId = 's1';
    await nextTick();
    expect(buttonByHook('[data-account-revoke-others]').disabled).toBe(true);
    expect(wrapper.find('[data-account-sessions-feedback]').exists()).toBe(false);
  });

  it('refreshes the sessions list via loadSessions(true)', async () => {
    mountTab();
    await settle();
    mocks.account.loadSessions.mockClear();
    await click('[data-account-sessions-refresh]');
    expect(mocks.account.loadSessions).toHaveBeenCalledWith(true);
  });
});

describe('SettingsAccountTab sign out', () => {
  it('hides sign-out with a visible auto-login note for the sole passwordless account', async () => {
    const passwordless = makeAccount({ has_password: false });
    mocks.account.account = passwordless;
    mocks.session.account = passwordless;
    mocks.session.userCount = 1;
    mocks.session.loginRequired = false;
    mocks.session.autoLogin = true;
    mocks.session.authStatus = makeAuthStatus({
      login_required: false,
      auto_login: true,
      user_count: 1,
    });
    const wrapper = mountTab();
    await settle();

    expect(document.body.querySelector('[data-account-signout]')).toBeNull();
    expect(wrapper.find('[data-account-signout-hidden]').text()).toContain(
      'Auto-login is active while this is the only account and it has no password; sign out is hidden.',
    );
    expect(detailValue(wrapper, 'Auth')).toBe('Single user - auto-login on this machine');
    expect(detailValue(wrapper, 'Password')).toBe('not set (auto-login local account)');
  });

  it('shows sign-out when logout is available, calls the store, and renders inline errors', async () => {
    const wrapper = mountTab();
    await settle();
    expect(buttonByHook('[data-account-signout]')).toBeDefined();

    mocks.session.logout.mockImplementationOnce(async () => {
      mocks.session.error = { message: 'Logout failed', code: 'internal', requestId: 'req-l' };
      return false;
    });
    await click('[data-account-signout]');
    expect(mocks.session.clearError).toHaveBeenCalledTimes(1);
    expect(mocks.session.logout).toHaveBeenCalledTimes(1);
    const alert = wrapper.find('[data-account-signout-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Logout failed');
    expect(alert.text()).toContain('Request ID: req-l');

    mocks.session.logout.mockResolvedValueOnce(true);
    await click('[data-account-signout]');
    expect(mocks.session.logout).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-account-signout-error]').exists()).toBe(false);
  });
});

describe('SettingsAccountTab profile reset', () => {
  it('describes reset scope and defaults both keep options to true', async () => {
    const wrapper = mountTab();
    await settle();
    const card = wrapper.find('[data-account-reset-profile]');
    expect(card.text()).toContain('universes, characters, lorebooks, promptbook entries, and quick replies');
    expect(card.text()).toContain('compression, image, scroll, and queue settings');
    expect(card.text()).toContain('UI-state preferences');
    expect(card.text()).toContain('Credentials (connections and secrets) are kept by default');
    expect(card.text()).toContain('account credentials are never affected');
    expect(card.text()).toContain('Keep connections');
    expect(card.text()).toContain('Keep secrets');

    const boxes = wrapper.findAllComponents(UCheckbox) as any[];
    expect(boxes).toHaveLength(2);
    expect(boxes.map((box) => box.props('modelValue'))).toEqual([true, true]);
  });

  it('confirms reset with kept credentials and sends keep=true/true', async () => {
    const wrapper = mountTab();
    await settle();

    await click('[data-account-reset-open]');
    expect(dialogOpen()).toBe(true);
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toContain(
      'Reset profile',
    );
    const message = dialogSurfaceText();
    expect(message).toContain('Reset this profile?');
    expect(message).toContain('profile config overrides, guided overrides, and seeded defaults');
    expect(message).toContain(
      'libraries: universes, characters, lorebooks, promptbook entries, and quick replies',
    );
    expect(message).toContain('compression, image, scroll, and queue settings');
    expect(message).toContain('UI-state preferences');
    expect(message).toContain('API connections and connection roles are kept');
    expect(message).toContain('API secrets are kept');
    expect(message).toContain('Account credentials are unaffected');
    expect(message).not.toContain('all API connections and connection role assignments');
    expect(message).not.toContain('all API secrets and their API references');
    expect(buttonByHook('[data-confirm-dialog-confirm]').textContent).toContain('Reset profile');

    await click('[data-confirm-dialog-confirm]');
    expect(mocks.account.resetProfile).toHaveBeenCalledTimes(1);
    expect(mocks.account.resetProfile).toHaveBeenCalledWith(true, true);
    expect(dialogOpen()).toBe(false);
    expect(wrapper.find('[data-account-reset-feedback]').text()).toContain(
      'Profile reset complete. Defaults were reapplied; this window refreshed its data.',
    );
  });

  it('names connections as deleted and sends keep=false/true when connections are unchecked', async () => {
    const wrapper = mountTab();
    await settle();

    (wrapper.findAllComponents(UCheckbox) as any[])[0]!.vm.$emit('update:modelValue', false);
    await nextTick();
    expect((wrapper.findAllComponents(UCheckbox) as any[])[0]!.props('modelValue')).toBe(false);

    await click('[data-account-reset-open]');
    const message = dialogSurfaceText();
    expect(message).toContain('- all API connections and connection role assignments');
    expect(message).not.toContain('all API secrets and their API references');
    expect(message).not.toContain('API connections and connection roles are kept');
    expect(message).toContain('API secrets are kept');
    expect(message).toContain('Account credentials are unaffected');

    await click('[data-confirm-dialog-confirm]');
    expect(mocks.account.resetProfile).toHaveBeenCalledWith(false, true);
  });

  it('adds connections and secrets to deleted content and sends keep=false/false when both are unchecked', async () => {
    const wrapper = mountTab();
    await settle();

    const initialBoxes = wrapper.findAllComponents(UCheckbox) as any[];
    initialBoxes[0]!.vm.$emit('update:modelValue', false);
    initialBoxes[1]!.vm.$emit('update:modelValue', false);
    await nextTick();
    const boxes = wrapper.findAllComponents(UCheckbox) as any[];
    expect(boxes.map((box) => box.props('modelValue'))).toEqual([false, false]);

    await click('[data-account-reset-open]');
    const message = dialogSurfaceText();
    expect(message).toContain('- all API connections and connection role assignments');
    expect(message).toContain('- all API secrets and their API references');
    expect(message).not.toContain('API connections and connection roles are kept');
    expect(message).not.toContain('API secrets are kept');
    expect(message).toContain('Connections and secrets are cleared.');
    expect(message).toContain('Account credentials are unaffected');

    await click('[data-confirm-dialog-confirm]');
    expect(mocks.account.resetProfile).toHaveBeenCalledWith(false, false);
  });

  it('keeps the reset confirmation open with an inline error on failure and clears it on cancel', async () => {
    mocks.account.resetProfile.mockResolvedValueOnce({
      ok: false,
      error: { message: 'Profile reset failed', code: 'internal', status: 500 },
    });
    const wrapper = mountTab();
    await settle();

    await click('[data-account-reset-open]');
    await click('[data-confirm-dialog-confirm]');
    expect(dialogOpen()).toBe(true);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Profile reset failed',
    );
    expect(wrapper.find('[data-account-reset-feedback]').exists()).toBe(false);

    mocks.account.resetProfile.mockClear();
    await click('[data-confirm-dialog-cancel]');
    expect(dialogOpen()).toBe(false);
    expect(mocks.account.resetProfile).not.toHaveBeenCalled();
  });
});
