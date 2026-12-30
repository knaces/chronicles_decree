import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type {
  Account,
  AdminAuditEvent,
  Backup,
  BackupDetailResponse,
  CompanionStatus,
  CompressionStatus,
  PendingRestore,
  SyscontrolStatus,
} from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  systemConfigGet: vi.fn(),
  systemConfigUpdate: vi.fn(),
  statusGet: vi.fn(),
  restart: vi.fn(),
  relisten: vi.fn(),
  kickAllSessions: vi.fn(),
  rotateKey: vi.fn(),
  companion: vi.fn(),
  backupsList: vi.fn(),
  backupsGet: vi.fn(),
  backupsCreate: vi.fn(),
  backupsDelete: vi.fn(),
  backupsRestore: vi.fn(),
  backupsPending: vi.fn(),
  accountsList: vi.fn(),
  accountsCreate: vi.fn(),
  accountsUpdate: vi.fn(),
  accountsDelete: vi.fn(),
  accountsInvite: vi.fn(),
  auditList: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of } = await import('rxjs');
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
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: of(status),
      auth: { stepUp: mocks.stepUp },
      admin: {
        accounts: {
          list: mocks.accountsList,
          create: mocks.accountsCreate,
          update: mocks.accountsUpdate,
          delete: mocks.accountsDelete,
          invite: mocks.accountsInvite,
        },
        audit: { list: mocks.auditList },
        systemConfig: {
          get: mocks.systemConfigGet,
          update: mocks.systemConfigUpdate,
        },
        status: { get: mocks.statusGet },
        controls: {
          restart: mocks.restart,
          relisten: mocks.relisten,
          kickAllSessions: mocks.kickAllSessions,
          rotateKey: mocks.rotateKey,
          companion: mocks.companion,
        },
        backups: {
          list: mocks.backupsList,
          get: mocks.backupsGet,
          create: mocks.backupsCreate,
          delete: mocks.backupsDelete,
          restore: mocks.backupsRestore,
          pending: mocks.backupsPending,
        },
      },
    },
  };
});

import { useAdminStore } from '../admin';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function companionFixture(overrides: Partial<CompanionStatus> = {}): CompanionStatus {
  return {
    enabled: true,
    endpoint: 'http://127.0.0.1:8099',
    liveness: true,
    managed: true,
    runtime: 'node',
    ready: true,
    restarts: 0,
    running: true,
    script: 'companion.py',
    shared: false,
    state: 'running',
    ...overrides,
  };
}

function compressionFixture(
  overrides: Partial<CompressionStatus> = {},
): CompressionStatus {
  const base = { enabled: true, ready: true, reason: '', ...overrides };
  return {
    ...base,
    engines: overrides.engines ?? [
      { id: 'server', enabled: base.enabled, ready: base.ready },
      { id: 'browser', enabled: true, ready: false },
    ],
  };
}

function syscontrolStatus(
  overrides: Partial<SyscontrolStatus> = {},
): SyscontrolStatus {
  return {
    companion: companionFixture(),
    compression: compressionFixture(),
    listen: '127.0.0.1:8080',
    restart_reasons: [],
    restart_required: false,
    started_at: 1,
    version: '0.1.0',
    ...overrides,
  };
}

function backupFixture(name: string, overrides: Partial<Backup> = {}): Backup {
  return {
    bytes: 2048,
    created_at: 2,
    files: 3,
    name,
    ...overrides,
  };
}

function backupDetailFixture(name: string): BackupDetailResponse {
  const backup = backupFixture(name);
  return {
    backup,
    manifest: {
      created_at: 2,
      files: [{ path: 'App_Core.db', sha256: 'a'.repeat(64), size: 1024 }],
      format: 'chronicles-decree-backup',
      version: 2,
    },
  };
}

function pendingFixture(overrides: Partial<PendingRestore> = {}): PendingRestore {
  return {
    created_at: 5,
    source: 'backup-1',
    staged: 'restore-backup-1',
    ...overrides,
  };
}

function accountFixture(
  id: string,
  username: string,
  isAdmin = false,
  overrides: Partial<Account> = {},
): Account {
  return {
    active: true,
    created_at: 1,
    has_password: true,
    idle_logout_minutes: 0,
    ui: '',
    media_limit_bytes: 0,
    id,
    is_admin: isAdmin,
    revision: 1,
    updated_at: 1,
    username,
    ...overrides,
  };
}

function auditEventFixture(id: string, overrides: Partial<AdminAuditEvent> = {}): AdminAuditEvent {
  return {
    account_id: 'a1',
    created_at: 10,
    detail: { key: 'value' },
    event: 'test_event',
    id,
    ...overrides,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.stepUp.mockResolvedValue({ step_up: true });
});

describe('admin store loaders', () => {
  it('loadSystemConfig is single-flight, idempotent, forced, and error-capturing', async () => {
    const first = deferred<{ values: Record<string, unknown>; revision: number }>();
    mocks.systemConfigGet
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'config offline' })
      .mockResolvedValueOnce({ values: { server: { listen: '127.0.0.1:9000' } }, revision: 2 });

    const store = useAdminStore();
    expect(store.systemConfig).toBeNull();
    expect(store.systemConfigLoaded).toBe(false);

    const a = store.loadSystemConfig();
    const b = store.loadSystemConfig();
    expect(store.systemConfigLoading).toBe(true);
    expect(mocks.systemConfigGet).toHaveBeenCalledTimes(1);

    first.resolve({ values: { server: { listen: '127.0.0.1:8080' } }, revision: 1 });
    await Promise.all([a, b]);
    expect(store.systemConfig).toEqual({
      values: { server: { listen: '127.0.0.1:8080' } },
      revision: 1,
    });
    expect(store.systemConfigLoaded).toBe(true);
    expect(store.systemConfigLoading).toBe(false);
    expect(store.systemConfigError).toBeNull();

    await store.loadSystemConfig();
    expect(mocks.systemConfigGet).toHaveBeenCalledTimes(1);

    await store.loadSystemConfig(true);
    expect(store.systemConfigError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'config offline',
    });
    // Existing echo is kept on refresh failure.
    expect(store.systemConfig?.revision).toBe(1);

    const retryDeferred = deferred<{ values: Record<string, unknown>; revision: number }>();
    mocks.systemConfigGet.mockReturnValueOnce(retryDeferred.promise);
    const retry = store.loadSystemConfig(true);
    expect(store.systemConfigError).toBeNull();
    retryDeferred.resolve({ values: { server: { listen: '127.0.0.1:9000' } }, revision: 2 });
    await retry;
    expect(store.systemConfig?.revision).toBe(2);
    expect(store.systemConfigError).toBeNull();
  });

  it('loads status, backups, pending restore, and accounts with per-slice errors', async () => {
    const status = syscontrolStatus();
    const backups = [backupFixture('b1')];
    const pending = pendingFixture();
    const accounts = [accountFixture('a1', 'alice', true)];
    mocks.statusGet.mockResolvedValueOnce(status);
    mocks.backupsList.mockResolvedValueOnce(backups);
    mocks.backupsPending.mockResolvedValueOnce({ pending: true, restore: pending });
    mocks.accountsList.mockResolvedValueOnce(accounts);

    const store = useAdminStore();
    await Promise.all([
      store.loadStatus(),
      store.loadBackups(),
      store.loadPendingRestore(),
      store.loadAccounts(),
    ]);
    expect(store.status).toEqual(status);
    expect(store.statusLoaded).toBe(true);
    expect(store.statusLoading).toBe(false);
    expect(store.statusError).toBeNull();
    expect(store.backups).toEqual(backups);
    expect(store.backupsLoaded).toBe(true);
    expect(store.backupsError).toBeNull();
    expect(store.pendingRestore).toEqual(pending);
    expect(store.pendingRestoreLoaded).toBe(true);
    expect(store.pendingRestoreError).toBeNull();
    expect(store.accounts).toEqual(accounts);
    expect(store.accountsLoaded).toBe(true);
    expect(store.accountsError).toBeNull();

    // Pending false clears the pending restore on forced reload.
    mocks.backupsPending.mockResolvedValueOnce({ pending: false });
    await store.loadPendingRestore(true);
    expect(store.pendingRestore).toBeNull();

    // Idempotent by default; force reloads.
    await store.loadBackups();
    expect(mocks.backupsList).toHaveBeenCalledTimes(1);

    mocks.backupsList
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'backups offline' })
      .mockResolvedValueOnce([backupFixture('b1'), backupFixture('b2')]);
    await store.loadBackups(true);
    expect(store.backupsError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'backups offline',
    });
    expect(store.backups).toEqual(backups);
    const retry = store.loadBackups(true);
    expect(store.backupsError).toBeNull();
    await retry;
    expect(store.backups?.map((entry) => entry.name)).toEqual(['b1', 'b2']);
    expect(mocks.backupsList).toHaveBeenCalledTimes(3);

    mocks.statusGet.mockRejectedValueOnce({ status: 403, code: 'forbidden', message: 'admin required' });
    await store.loadStatus(true);
    expect(store.statusError).toEqual({ status: 403, code: 'forbidden', message: 'admin required' });
    expect(store.status).toEqual(status);
  });
});

describe('admin store system config + controls', () => {
  it('saveSystemConfig adopts the echo, returns restart_required, and keeps status lazy', async () => {
    const body = {
      expected_revision: 1,
      patch: { server: { listen: '127.0.0.1:9000' } },
    };
    const response = {
      values: { server: { listen: '127.0.0.1:9000' } },
      revision: 2,
      restart_required: true,
    };
    mocks.systemConfigUpdate.mockResolvedValueOnce(response);

    const store = useAdminStore();
    const result = await store.saveSystemConfig(body);
    expect(mocks.systemConfigUpdate).toHaveBeenCalledWith(body);
    expect(result).toEqual({ ok: true, value: response });
    expect(store.systemConfig).toEqual({ values: response.values, revision: 2 });
    expect(store.systemConfigLoaded).toBe(true);
    expect(store.systemConfigError).toBeNull();
    expect(mocks.statusGet).not.toHaveBeenCalled();
  });

  it('saveSystemConfig surfaces 409 current and validation errors without mutating state', async () => {
    const prior = { values: { server: { listen: '127.0.0.1:8080' } }, revision: 1 };
    mocks.systemConfigGet.mockResolvedValueOnce(prior);
    const store = useAdminStore();
    await store.loadSystemConfig();

    const current = {
      values: { server: { listen: '127.0.0.1:9001' } },
      revision: 2,
      updated_at: 9,
    };
    mocks.systemConfigUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'stale revision',
      current,
    });
    const conflict = await store.saveSystemConfig({ expected_revision: 1, patch: {} });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.error.status).toBe(409);
      expect(conflict.error.message).toBe('stale revision');
      expect(conflict.error.current).toEqual(current);
    }
    expect(store.systemConfig).toEqual(prior);

    mocks.systemConfigUpdate.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'unknown key x',
      requestId: 'req-v',
    });
    const invalid = await store.saveSystemConfig({ expected_revision: 1, patch: { x: 1 } });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error).toMatchObject({
        status: 400,
        code: 'validation',
        message: 'unknown key x',
        requestId: 'req-v',
      });
    }
    expect(store.systemConfig).toEqual(prior);
  });

  it('returns control results, updates status.companion when loaded, and passes errors through', async () => {
    const accepted = { accepted: true };
    mocks.restart.mockResolvedValueOnce(accepted);
    mocks.relisten.mockResolvedValueOnce(accepted);
    mocks.kickAllSessions.mockResolvedValueOnce({ revoked: 3 });
    mocks.rotateKey.mockResolvedValueOnce({
      key: { id: 'key-2', created_at: 10, retired_at: 0 },
    });

    const store = useAdminStore();
    expect(await store.restart()).toEqual({ ok: true, value: accepted });
    expect(await store.relisten()).toEqual({ ok: true, value: accepted });
    expect(await store.kickAllSessions()).toEqual({ ok: true, value: { revoked: 3 } });
    expect(await store.rotateSigningKey()).toEqual({
      ok: true,
      value: { key: { id: 'key-2', created_at: 10, retired_at: 0 } },
    });
    expect(mocks.restart).toHaveBeenCalledTimes(1);
    expect(mocks.relisten).toHaveBeenCalledTimes(1);
    expect(mocks.kickAllSessions).toHaveBeenCalledTimes(1);
    expect(mocks.rotateKey).toHaveBeenCalledTimes(1);

    // Companion control with no loaded status returns the result without crashing.
    const started = companionFixture({ state: 'running', running: true });
    mocks.companion.mockResolvedValueOnce({ status: started });
    const startRes = await store.companionControl('start');
    expect(mocks.companion).toHaveBeenCalledWith('start');
    expect(startRes).toEqual({ ok: true, value: { status: started } });
    expect(store.status).toBeNull();

    // Companion control patches loaded status.companion only.
    const initial = syscontrolStatus({
      companion: companionFixture({ state: 'stopped', running: false }),
    });
    mocks.statusGet.mockResolvedValueOnce(initial);
    await store.loadStatus();
    const restarted = companionFixture({ state: 'running', running: true });
    mocks.companion.mockResolvedValueOnce({ status: restarted });
    const restartResult = await store.companionControl('restart');
    expect(mocks.companion).toHaveBeenLastCalledWith('restart');
    expect(restartResult.ok).toBe(true);
    expect(store.status?.companion).toEqual(restarted);
    expect(store.status?.listen).toBe(initial.listen);

    mocks.restart.mockRejectedValueOnce({
      status: 403,
      code: 'forbidden',
      message: 'admin required',
    });
    const denied = await store.restart();
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error).toMatchObject({ status: 403, code: 'forbidden' });
    }
  });
});

describe('admin store backups', () => {
  it('create/load/restore/delete update list, detail, and pending restore slices', async () => {
    const store = useAdminStore();
    const created = backupFixture('b2');
    mocks.backupsCreate.mockResolvedValueOnce(created);
    mocks.backupsList.mockResolvedValueOnce([created]);

    const createResult = await store.createBackup();
    expect(mocks.backupsCreate).toHaveBeenCalledTimes(1);
    expect(mocks.backupsList).toHaveBeenCalledTimes(1);
    expect(createResult).toEqual({ ok: true, value: created });
    expect(store.backups).toEqual([created]);

    const detail = backupDetailFixture('b2');
    mocks.backupsGet.mockResolvedValueOnce(detail);
    const loadResult = await store.loadBackup('b2');
    expect(mocks.backupsGet).toHaveBeenCalledWith('b2');
    expect(loadResult).toEqual({ ok: true, value: detail });
    expect(store.backupDetail).toEqual(detail);
    expect(store.backupDetailLoading).toBe(false);
    expect(store.backupDetailError).toBeNull();

    mocks.backupsGet.mockRejectedValueOnce({
      status: 404,
      code: 'not_found',
      message: 'backup not found',
    });
    const missing = await store.loadBackup('gone');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.status).toBe(404);
    expect(store.backupDetailError?.status).toBe(404);
    expect(store.backupDetail).toEqual(detail);

    const pending = pendingFixture();
    mocks.backupsRestore.mockResolvedValueOnce({ pending, restart_required: true });
    const restoreResult = await store.restoreBackup('b2');
    expect(mocks.backupsRestore).toHaveBeenCalledWith('b2');
    expect(restoreResult).toEqual({
      ok: true,
      value: { pending, restart_required: true },
    });
    expect(store.pendingRestore).toEqual(pending);
    expect(store.pendingRestoreLoaded).toBe(true);
    expect(store.pendingRestoreError).toBeNull();

    mocks.backupsDelete.mockResolvedValueOnce({});
    mocks.backupsList.mockResolvedValueOnce([]);
    const deleteResult = await store.deleteBackup('b2');
    expect(mocks.backupsDelete).toHaveBeenCalledWith('b2');
    expect(deleteResult).toEqual({ ok: true, value: {} });
    expect(store.backups).toEqual([]);
    expect(store.backupDetail).toBeNull();

    mocks.backupsList.mockClear();
    mocks.backupsList.mockResolvedValueOnce([created]);
    await store.loadBackups(true);
    expect(store.backups).toEqual([created]);

    mocks.backupsDelete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'backup in use',
    });
    const blocked = await store.deleteBackup('b2');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.status).toBe(409);
    expect(store.backups).toEqual([created]);
    expect(mocks.backupsList).toHaveBeenCalledTimes(1);
  });
});

describe('admin store accounts + audit', () => {
  it('create/update/delete reload accounts and invitation returns token without list reload', async () => {
    const store = useAdminStore();
    const a1 = accountFixture('a1', 'alice', true);
    const a2 = accountFixture('a2', 'bob', false, { active: false, has_password: false });
    const createBody = { username: 'bob', is_admin: false, password: 'pw123456' };

    mocks.accountsCreate.mockResolvedValueOnce(a2);
    mocks.accountsList.mockResolvedValueOnce([a1, a2]);
    const createResult = await store.createAccount(createBody);
    expect(mocks.accountsCreate).toHaveBeenCalledWith(createBody);
    expect(mocks.accountsList).toHaveBeenCalledTimes(1);
    expect(createResult).toEqual({ ok: true, value: a2 });
    expect(store.accounts).toEqual([a1, a2]);

    const updated = { ...a2, active: true, has_password: true, revision: 2 };
    const updateBody = { expected_revision: 1, active: true, password: 'pw123456' };
    mocks.accountsUpdate.mockResolvedValueOnce(updated);
    mocks.accountsList.mockResolvedValueOnce([a1, updated]);
    const updateResult = await store.updateAccount('a2', updateBody);
    expect(mocks.accountsUpdate).toHaveBeenCalledWith('a2', updateBody);
    expect(mocks.accountsList).toHaveBeenCalledTimes(2);
    expect(updateResult).toEqual({ ok: true, value: updated });
    expect(store.accounts).toEqual([a1, updated]);

    const deleteBody = { expected_revision: 2 };
    mocks.accountsDelete.mockResolvedValueOnce({});
    mocks.accountsList.mockResolvedValueOnce([a1]);
    const deleteResult = await store.deleteAccount('a2', deleteBody);
    expect(mocks.accountsDelete).toHaveBeenCalledWith('a2', deleteBody);
    expect(mocks.accountsList).toHaveBeenCalledTimes(3);
    expect(deleteResult).toEqual({ ok: true, value: {} });
    expect(store.accounts).toEqual([a1]);

    mocks.accountsList.mockClear();
    mocks.accountsDelete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'cannot remove/delete the last active admin',
      current: a1,
    });
    const guard = await store.deleteAccount('a1', { expected_revision: 1 });
    expect(guard.ok).toBe(false);
    if (!guard.ok) {
      expect(guard.error.status).toBe(409);
      expect(guard.error.message).toContain('last active admin');
      expect(guard.error.current).toEqual(a1);
    }
    expect(mocks.accountsList).not.toHaveBeenCalled();

    const invitation = { token: 'tok-1', expires_at: 12345 };
    mocks.accountsInvite.mockResolvedValueOnce(invitation);
    const inviteResult = await store.createInvitation('a2');
    expect(mocks.accountsInvite).toHaveBeenCalledWith('a2');
    expect(inviteResult).toEqual({ ok: true, value: invitation });
    expect(mocks.accountsList).not.toHaveBeenCalled();
  });

  it('clearAccountPassword reuses the CAS update path, reloads accounts, and preserves errors', async () => {
    const store = useAdminStore();
    const a1 = accountFixture('a1', 'admin', true);
    const cleared = { ...a1, has_password: false, revision: 2 };
    const body = { expected_revision: 1, clear_password: true };

    mocks.accountsUpdate.mockResolvedValueOnce(cleared);
    mocks.accountsList.mockResolvedValueOnce([cleared]);
    const result = await store.clearAccountPassword('a1', body);
    expect(mocks.accountsUpdate).toHaveBeenCalledWith('a1', body);
    expect(mocks.accountsList).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, value: cleared });
    expect(store.accounts).toEqual([cleared]);

    mocks.accountsUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'remove all other users before clearing the password',
    });
    const blocked = await store.clearAccountPassword('a1', body);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.status).toBe(409);
      expect(blocked.error.message).toContain('remove all other users');
    }
    expect(mocks.accountsList).toHaveBeenCalledTimes(1);
  });

  it('loadAudit forwards filters, stores events, and captures failures', async () => {
    const events = [auditEventFixture('e1'), auditEventFixture('e2')];
    mocks.auditList.mockResolvedValueOnce(events);
    const store = useAdminStore();
    expect(store.auditEvents).toEqual([]);
    expect(store.auditLoaded).toBe(false);

    const all = await store.loadAudit();
    expect(mocks.auditList).toHaveBeenCalledWith(undefined);
    expect(all).toEqual({ ok: true, value: events });
    expect(store.auditEvents).toEqual(events);
    expect(store.auditLoaded).toBe(true);
    expect(store.auditLoading).toBe(false);
    expect(store.auditError).toBeNull();

    const filtered = [auditEventFixture('e3', { account_id: 'a1' })];
    mocks.auditList.mockResolvedValueOnce(filtered);
    const filteredResult = await store.loadAudit({ account_id: 'a1', limit: 25 });
    expect(mocks.auditList).toHaveBeenLastCalledWith({ account_id: 'a1', limit: 25 });
    expect(filteredResult).toEqual({ ok: true, value: filtered });
    expect(store.auditEvents).toEqual(filtered);

    mocks.auditList.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'audit offline',
    });
    const failed = await store.loadAudit({ account_id: '', limit: 10 });
    expect(mocks.auditList).toHaveBeenLastCalledWith({ limit: 10 });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toMatchObject({
        status: 503,
        code: 'unavailable',
        message: 'audit offline',
      });
    }
    expect(store.auditError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'audit offline',
    });
    expect(store.auditEvents).toEqual(filtered);
    expect(store.auditLoading).toBe(false);
  });
});
