import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  setup: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  inviteAccept: vi.fn(),
  status: vi.fn(),
  stepUp: vi.fn(),
  statusSubject: null as null | { next: (value: any) => void },
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject } = await import('rxjs');
  const account = {
    id: 'acc:1',
    username: 'local',
    is_admin: true,
    active: true,
    has_password: false,
    idle_logout_minutes: 0,
    ui: '',
    media_limit_bytes: 0,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
  const liveStatus = {
    state: 'authenticated',
    capabilities: null,
    authStatus: {
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: false,
      auto_login: true,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
      account,
    },
    account,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 2,
  };
  const subject = new BehaviorSubject(liveStatus);
  mocks.statusSubject = subject;
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      isSupported: () => true,
      connect: vi.fn(async () => ({
        state: 'needs_setup',
        capabilities: null,
        authStatus: {
          mode: 'single',
          has_accounts: false,
          user_count: 0,
          login_required: false,
          auto_login: false,
          setup_allowed: true,
          authenticated: false,
          step_up_required: false,
        },
        account: null,
        authMode: 'single',
        hasAccounts: false,
        setupAllowed: true,
        needsSetup: true,
        error: null,
        online: true,
        updatedAt: 1,
      })),
      status$: subject.asObservable(),
      nudgeOutbox: vi.fn(),
      auth: {
        setup: mocks.setup,
        login: mocks.login,
        logout: mocks.logout,
        inviteAccept: mocks.inviteAccept,
        status: mocks.status,
        stepUp: mocks.stepUp,
      },
    },
  };
});

import { useSessionStore } from '../session';

function sessionResponse(hasPassword: boolean) {
  return {
    account: {
      id: 'acc:1',
      username: 'local',
      is_admin: true,
      active: true,
      has_password: hasPassword,
      created_at: 1,
      updated_at: 1,
      revision: 1,
    },
    access_expires_at: 1000,
    refresh_expires_at: 2000,
  };
}

function pushStatus(overrides: Record<string, unknown>): void {
  const account = {
    id: 'acc:1',
    username: 'local',
    is_admin: true,
    active: true,
    has_password: false,
    idle_logout_minutes: 0,
    ui: '',
    media_limit_bytes: 0,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
  mocks.statusSubject?.next({
    state: 'authenticated',
    capabilities: null,
    authStatus: {
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: false,
      auto_login: true,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
      account,
    },
    account,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 2,
    ...overrides,
  });
}

describe('session store derived auth payloads', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    pushStatus({});
  });

  it('exposes derived single passwordless auto-login status without singleAccountId', () => {
    const session = useSessionStore();
    expect(session.authMode).toBe('single');
    expect(session.loginRequired).toBe(false);
    expect(session.autoLogin).toBe(true);
    expect(session.userCount).toBe(1);
    expect(session.authenticated).toBe(true);
    expect((session as unknown as { singleAccountId?: string }).singleAccountId).toBeUndefined();
  });

  it('exposes derived multi-user status fields from AuthStatusResponse', () => {
    const account = {
      id: 'acc:1',
      username: 'admin',
      is_admin: true,
      active: true,
      has_password: true,
      idle_logout_minutes: 0,
      ui: '',
      media_limit_bytes: 0,
      created_at: 1,
      updated_at: 1,
      revision: 2,
    };
    pushStatus({
      authStatus: {
        mode: 'multi',
        has_accounts: true,
        user_count: 2,
        login_required: true,
        auto_login: false,
        setup_allowed: false,
        authenticated: true,
        step_up_required: false,
        account,
      },
      account,
      authMode: 'multi',
      updatedAt: 3,
    });
    const session = useSessionStore();
    expect(session.authMode).toBe('multi');
    expect(session.loginRequired).toBe(true);
    expect(session.autoLogin).toBe(false);
    expect(session.userCount).toBe(2);
  });

  it('derives stepUpRequired from the step_up state or the authStatus flag', () => {
    const session = useSessionStore();
    expect(session.stepUpRequired).toBe(false);

    pushStatus({ state: 'step_up' });
    expect(session.stepUpRequired).toBe(true);

    const drifted = {
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: true,
      auto_login: false,
      setup_allowed: false,
      authenticated: false,
      step_up_required: true,
    };
    pushStatus({ state: 'step_up', authStatus: drifted, account: null });
    expect(session.stepUpRequired).toBe(true);
    // Unknown/null account stays permissive (blank allowed + passwordless hint).
    expect(session.stepUpPasswordRequired).toBe(false);

    pushStatus({
      state: 'step_up',
      authStatus: drifted,
      account: {
        id: 'acc:1',
        username: 'local',
        is_admin: true,
        active: true,
        has_password: true,
        idle_logout_minutes: 0,
        ui: '',
        media_limit_bytes: 0,
        created_at: 1,
        updated_at: 1,
        revision: 1,
      },
    });
    expect(session.stepUpPasswordRequired).toBe(true);

    pushStatus({ state: 'anonymous', authStatus: drifted, account: null });
    expect(session.stepUpRequired).toBe(true);
    expect(session.stepUpPasswordRequired).toBe(false);

    pushStatus({
      state: 'anonymous',
      authStatus: { ...drifted, step_up_required: false },
      account: null,
    });
    expect(session.stepUpRequired).toBe(false);
  });

  it('omits the password field for blank setup and sends it when provided', async () => {
    mocks.setup.mockResolvedValue(sessionResponse(false));
    const session = useSessionStore();
    const account = await session.setup('local', '');
    expect(account?.has_password).toBe(false);
    expect(mocks.setup).toHaveBeenCalledWith({ username: 'local' });

    mocks.setup.mockResolvedValue(sessionResponse(true));
    await session.setup('admin', 'password123');
    expect(mocks.setup).toHaveBeenCalledWith({ username: 'admin', password: 'password123' });
  });

  it('sends login and invitation payloads', async () => {
    mocks.login.mockResolvedValue(sessionResponse(true));
    mocks.inviteAccept.mockResolvedValue(sessionResponse(true));
    const session = useSessionStore();
    await session.login('admin', 'password123');
    expect(mocks.login).toHaveBeenCalledWith({ username: 'admin', password: 'password123' });
    await session.inviteAccept('tok', 'bobpassword');
    expect(mocks.inviteAccept).toHaveBeenCalledWith({ token: 'tok', password: 'bobpassword' });
  });

  it('keeps logout wired through the worker RPC', async () => {
    mocks.logout.mockResolvedValue({ left: null });
    const session = useSessionStore();
    expect(await session.logout()).toEqual({ left: null });
    expect(mocks.logout).toHaveBeenCalledTimes(1);
  });

  it('applies the auth.status response before a live status push arrives', async () => {
    const session = useSessionStore();
    expect(session.stepUpRequired).toBe(false);
    expect(session.stepUpPasswordRequired).toBe(false);
    mocks.status.mockResolvedValueOnce({
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: true,
      auto_login: false,
      setup_allowed: false,
      authenticated: false,
      step_up_required: true,
      account: {
        id: 'acc:1',
        username: 'local',
        is_admin: true,
        active: true,
        has_password: true,
        idle_logout_minutes: 0,
        ui: '',
        media_limit_bytes: 0,
        created_at: 1,
        updated_at: 1,
        revision: 1,
      },
    });
    const response = await session.refreshStatus();
    expect(response?.step_up_required).toBe(true);
    expect(session.authStatus?.step_up_required).toBe(true);
    expect(session.stepUpRequired).toBe(true);
    expect(session.stepUpPasswordRequired).toBe(true);
  });
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

describe('session store first setup', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.setup.mockReset();
    mocks.status.mockReset();
  });

  it('goes on when the account exists already, and keeps a real refusal', async () => {
    const session = useSessionStore();
    const taken = { message: 'setup has already been completed', code: 'conflict', status: 409 };
    mocks.setup.mockRejectedValueOnce(taken);
    mocks.status.mockResolvedValueOnce({ has_accounts: true, authenticated: true });
    await session.setup('admin', '');
    expect(session.error).toBeNull();

    mocks.setup.mockRejectedValueOnce({ message: 'the address is in use', code: 'conflict', status: 409 });
    mocks.status.mockResolvedValueOnce({ has_accounts: false, authenticated: false });
    await session.setup('admin', '');
    expect(session.error?.message).toBe('the address is in use');

    mocks.setup.mockRejectedValueOnce({ message: 'Network error: x', code: 'network', status: 0, network: true });
    mocks.status.mockResolvedValueOnce({ has_accounts: true, authenticated: true });
    await session.setup('admin', '');
    expect(session.error).toBeNull();
  });
});

describe('session store step-up prompt', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.stepUp.mockReset();
    mocks.logout.mockReset();
    mocks.logout.mockResolvedValue({ left: null });
    mocks.login.mockReset();
    mocks.setup.mockReset();
    mocks.inviteAccept.mockReset();
    mocks.status.mockReset();
    pushStatus({});
  });

  it('derives password requirements from the account has_password flag', () => {
    const session = useSessionStore();
    expect(session.stepUpPasswordRequired).toBe(false);
    pushStatus({
      account: {
        id: 'acc:1',
        username: 'local',
        is_admin: true,
        active: true,
        has_password: true,
        idle_logout_minutes: 0,
        ui: '',
        media_limit_bytes: 0,
        created_at: 1,
        updated_at: 1,
        revision: 1,
      },
    });
    expect(session.stepUpPasswordRequired).toBe(true);
  });

  it('validates a required password in submitStepUp without an RPC', async () => {
    const session = useSessionStore();
    pushStatus({
      account: {
        id: 'acc:1',
        username: 'local',
        is_admin: true,
        active: true,
        has_password: true,
        idle_logout_minutes: 0,
        ui: '',
        media_limit_bytes: 0,
        created_at: 1,
        updated_at: 1,
        revision: 1,
      },
    });
    expect(session.stepUpPasswordRequired).toBe(true);
    const waiting = session.requireStepUp();
    await expect(session.submitStepUp('')).resolves.toBe(false);
    expect(mocks.stepUp).not.toHaveBeenCalled();
    expect(session.stepUpOpen).toBe(true);
    expect(session.stepUpError).toMatchObject({ message: 'Enter a password.' });
    session.clearStepUpError();
    expect(session.stepUpError).toBeNull();
    mocks.stepUp.mockResolvedValueOnce({ step_up: true });
    await expect(session.submitStepUp('secret')).resolves.toBe(true);
    await expect(waiting).resolves.toBe(true);
  });

  it('opens one prompt and resolves all concurrent waiters on verified submit', async () => {
    const session = useSessionStore();
    const first = session.requireStepUp();
    const second = session.requireStepUp();
    expect(session.stepUpOpen).toBe(true);
    expect(session.stepUpBusy).toBe(false);
    expect(session.stepUpError).toBeNull();

    mocks.stepUp.mockResolvedValueOnce({ step_up: true });
    await expect(session.submitStepUp('')).resolves.toBe(true);
    expect(mocks.stepUp).toHaveBeenCalledTimes(1);
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: '' });
    expect(session.stepUpOpen).toBe(false);
    expect(session.stepUpBusy).toBe(false);
    expect(session.stepUpError).toBeNull();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
  });

  it('keeps the prompt open with stepUpError on a wrong password', async () => {
    const session = useSessionStore();
    const waiting = session.requireStepUp();
    let settled: boolean | null = null;
    void waiting.then((value) => {
      settled = value;
    });
    mocks.stepUp.mockRejectedValueOnce({
      status: 403,
      code: 'forbidden',
      message: 'Wrong password',
    });
    await expect(session.submitStepUp('bad')).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(true);
    expect(session.stepUpBusy).toBe(false);
    expect(session.stepUpError).toMatchObject({ code: 'forbidden', message: 'Wrong password' });
    await flushMicrotasks();
    expect(settled).toBeNull();

    mocks.stepUp.mockResolvedValueOnce({ step_up: true });
    await expect(session.submitStepUp('right')).resolves.toBe(true);
    await expect(waiting).resolves.toBe(true);
    expect(session.stepUpError).toBeNull();
  });

  it('ignores reentrant submits while a verification is busy', async () => {
    const session = useSessionStore();
    let release!: (value: unknown) => void;
    mocks.stepUp.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const pending = session.submitStepUp('secret');
    expect(session.stepUpBusy).toBe(true);
    await expect(session.submitStepUp('secret')).resolves.toBe(false);
    expect(mocks.stepUp).toHaveBeenCalledTimes(1);
    release({ step_up: true });
    await expect(pending).resolves.toBe(true);
    expect(session.stepUpBusy).toBe(false);
  });

  it('cancels the prompt resolving waiting callers false', async () => {
    const session = useSessionStore();
    const waiting = session.requireStepUp();
    session.cancelStepUp();
    await expect(waiting).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);
    expect(session.stepUpError).toBeNull();
  });

  it('logout cancels a pending step-up prompt and resolves waiters false', async () => {
    const session = useSessionStore();
    const waiting = session.requireStepUp();
    expect(session.stepUpOpen).toBe(true);
    await expect(session.logout()).resolves.toEqual({ left: null });
    await expect(waiting).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);
    expect(session.stepUpError).toBeNull();
    expect(mocks.logout).toHaveBeenCalledTimes(1);
  });

  it('cancels local step-up and resolves waiters false even when logout fails', async () => {
    const session = useSessionStore();
    const waiting = session.requireStepUp();
    mocks.logout.mockRejectedValueOnce(new Error('Network down'));
    await expect(session.logout()).resolves.toBeNull();
    await expect(waiting).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);
    expect(session.stepUpError).toBeNull();
    expect(session.error?.message).toBe('Network down');
  });

  it('force-cancels local step-up while a verification RPC is busy and ignores its late result', async () => {
    const session = useSessionStore();
    const waiting = session.requireStepUp();
    let release!: (value: unknown) => void;
    mocks.stepUp.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const pending = session.submitStepUp('secret');
    expect(session.stepUpBusy).toBe(true);
    await expect(session.logout()).resolves.toEqual({ left: null });
    await expect(waiting).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);
    expect(session.stepUpBusy).toBe(false);
    release({ step_up: true });
    await expect(pending).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);
    expect(mocks.stepUp).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending prompt when the session leaves or switches accounts', async () => {
    const session = useSessionStore();
    const first = session.requireStepUp();
    pushStatus({
      state: 'anonymous',
      authStatus: {
        mode: 'single',
        has_accounts: true,
        user_count: 1,
        login_required: true,
        auto_login: false,
        setup_allowed: false,
        authenticated: false,
        step_up_required: false,
      },
      account: null,
    });
    await flushMicrotasks();
    await expect(first).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);

    pushStatus({});
    const second = session.requireStepUp();
    pushStatus({
      account: {
        id: 'acc:2',
        username: 'other',
        is_admin: true,
        active: true,
        has_password: false,
        idle_logout_minutes: 0,
        ui: '',
        media_limit_bytes: 0,
        created_at: 1,
        updated_at: 1,
        revision: 1,
      },
    });
    await flushMicrotasks();
    await expect(second).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);
  });

  it('login success cancels any stale step-up prompt and waiters', async () => {
    const session = useSessionStore();
    const waiting = session.requireStepUp();
    mocks.login.mockResolvedValueOnce(sessionResponse(false));
    await expect(session.login('local', 'password123')).resolves.toMatchObject({
      username: 'local',
    });
    await expect(waiting).resolves.toBe(false);
    expect(session.stepUpOpen).toBe(false);
  });

  it('runWithStepUp retries exactly once after verified step-up', async () => {
    const session = useSessionStore();
    const stepError = { status: 403, code: 'step_up_required', message: 'Verify your session' };
    const fn = vi.fn().mockRejectedValueOnce(stepError).mockResolvedValueOnce('done');
    const promise = session.runWithStepUp(fn);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    mocks.stepUp.mockResolvedValueOnce({ step_up: true });
    await expect(session.submitStepUp('secret')).resolves.toBe(true);
    await expect(promise).resolves.toBe('done');
    expect(fn).toHaveBeenCalledTimes(2);
    expect(mocks.stepUp).toHaveBeenCalledTimes(1);
  });

  it('runWithStepUp rethrows the original error when step-up is cancelled', async () => {
    const session = useSessionStore();
    const stepError = { status: 403, code: 'step_up_required', message: 'Verify your session' };
    const fn = vi.fn().mockRejectedValue(stepError);
    const promise = session.runWithStepUp(fn);
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    session.cancelStepUp();
    await expect(promise).rejects.toBe(stepError);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(mocks.stepUp).not.toHaveBeenCalled();
  });

  it('runWithStepUp propagates a second failure without re-prompting', async () => {
    const session = useSessionStore();
    const secondError = { status: 403, code: 'step_up_required', message: 'Verify again' };
    const fn = vi
      .fn()
      .mockRejectedValueOnce({ status: 403, code: 'step_up_required', message: 'Verify' })
      .mockRejectedValueOnce(secondError);
    const promise = session.runWithStepUp(fn);
    await flushMicrotasks();
    mocks.stepUp.mockResolvedValueOnce({ step_up: true });
    await expect(session.submitStepUp('secret')).resolves.toBe(true);
    await expect(promise).rejects.toBe(secondError);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(session.stepUpOpen).toBe(false);
    expect(mocks.stepUp).toHaveBeenCalledTimes(1);
  });

  it('runWithStepUp rethrows non-step-up errors without prompting', async () => {
    const session = useSessionStore();
    const conflict = { status: 409, code: 'conflict', message: 'conflict' };
    const fn = vi.fn().mockRejectedValue(conflict);
    await expect(session.runWithStepUp(fn)).rejects.toBe(conflict);
    expect(session.stepUpOpen).toBe(false);
    expect(mocks.stepUp).not.toHaveBeenCalled();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
