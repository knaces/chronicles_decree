import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  setup: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  inviteAccept: vi.fn(),
  status: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { of } = await import('rxjs');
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
  return {
    sync: {
      isSupported: () => true,
      connect: vi.fn(async () => ({
        state: 'needs_setup',
        capabilities: null,
        authStatus: {
          mode: 'single',
          has_accounts: false,
          setup_allowed: true,
          authenticated: false,
          single_account_id: '',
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
      status$: of({
        state: 'authenticated',
        capabilities: null,
        authStatus: {
          mode: 'single',
          has_accounts: true,
          setup_allowed: false,
          authenticated: true,
          single_account_id: 'acc:1',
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
      }),
      nudgeOutbox: vi.fn(),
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

describe('session store auth-mode payloads', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('exposes the single-mode designated account and setup/auth mode', () => {
    const session = useSessionStore();
    expect(session.authMode).toBe('single');
    expect(session.singleAccountId).toBe('acc:1');
    expect(session.authenticated).toBe(true);
  });

  it('omits the password field for single-mode passwordless setup', async () => {
    mocks.setup.mockResolvedValue(sessionResponse(false));
    const session = useSessionStore();
    const account = await session.setup('local', '');
    expect(account?.has_password).toBe(false);
    expect(mocks.setup).toHaveBeenCalledWith({ username: 'local' });
  });

  it('sends the password field for multi setup/login/invitations', async () => {
    mocks.setup.mockResolvedValue(sessionResponse(true));
    mocks.login.mockResolvedValue(sessionResponse(true));
    mocks.inviteAccept.mockResolvedValue(sessionResponse(true));
    const session = useSessionStore();
    await session.setup('admin', 'password123');
    expect(mocks.setup).toHaveBeenCalledWith({ username: 'admin', password: 'password123' });
    await session.login('admin', 'password123');
    expect(mocks.login).toHaveBeenCalledWith({ username: 'admin', password: 'password123' });
    await session.inviteAccept('tok', 'bobpassword');
    expect(mocks.inviteAccept).toHaveBeenCalledWith({ token: 'tok', password: 'bobpassword' });
  });

  it('keeps logout wired through the worker RPC', async () => {
    mocks.logout.mockResolvedValue({});
    const session = useSessionStore();
    expect(await session.logout()).toBe(true);
    expect(mocks.logout).toHaveBeenCalledTimes(1);
  });
});
