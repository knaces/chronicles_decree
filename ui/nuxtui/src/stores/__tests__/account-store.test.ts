import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type {
  Account,
  AccountSessionsResponse,
  AuthStatusResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileResetResponse,
  SessionInfo,
} from '@/contracts/wire.generated';
import type { DefaultsResponse } from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  accountGet: vi.fn(),
  sessionsList: vi.fn(),
  sessionsRevoke: vi.fn(),
  sessionsRevokeOthers: vi.fn(),
  passwordChange: vi.fn(),
  passwordClear: vi.fn(),
  profileReset: vi.fn(),
  authStatus: vi.fn(),
  stepUp: vi.fn(),
  configGet: vi.fn(),
  effectiveGet: vi.fn(),
  defaultsGet: vi.fn(),
  regexGet: vi.fn(),
  connectionsList: vi.fn(),
  secretsList: vi.fn(),
  apisList: vi.fn(),
  statusSubject: null as null | { next: (value: any) => void },
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'multi',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const subject = new BehaviorSubject(status);
  mocks.statusSubject = subject;
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: subject.asObservable(),
      auth: { status: mocks.authStatus, stepUp: mocks.stepUp },
      account: {
        get: mocks.accountGet,
        password: { change: mocks.passwordChange, clear: mocks.passwordClear },
        sessions: {
          list: mocks.sessionsList,
          revoke: mocks.sessionsRevoke,
          revokeOthers: mocks.sessionsRevokeOthers,
        },
      },
      profile: {
        reset: mocks.profileReset,
        config: { get: mocks.configGet },
        effective: { get: mocks.effectiveGet },
        regex: { get: mocks.regexGet, put: vi.fn() },
      },
      defaults: { get: mocks.defaultsGet },
      providers: {
        connections: { list: mocks.connectionsList },
        secrets: { list: mocks.secretsList },
        apis: { list: mocks.apisList },
      },
    },
  };
});

import { useAccountStore } from '../account';
import { useSessionStore } from '../session';
import { useSettingsStore } from '../settings';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function accountFixture(overrides: Partial<Account> = {}): Account {
  return {
    active: true,
    created_at: 1,
    has_password: true,
    id: 'acc-1',
    is_admin: true,
    revision: 1,
    updated_at: 1,
    username: 'admin',
    ...overrides,
  };
}

function sessionFixture(id: string, current = false): SessionInfo {
  return {
    bound_ip_prefix: '127.0.',
    bound_user_agent_hash: 'ua-hash',
    created_at: 1,
    current,
    device_id: `device-${id}`,
    expires_at: 100,
    generation: 1,
    grace_until: 0,
    id,
    issued_at: 1,
    revision: 1,
    revoked_at: 0,
    signing_key_id: 'key-1',
    step_up_at: 0,
    updated_at: 1,
  };
}

function sessionsResponse(
  sessions: SessionInfo[] = [sessionFixture('s1', true)],
  currentFamilyId = 's1',
): AccountSessionsResponse {
  return { current_family_id: currentFamilyId, sessions };
}

function authStatus(): AuthStatusResponse {
  return {
    authenticated: true,
    auto_login: false,
    has_accounts: true,
    login_required: true,
    mode: 'multi',
    setup_allowed: false,
    step_up_required: false,
    user_count: 2,
  };
}

function anonymousAuthStatus(): AuthStatusResponse {
  return {
    authenticated: false,
    auto_login: false,
    has_accounts: true,
    login_required: true,
    mode: 'single',
    setup_allowed: false,
    step_up_required: false,
    user_count: 1,
  };
}

function statusFixture(state: 'authenticated' | 'anonymous' = 'authenticated') {
  return {
    state,
    capabilities: null,
    authStatus: state === 'anonymous' ? anonymousAuthStatus() : null,
    account: null,
    authMode: 'multi',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: state === 'anonymous' ? 2 : 1,
  };
}

function resetSyncMocks(): void {
  for (const value of Object.values(mocks)) {
    if (typeof value === 'function') value.mockReset();
  }
  mocks.statusSubject?.next(statusFixture());
  mocks.stepUp.mockResolvedValue({ step_up: true });
  mocks.authStatus.mockResolvedValue(authStatus());
}

function configResponse(values: Record<string, unknown>, revision = 1): ProfileConfigResponse {
  return { values, revision };
}

function effectiveResponse(values: Record<string, unknown>): ProfileEffectiveResponse {
  return { values, server_compression_available: true, server_compression_ready: true };
}

function defaultsResponse(): DefaultsResponse {
  return { catalog_hash: 'hash', configs: [], defines: [], provenance: [], skipped: false };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

beforeEach(() => {
  setActivePinia(createPinia());
  resetSyncMocks();
});

describe('account store loaders', () => {
  it('loadAccount is single-flight, idempotent, force-reloadable, and error-capturing', async () => {
    const first = deferred<Account>();
    mocks.accountGet
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'account offline' })
      .mockResolvedValueOnce(accountFixture({ username: 'next' }));

    const store = useAccountStore();
    expect(store.account).toBeNull();
    expect(store.accountLoaded).toBe(false);
    expect(store.accountLoading).toBe(false);
    expect(store.accountError).toBeNull();

    const a = store.loadAccount();
    const b = store.loadAccount();
    expect(store.accountLoading).toBe(true);
    expect(mocks.accountGet).toHaveBeenCalledTimes(1);

    first.resolve(accountFixture());
    await Promise.all([a, b]);
    expect(store.account).toEqual(accountFixture());
    expect(store.accountLoaded).toBe(true);
    expect(store.accountLoading).toBe(false);
    expect(store.accountError).toBeNull();

    await store.loadAccount();
    expect(mocks.accountGet).toHaveBeenCalledTimes(1);

    await store.loadAccount(true);
    expect(store.accountError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'account offline',
    });
    // Existing data stays on refresh failure.
    expect(store.account).toEqual(accountFixture());
    expect(store.accountLoaded).toBe(true);

    const retryDeferred = deferred<Account>();
    mocks.accountGet.mockReturnValueOnce(retryDeferred.promise);
    const retry = store.loadAccount(true);
    expect(store.accountError).toBeNull();
    expect(store.accountLoading).toBe(true);
    retryDeferred.resolve(accountFixture({ username: 'next' }));
    await retry;
    expect(store.account?.username).toBe('next');
    expect(store.accountError).toBeNull();
  });

  it('loadSessions is single-flight, maps current_family_id, and retries after errors', async () => {
    const first = deferred<AccountSessionsResponse>();
    mocks.sessionsList
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'sessions offline' })
      .mockResolvedValueOnce(
        sessionsResponse([sessionFixture('s2'), sessionFixture('s1', true)], 's1'),
      );

    const store = useAccountStore();
    expect(store.sessions).toEqual([]);
    expect(store.currentFamilyId).toBeNull();
    expect(store.sessionsLoaded).toBe(false);

    const a = store.loadSessions();
    const b = store.loadSessions();
    expect(store.sessionsLoading).toBe(true);
    expect(mocks.sessionsList).toHaveBeenCalledTimes(1);

    first.resolve(sessionsResponse([sessionFixture('s1', true)], 's1'));
    await Promise.all([a, b]);
    expect(store.sessions.map((entry) => entry.id)).toEqual(['s1']);
    expect(store.currentFamilyId).toBe('s1');
    expect(store.sessionsLoaded).toBe(true);
    expect(store.sessionsLoading).toBe(false);
    expect(store.sessionsError).toBeNull();

    await store.loadSessions();
    expect(mocks.sessionsList).toHaveBeenCalledTimes(1);

    await store.loadSessions(true);
    expect(store.sessionsError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'sessions offline',
    });
    // Existing session list is kept on refresh failure.
    expect(store.sessions.map((entry) => entry.id)).toEqual(['s1']);

    const retryDeferred = deferred<AccountSessionsResponse>();
    mocks.sessionsList.mockReturnValueOnce(retryDeferred.promise);
    const retry = store.loadSessions(true);
    expect(store.sessionsError).toBeNull();
    retryDeferred.resolve(
      sessionsResponse([sessionFixture('s2'), sessionFixture('s1', true)], 's1'),
    );
    await retry;
    expect(store.sessions.map((entry) => entry.id)).toEqual(['s2', 's1']);
    expect(store.currentFamilyId).toBe('s1');
    expect(store.sessionsError).toBeNull();
  });
});

describe('account store password + session actions', () => {
  it('changePassword clears cached state, refreshes auth status to signed-out, and skips authenticated loads', async () => {
    const store = useAccountStore();
    const session = useSessionStore();
    // Seed cached account/session state plus stale errors from the old session.
    mocks.accountGet.mockResolvedValueOnce(accountFixture());
    mocks.sessionsList.mockResolvedValueOnce(sessionsResponse());
    await store.loadAccount();
    await store.loadSessions();
    mocks.accountGet.mockRejectedValueOnce({ status: 401, code: 'unauthorized', message: 'stale' });
    mocks.sessionsList.mockRejectedValueOnce({
      status: 401,
      code: 'unauthorized',
      message: 'stale',
    });
    await store.loadAccount(true);
    await store.loadSessions(true);
    expect(store.accountError).not.toBeNull();
    expect(store.sessionsError).not.toBeNull();
    mocks.accountGet.mockClear();
    mocks.sessionsList.mockClear();
    mocks.authStatus.mockClear();
    mocks.authStatus.mockResolvedValueOnce(anonymousAuthStatus());
    mocks.passwordChange.mockImplementationOnce(async () => {
      // The worker refreshes auth inside the password-change RPC, revoking
      // the session family before the call resolves.
      mocks.statusSubject?.next(statusFixture('anonymous'));
      return {};
    });

    const result = await store.changePassword({
      current_password: 'old-password',
      new_password: 'new-password',
    });

    expect(mocks.passwordChange).toHaveBeenCalledWith({
      current_password: 'old-password',
      new_password: 'new-password',
    });
    expect(result).toEqual({ ok: true, value: true });
    expect(mocks.authStatus).toHaveBeenCalledTimes(1);
    expect(mocks.accountGet).not.toHaveBeenCalled();
    expect(mocks.sessionsList).not.toHaveBeenCalled();
    expect(store.account).toBeNull();
    expect(store.accountLoaded).toBe(false);
    expect(store.accountError).toBeNull();
    expect(store.sessions).toEqual([]);
    expect(store.currentFamilyId).toBeNull();
    expect(store.sessionsLoaded).toBe(false);
    expect(store.sessionsError).toBeNull();
    expect(session.state).toBe('anonymous');
    expect(session.authenticated).toBe(false);
    expect(session.authStatus?.authenticated).toBe(false);
    expect(session.account).toBeNull();
  });

  it('changePassword ignores late loader settlements from the revoked session', async () => {
    const store = useAccountStore();
    const accountLoad = deferred<Account>();
    const sessionsLoad = deferred<AccountSessionsResponse>();
    mocks.accountGet.mockReturnValueOnce(accountLoad.promise);
    mocks.sessionsList.mockReturnValueOnce(sessionsLoad.promise);
    const pendingAccount = store.loadAccount(true);
    const pendingSessions = store.loadSessions(true);
    mocks.authStatus.mockResolvedValueOnce(anonymousAuthStatus());
    mocks.passwordChange.mockResolvedValueOnce({});

    await expect(
      store.changePassword({ current_password: 'old-password', new_password: 'new-password' }),
    ).resolves.toEqual({ ok: true, value: true });

    accountLoad.reject({ status: 401, code: 'unauthorized', message: 'stale' });
    sessionsLoad.reject({ status: 401, code: 'unauthorized', message: 'stale' });
    await Promise.all([pendingAccount, pendingSessions]);

    expect(store.account).toBeNull();
    expect(store.accountLoaded).toBe(false);
    expect(store.accountError).toBeNull();
    expect(store.sessions).toEqual([]);
    expect(store.sessionsLoaded).toBe(false);
    expect(store.sessionsError).toBeNull();
  });

  it('changePassword surfaces errors without refreshing session state', async () => {
    mocks.passwordChange.mockRejectedValueOnce({
      status: 401,
      code: 'unauthorized',
      message: 'current password is incorrect',
      requestId: 'req-pw',
    });

    const store = useAccountStore();
    const result = await store.changePassword({
      current_password: 'wrong',
      new_password: 'new-password',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        status: 401,
        code: 'unauthorized',
        message: 'current password is incorrect',
        requestId: 'req-pw',
      });
    }
    expect(mocks.authStatus).not.toHaveBeenCalled();
    expect(mocks.accountGet).not.toHaveBeenCalled();
    expect(mocks.sessionsList).not.toHaveBeenCalled();
  });

  it('clearPassword sends explicit body, refreshes state, and surfaces 409 conflict current', async () => {
    mocks.passwordClear.mockResolvedValueOnce({});
    mocks.accountGet.mockResolvedValueOnce(accountFixture({ has_password: false }));
    mocks.sessionsList.mockResolvedValueOnce(sessionsResponse());

    const store = useAccountStore();
    const ok = await store.clearPassword({ current_password: 'old-password' });
    expect(mocks.passwordClear).toHaveBeenCalledWith({ current_password: 'old-password' });
    expect(ok).toEqual({ ok: true, value: true });
    expect(mocks.authStatus).toHaveBeenCalledTimes(1);
    expect(mocks.accountGet).toHaveBeenCalledTimes(1);
    expect(mocks.sessionsList).toHaveBeenCalledTimes(1);

    setActivePinia(createPinia());
    resetSyncMocks();
    const current = accountFixture();
    mocks.passwordClear.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'remove all other users before clearing the password',
      current,
    });
    const conflictStore = useAccountStore();
    const conflict = await conflictStore.clearPassword({ current_password: 'old-password' });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.error.status).toBe(409);
      expect(conflict.error.message).toBe(
        'remove all other users before clearing the password',
      );
      expect(conflict.error.current).toEqual(current);
    }
    expect(mocks.authStatus).not.toHaveBeenCalled();
  });

  it('revokeSession returns the revoked response and reloads sessions on success', async () => {
    const revoked = sessionFixture('s2');
    mocks.sessionsRevoke.mockResolvedValueOnce({ revoked });
    mocks.sessionsList.mockResolvedValueOnce(sessionsResponse([sessionFixture('s1', true)], 's1'));

    const store = useAccountStore();
    const result = await store.revokeSession('s2');
    expect(mocks.sessionsRevoke).toHaveBeenCalledWith('s2');
    expect(mocks.sessionsList).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, value: { revoked } });
    expect(store.sessions.map((entry) => entry.id)).toEqual(['s1']);

    mocks.sessionsList.mockClear();
    mocks.sessionsRevoke.mockRejectedValueOnce({
      status: 404,
      code: 'not_found',
      message: 'session not found',
    });
    const missing = await store.revokeSession('gone');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.status).toBe(404);
    expect(mocks.sessionsList).not.toHaveBeenCalled();
  });

  it('revokeOtherSessions returns revoked count and reloads sessions', async () => {
    mocks.sessionsRevokeOthers.mockResolvedValueOnce({ revoked: 2 });
    mocks.sessionsList.mockResolvedValueOnce(sessionsResponse([sessionFixture('s1', true)], 's1'));

    const store = useAccountStore();
    const result = await store.revokeOtherSessions();
    expect(mocks.sessionsRevokeOthers).toHaveBeenCalledTimes(1);
    expect(mocks.sessionsList).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, value: { revoked: 2 } });
    expect(store.sessions.map((entry) => entry.id)).toEqual(['s1']);
  });
});

describe('account store profile reset', () => {
  it('sends explicit keep flags and refreshes settings/account data after success', async () => {
    const resetResponse: ProfileResetResponse = {
      catalog_hash: 'hash-reset',
      revision: 9,
      values: { chat: { connection_id: '' } },
    };
    mocks.profileReset.mockResolvedValueOnce(resetResponse);
    mocks.configGet.mockResolvedValueOnce(configResponse({ chat: { connection_id: '' } }, 9));
    mocks.effectiveGet.mockResolvedValueOnce(effectiveResponse({ chat: { connection_id: '' } }));
    mocks.defaultsGet.mockResolvedValueOnce(defaultsResponse());
    mocks.connectionsList.mockResolvedValueOnce([]);
    mocks.secretsList.mockResolvedValueOnce([]);
    mocks.apisList.mockResolvedValueOnce([]);
    mocks.accountGet.mockResolvedValueOnce(accountFixture());
    mocks.sessionsList.mockResolvedValueOnce(sessionsResponse());

    const store = useAccountStore();
    const result = await store.resetProfile(false, true);

    expect(mocks.profileReset).toHaveBeenCalledWith({
      keep_connections: false,
      keep_secrets: true,
    });
    expect(result).toEqual({ ok: true, value: resetResponse });
    expect(mocks.configGet).toHaveBeenCalledTimes(1);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);
    expect(mocks.apisList).toHaveBeenCalledTimes(1);
    expect(mocks.accountGet).toHaveBeenCalledTimes(1);
    expect(mocks.sessionsList).toHaveBeenCalledTimes(1);
    expect(mocks.regexGet).not.toHaveBeenCalled();
    expect(store.account).toEqual(accountFixture());
    expect(store.sessions.map((entry) => entry.id)).toEqual(['s1']);
    expect(useSettingsStore().profileConfig).toEqual(
      configResponse({ chat: { connection_id: '' } }, 9),
    );
  });

  it('reloads profile regex after reset only when it was already loaded', async () => {
    const resetResponse: ProfileResetResponse = {
      catalog_hash: 'hash',
      revision: 2,
      values: {},
    };
    mocks.regexGet.mockResolvedValue({ revision: 1, rules: { request: [], response: [] } });
    mocks.profileReset.mockResolvedValueOnce(resetResponse);
    mocks.configGet.mockResolvedValueOnce(configResponse({}, 2));
    mocks.effectiveGet.mockResolvedValueOnce(effectiveResponse({}));
    mocks.defaultsGet.mockResolvedValueOnce(defaultsResponse());
    mocks.connectionsList.mockResolvedValueOnce([]);
    mocks.secretsList.mockResolvedValueOnce([]);
    mocks.apisList.mockResolvedValueOnce([]);
    mocks.accountGet.mockResolvedValueOnce(accountFixture());
    mocks.sessionsList.mockResolvedValueOnce(sessionsResponse());

    const settings = useSettingsStore();
    await settings.loadProfileRegex();
    expect(mocks.regexGet).toHaveBeenCalledTimes(1);

    const store = useAccountStore();
    const result = await store.resetProfile(true, true);
    expect(mocks.profileReset).toHaveBeenCalledWith({
      keep_connections: true,
      keep_secrets: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.regexGet).toHaveBeenCalledTimes(2);
  });

  it('resetProfile surfaces errors without refreshing stores', async () => {
    mocks.profileReset.mockRejectedValueOnce({
      status: 403,
      code: 'forbidden',
      message: 'admin required',
    });

    const store = useAccountStore();
    const result = await store.resetProfile(true, false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({ status: 403, code: 'forbidden' });
    }
    expect(mocks.configGet).not.toHaveBeenCalled();
    expect(mocks.accountGet).not.toHaveBeenCalled();
    expect(mocks.sessionsList).not.toHaveBeenCalled();
  });
});

describe('account store step-up wrapping', () => {
  it('retries a step-up required mutation once after verified step-up', async () => {
    mocks.passwordChange
      .mockRejectedValueOnce({ status: 403, code: 'step_up_required', message: 'verify session' })
      .mockResolvedValueOnce({});
    mocks.accountGet.mockResolvedValue(accountFixture());
    mocks.sessionsList.mockResolvedValue(sessionsResponse());

    const store = useAccountStore();
    const session = useSessionStore();
    const pending = store.changePassword({
      current_password: 'old-password',
      new_password: 'new-password',
    });
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);

    await expect(session.submitStepUp('old-password')).resolves.toBe(true);
    const result = await pending;
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: 'old-password' });
    expect(mocks.passwordChange).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ok: true, value: true });
  });
});
