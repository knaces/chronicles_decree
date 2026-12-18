import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  setup: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  inviteAccept: vi.fn(),
  status: vi.fn(),
  stepUp: vi.fn(),
  clear: vi.fn(),
  statusSubject: null as null | { next: (value: any) => void },
}));

vi.mock('@/sync', async () => {
  const { BehaviorSubject } = await import('rxjs');
  const account = {
    id: 'acc:1',
    username: 'local',
    is_admin: true,
    active: true,
    has_password: false,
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
      account: {
        password: {
          change: vi.fn(async () => ({})),
          clear: mocks.clear,
        },
      },
      auth: {
        setup: mocks.setup,
        login: mocks.login,
        logout: mocks.logout,
        inviteAccept: mocks.inviteAccept,
        status: mocks.status,
        stepUp: mocks.stepUp,
        account: vi.fn(async () => account),
        refresh: vi.fn(),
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

  it('clears the current password through the account RPC', async () => {
    mocks.clear.mockResolvedValue({});
    const session = useSessionStore();
    expect(await session.clearPassword('currentpass')).toBe(true);
    expect(mocks.clear).toHaveBeenCalledWith({ current_password: 'currentpass' });
    expect(await session.clearPassword('')).toBe(true);
    expect(mocks.clear).toHaveBeenLastCalledWith({});
  });

  it('keeps logout wired through the worker RPC', async () => {
    mocks.logout.mockResolvedValue({});
    const session = useSessionStore();
    expect(await session.logout()).toBe(true);
    expect(mocks.logout).toHaveBeenCalledTimes(1);
  });
});
