// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import type { Router } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({ session: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const session = reactive({
    error: null as {
      message: string;
      code?: string;
      status?: number;
      retryAfter?: number;
    } | null,
    loading: false,
    stepUpBusy: false,
    stepUpError: null as {
      message: string;
      code?: string;
      status?: number;
      retryAfter?: number;
    } | null,
    stepUpPasswordRequired: true,
    needsSetup: false,
    setupCodeRequired: false,
    serverSetup: null as unknown,
    autoLogin: false,
    refreshStatus: vi.fn(async () => null),
    askAgain: vi.fn(),
    opening: false,
    state: 'anonymous',
    statusError: null as unknown,
    clearError: vi.fn(() => {
      session.error = null;
    }),
    clearStepUpError: vi.fn(() => {
      session.stepUpError = null;
    }),
    login: vi.fn(async () => null),
    setup: vi.fn(async () => null),
    inviteAccept: vi.fn(async () => null),
    submitStepUp: vi.fn(async () => false),
    logout: vi.fn(async () => true),
  });
  mocks.session = session;
  return { useSessionStore: () => session, useLogoutStore: () => ({ logOut: () => session.logout() }) };
});

import AuthView from '../AuthView.vue';

enableAutoUnmount(afterEach);

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', component: { template: '<div />' }, meta: { authMode: 'login' } },
      { path: '/setup', component: { template: '<div />' }, meta: { authMode: 'setup' } },
      {
        path: '/invite/:token?',
        component: { template: '<div />' },
        meta: { authMode: 'invite' },
      },
      { path: '/step-up', component: { template: '<div />' }, meta: { authMode: 'step_up' } },
      { path: '/', component: { template: '<div />' } },
    ],
  });
}

async function mountAuth(path: string) {
  const router = makeRouter();
  await router.push(path);
  await router.isReady();
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [router] },
    slots: { default: () => h(AuthView) },
    attachTo: document.body,
  });
  await flushPromises();
  return { app, router };
}

async function submit(app: ReturnType<typeof mount>) {
  await app.find('form').trigger('submit');
  await flushPromises();
}

function button(app: ReturnType<typeof mount>, text: string) {
  return app.findAll('button').find((entry) => entry.text().trim() === text);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.error = null;
  mocks.session.stepUpError = null;
  mocks.session.loading = false;
  mocks.session.stepUpBusy = false;
  mocks.session.stepUpPasswordRequired = true;
  mocks.session.needsSetup = false;
  mocks.session.serverSetup = null;
  mocks.session.autoLogin = false;
  mocks.session.login.mockResolvedValue(null);
  mocks.session.setup.mockResolvedValue(null);
  mocks.session.inviteAccept.mockResolvedValue(null);
  mocks.session.submitStepUp.mockResolvedValue(false);
  mocks.session.logout.mockResolvedValue(true);
  document.body.innerHTML = '';
});

describe('AuthView rendering', () => {
  it('renders the login screen with username/password fields and the setup hint', async () => {
    mocks.session.needsSetup = true;
    const { app } = await mountAuth('/login');
    expect(app.find('main[data-view="auth"]').exists()).toBe(true);
    expect(app.get('h1').text()).toBe('Log in');
    expect(app.find('input[name="username"]').exists()).toBe(true);
    expect(app.find('input[name="password"]').attributes('type')).toBe('password');
    expect(app.find('input[name="confirm-password"]').exists()).toBe(false);
    expect(app.find('a[href="/setup"]').exists()).toBe(true);
    expect(app.find('[data-auth-different-account]').exists()).toBe(false);
    expect(button(app, 'Log in')).toBeDefined();
  });

  it('says that the app opens by itself while the profile is slow, without a technical text', async () => {
    vi.useFakeTimers();
    try {
      const { app } = await mountAuth('/setup');
      mocks.session.opening = true;
      mocks.session.error = { message: 'account.get timed out after 6000ms', code: 'boot_timeout' };
      await vi.advanceTimersByTimeAsync(600);
      expect(app.get('[data-auth-opening]').text()).toContain('Your account is ready.');
      expect(app.find('button[type="submit"]').exists()).toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(app.find('[data-auth-opening-slow]').exists()).toBe(true);
      expect(app.text()).not.toContain('account.get');
      mocks.session.opening = false;
      await vi.advanceTimersByTimeAsync(10);
      expect(app.text()).toContain('The server does not answer.');
    } finally {
      vi.useRealTimers();
      mocks.session.opening = false;
      mocks.session.error = null;
    }
  });

  it('stops waiting and says why when the data of the account cannot be opened', async () => {
    mocks.session.autoLogin = true;
    mocks.session.opening = true;
    const { app } = await mountAuth('/login');
    const message = 'The data in this folder was made with an older version.';
    mocks.session.statusError = { message, code: 'not_configured', status: 503 };
    mocks.session.opening = false;
    await nextTick();
    expect(app.find('[data-auth-open-failure]').text()).toContain(message);
    expect(app.find('[data-auth-opening]').exists()).toBe(false);
    expect(app.text()).not.toContain('A password is needed here');
    await button(app, 'Try again')!.trigger('click');
    expect(mocks.session.refreshStatus).toHaveBeenCalled();
    mocks.session.autoLogin = false;
    mocks.session.statusError = null;
  });

  it('says where to set a password instead of asking for one that does not exist', async () => {
    mocks.session.autoLogin = true;
    const { app } = await mountAuth('/login');
    expect(app.get('h1').text()).toBe('A password is needed here');
    expect(app.find('input[name="password"]').exists()).toBe(false);
    expect(app.get('[data-auth-no-password]').text()).toContain('Settings, Account');

    mocks.session.refreshStatus.mockImplementationOnce(async () => {
      mocks.session.autoLogin = false;
      return null;
    });
    await app.get('[data-auth-check-again]').trigger('click');
    await flushPromises();
    expect(app.find('input[name="password"]').exists()).toBe(true);
  });

  it('renders the setup screen with optional password and confirmation fields', async () => {
    const { app } = await mountAuth('/setup');
    expect(app.text()).toContain('Set up Chronicles Decree');
    expect(app.find('input[name="username"]').exists()).toBe(true);
    expect(app.find('input[name="password"]').exists()).toBe(true);
    expect(app.find('input[name="confirm-password"]').exists()).toBe(true);
    expect(app.find('label').text()).toBeTruthy();
    expect(button(app, 'Create account')).toBeDefined();
    expect(app.find('[data-auth-different-account]').exists()).toBe(false);
  });

  it('renders the invitation screen without a username field', async () => {
    const { app } = await mountAuth('/invite/tok-1');
    expect(app.text()).toContain('Accept invitation');
    expect(app.find('input[name="username"]').exists()).toBe(false);
    expect(app.find('input[name="password"]').exists()).toBe(true);
    expect(app.find('input[name="confirm-password"]').exists()).toBe(true);
    expect(button(app, 'Activate account')).toBeDefined();
    expect(app.find('[data-auth-different-account]').exists()).toBe(false);
  });

  it('renders the step-up screen with the different-account action only there', async () => {
    const { app } = await mountAuth('/step-up');
    expect(app.text()).toContain('Verify your session');
    expect(app.find('input[name="username"]').exists()).toBe(false);
    expect(app.find('input[name="password"]').exists()).toBe(true);
    expect(app.find('input[name="confirm-password"]').exists()).toBe(false);
    expect(button(app, 'Verify session')).toBeDefined();
    expect(app.find('[data-auth-different-account]').exists()).toBe(true);
    expect(app.find('[data-auth-different-account]').text()).toBe('Use a different account');
    // 44px touch targets on auth actions.
    expect(button(app, 'Verify session')?.classes()).toContain('touch-target');
    expect(app.find('[data-auth-different-account]').classes()).toContain('touch-target');
  });
});

describe('AuthView validation', () => {
  it('validates login fields and clears errors on input', async () => {
    const { app } = await mountAuth('/login');
    await submit(app);
    expect(app.text()).toContain('Enter a username.');
    expect(mocks.session.login).not.toHaveBeenCalled();

    await app.find('input[name="username"]').setValue('  admin  ');
    expect(app.text()).not.toContain('Enter a username.');
    await submit(app);
    expect(app.text()).toContain('Enter a password.');

    await app.find('input[name="password"]').setValue('secret');
    await submit(app);
    expect(mocks.session.login).toHaveBeenCalledWith('admin', 'secret');
  });

  it('allows blank password setup but validates confirmation and minimum length when set', async () => {
    const { app } = await mountAuth('/setup');
    await app.find('input[name="username"]').setValue('admin');
    await submit(app);
    expect(mocks.session.setup).toHaveBeenCalledWith('admin', '', '', {});

    mocks.session.setup.mockClear();
    await app.find('input[name="password"]').setValue('short');
    await app.find('input[name="confirm-password"]').setValue('short');
    await submit(app);
    expect(app.text()).toContain('Password must be at least 8 characters.');
    expect(mocks.session.setup).not.toHaveBeenCalled();

    await app.find('input[name="password"]').setValue('longenough');
    await app.find('input[name="confirm-password"]').setValue('different');
    await submit(app);
    expect(app.text()).toContain('Passwords do not match.');
    expect(mocks.session.setup).not.toHaveBeenCalled();

    await app.find('input[name="confirm-password"]').setValue('longenough');
    await submit(app);
    expect(mocks.session.setup).toHaveBeenCalledWith('admin', 'longenough', '', {});
  });

  it('asks for the logged setup code and a password from another machine', async () => {
    mocks.session.setupCodeRequired = true;
    const { app } = await mountAuth('/setup');
    expect(app.find('[data-auth-setup-code]').exists()).toBe(true);
    expect(app.text()).toContain("server's log");

    await app.find('input[name="username"]').setValue('admin');
    await submit(app);
    expect(app.text()).toContain('Enter the setup code');

    await app.find('input[name="setup-code"]').setValue(' abc234 ');
    await submit(app);
    expect(app.text()).toContain('Enter a password.');
    expect(mocks.session.setup).not.toHaveBeenCalled();

    await app.find('input[name="password"]').setValue('longenough');
    await app.find('input[name="confirm-password"]').setValue('longenough');
    await submit(app);
    expect(mocks.session.setup).toHaveBeenCalledWith('admin', 'longenough', 'abc234', {});
    mocks.session.setupCodeRequired = false;
  });

  it('sends the server answers with the account, and warns when the network is opened without a password', async () => {
    mocks.session.serverSetup = {
      listen: '127.0.0.1:8080',
      listen_fixed: '',
      network_address: '192.168.1.20',
      data_dir: 'C:/data',
      os: 'windows',
      remote: false,
      password_needed: false,
      meaning_allowed: false,
      server_compression: true,
      companion_used: true, companion_installed: false,
      companion_command: '',
    };
    const { app } = await mountAuth('/setup');
    await app.find('input[name="username"]').setValue('admin');
    await app.find('[data-reach-choice] [role="radio"][value="network"]').trigger('click');
    await flushPromises();
    expect(app.get('[data-reach-url]').text()).toBe('http://192.168.1.20:8080');
    expect(app.find('[data-reach-password]').exists()).toBe(true);

    await app.find('input[name="password"]').setValue('longenough');
    await app.find('input[name="confirm-password"]').setValue('longenough');
    expect(app.find('[data-reach-password]').exists()).toBe(false);
    await submit(app);
    expect(mocks.session.setup).toHaveBeenCalledWith('admin', 'longenough', '', {
      server: { listen: '0.0.0.0:8080' },
      vectors: { allowed: true },
    });
  });

  it('requires the invitation token and a confirmed password on the invite screen', async () => {
    const { app } = await mountAuth('/invite');
    await submit(app);
    expect(app.text()).toContain('This invitation link is missing its token.');
    expect(mocks.session.inviteAccept).not.toHaveBeenCalled();

    const withToken = await mountAuth('/invite/tok-1');
    await withToken.app.find('input[name="password"]').setValue('longenough');
    await withToken.app.find('input[name="confirm-password"]').setValue('longenough');
    await submit(withToken.app);
    expect(mocks.session.inviteAccept).toHaveBeenCalledWith('tok-1', 'longenough');
  });

  it('delegates step-up validation/submit to the session store and surfaces its errors, clearing on input', async () => {
    const { app } = await mountAuth('/step-up');
    await submit(app);
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('');
    expect(mocks.session.submitStepUp).toHaveBeenCalledTimes(1);
    // No duplicate view-level validation: only the store error is rendered.
    expect(app.text()).not.toContain('Enter a password.');

    mocks.session.submitStepUp.mockClear();
    mocks.session.submitStepUp.mockImplementationOnce(async () => {
      mocks.session.stepUpError = { message: 'Enter a password.' };
      return false;
    });
    await submit(app);
    expect(app.text()).toContain('Enter a password.');

    mocks.session.submitStepUp.mockClear();
    mocks.session.stepUpError = { message: 'Incorrect password.' };
    const withError = await mountAuth('/step-up');
    expect(withError.app.text()).toContain('Incorrect password.');
    await withError.app.find('input[name="password"]').setValue('secret');
    expect(mocks.session.clearStepUpError).toHaveBeenCalled();
    expect(mocks.session.stepUpError).toBeNull();

    await withError.app.find('input[name="password"]').setValue('secret');
    await submit(withError.app);
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('secret');
  });

  it('allows empty password verification and mirrors the passwordless hint when no password is set', async () => {
    mocks.session.stepUpPasswordRequired = false;
    const { app } = await mountAuth('/step-up');

    const hint = app.find('[data-auth-step-up-passwordless]');
    expect(hint.exists()).toBe(true);
    expect(hint.text()).toBe(
      'This account has no password set; leave the field empty and verify to continue.',
    );
    expect(app.text()).toContain('This account has no password set; leave the field empty and verify to continue.');
    expect(app.find('input[name="password"]').attributes('placeholder')).toBe('Password');
    expect(app.findAll('label').some((label) => label.text().includes('Password (optional)'))).toBe(
      true,
    );

    await submit(app);
    expect(app.text()).not.toContain('Enter a password.');
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('');
  });

  it('requires a password in step_up when the account has a password set, rendering the store error', async () => {
    mocks.session.stepUpPasswordRequired = true;
    const { app } = await mountAuth('/step-up');
    expect(app.find('[data-auth-step-up-passwordless]').exists()).toBe(false);
    mocks.session.submitStepUp.mockImplementationOnce(async (password: string) => {
      if (password.length === 0) {
        mocks.session.stepUpError = { message: 'Enter a password.' };
        return false;
      }
      return false;
    });
    await submit(app);
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('');
    expect(app.text()).toContain('Enter a password.');

    await app.find('input[name="password"]').setValue('secret');
    await submit(app);
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('secret');
  });

  it('aligns step-up submit disabled state with busy only', async () => {
    const { app } = await mountAuth('/step-up');
    expect(button(app, 'Verify session')?.attributes('disabled')).toBeUndefined();
    mocks.session.stepUpBusy = true;
    await flushPromises();
    expect(button(app, 'Verify session')?.attributes('disabled')).toBeDefined();
  });
});

describe('AuthView throttled wait hints', () => {
  it('shows the retry_after wait hint on throttled login and invite failures', async () => {
    mocks.session.login.mockImplementationOnce(async () => {
      mocks.session.error = {
        message: 'too many attempts; try again later',
        code: 'throttled',
        status: 429,
        retryAfter: 30,
      };
      return null;
    });
    const login = await mountAuth('/login');
    await login.app.find('input[name="username"]').setValue('admin');
    await login.app.find('input[name="password"]').setValue('secret');
    await submit(login.app);
    expect(login.app.text()).toContain('Too many attempts. Try again in 30 seconds.');
    expect(login.app.text()).not.toContain('too many attempts; try again later');

    mocks.session.error = {
      message: 'too many attempts; try again later',
      code: 'throttled',
      status: 429,
      retryAfter: 45,
    };
    const invite = await mountAuth('/invite/tok-1');
    expect(invite.app.text()).toContain('Too many attempts. Try again in 45 seconds.');
  });

  it('shows the wait hint for throttled step-up errors and falls back to the server message', async () => {
    mocks.session.stepUpError = {
      message: 'too many attempts; try again later',
      code: 'throttled',
      status: 429,
      retryAfter: 12,
    };
    const { app } = await mountAuth('/step-up');
    expect(app.text()).toContain('Too many attempts. Try again in 12 seconds.');

    mocks.session.stepUpError = {
      message: 'too many attempts; try again later',
      code: 'throttled',
      status: 429,
    };
    await flushPromises();
    expect(app.text()).toContain('too many attempts; try again later');

    mocks.session.stepUpError = { message: 'Incorrect password.', code: 'unauthorized', status: 401 };
    await flushPromises();
    expect(app.text()).toContain('Incorrect password.');
  });
});

describe('AuthView step-up different account', () => {
  it('signs out and replaces to /login on success without manual step-up error clearing', async () => {
    const { app, router } = await mountAuth('/step-up');
    await app.find('[data-auth-different-account]').trigger('click');
    await flushPromises();
    expect(mocks.session.logout).toHaveBeenCalledTimes(1);
    expect(mocks.session.clearStepUpError).not.toHaveBeenCalled();
    expect(router.currentRoute.value.path).toBe('/login');
  });

  it('stays on /step-up and shows the logout error when sign-out fails', async () => {
    mocks.session.logout.mockImplementation(async () => {
      mocks.session.error = { message: 'Unable to reach the server' };
      return false;
    });
    const { app, router } = await mountAuth('/step-up');
    await app.find('[data-auth-different-account]').trigger('click');
    await flushPromises();
    expect(mocks.session.logout).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe('/step-up');
    expect(app.text()).toContain('Unable to reach the server');
    expect(app.find('[data-auth-different-account]').attributes('disabled')).toBeUndefined();
  });

  it('does not navigate when logout throws and reports the failure', async () => {
    mocks.session.logout.mockImplementation(async () => {
      throw new Error('Network down');
    });
    const { app, router } = await mountAuth('/step-up');
    await app.find('[data-auth-different-account]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/step-up');
    expect(app.text()).toContain('Network down');
  });
});
