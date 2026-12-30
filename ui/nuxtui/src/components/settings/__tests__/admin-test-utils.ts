// Shared Vitest harness for the admin Backup/Users/Audit section tests: one
// mocked sync facade with a BehaviorSubject status stream (so the session
// store reflects the current actor), default admin RPC resolutions, and a
// UApp + Pinia mount helper for teleported dialogs. Use through
// `vi.mock('@/sync', async () => (await import('./admin-test-utils')).createAdminSyncModule())`.
import { vi } from 'vitest';
import { BOOTING_SYNC_STATUS } from '@/sync/worker-rpc';
import { h, nextTick } from 'vue';
import type { Component } from 'vue';
import { BehaviorSubject, of } from 'rxjs';
import { createPinia, setActivePinia } from 'pinia';
import type { Pinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import type {
  Account,
  AdminAuditEvent,
  Backup,
  BackupDetailResponse,
  PendingRestore,
  RestoreStagedResponse,
} from '@/contracts/wire.generated';

function defaultActor(): Account {
  return {
    active: true,
    created_at: 1,
    has_password: true,
    idle_logout_minutes: 0,
    ui: '',
    media_limit_bytes: 0,
    id: 'acc-admin',
    is_admin: true,
    revision: 1,
    updated_at: 1,
    username: 'admin',
  };
}

function baseStatus(account: Account | null): any {
  return {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account,
    authMode: 'multi',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
}

const statusSubject = new BehaviorSubject<any>(baseStatus(defaultActor()));

export const adminHarness = {
  statusSubject,
  accountGet: vi.fn(),
  authStatus: vi.fn(),
  authStepUp: vi.fn(),
  backups: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    restore: vi.fn(),
    pending: vi.fn(),
    applyRestore: vi.fn(),
    cancelRestore: vi.fn(),
    databases: vi.fn(),
  },
  accounts: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    invite: vi.fn(),
    signOut: vi.fn(),
    stats: vi.fn(),
    usage: vi.fn(),
  },
  load: vi.fn(),
  auditList: vi.fn(),
};

export function setActor(account: Account | null): void {
  const current = statusSubject.value as { updatedAt: number };
  statusSubject.next({ ...current, account, updatedAt: (current.updatedAt ?? 0) + 1 });
}

export function makeAccount(
  id: string,
  username: string,
  overrides: Partial<Account> = {},
): Account {
  return {
    active: true,
    created_at: 100,
    has_password: true,
    idle_logout_minutes: 0,
    ui: '',
    media_limit_bytes: 0,
    id,
    is_admin: false,
    revision: 1,
    updated_at: 100,
    username,
    ...overrides,
  };
}

export function makeBackup(name: string, overrides: Partial<Backup> = {}): Backup {
  return {
    bytes: 184320,
    created_at: 1760000000000,
    files: 2,
    name,
    ...overrides,
  };
}

export function makeBackupDetail(name: string): BackupDetailResponse {
  const backup = makeBackup(name);
  return {
    backup,
    manifest: {
      app_version: '0.1.0-mock',
      created_at: backup.created_at,
      files: [
        { path: 'App_Core.db', sha256: 'c'.repeat(64), size: 40960 },
        { path: 'profile.db', sha256: 'd'.repeat(64), size: 143360 },
      ],
      format: 'chronicles-decree-backup',
      version: 2,
    },
  };
}

export function makePendingRestore(overrides: Partial<PendingRestore> = {}): PendingRestore {
  return {
    created_at: 1760000001000,
    source: 'backup-1',
    staged: 'restore-backup-1',
    ...overrides,
  };
}

export function makeAuditEvent(
  id: string,
  overrides: Partial<AdminAuditEvent> = {},
): AdminAuditEvent {
  return {
    account_id: 'acc-admin',
    created_at: 1760000000000,
    detail: { name: 'backup-1' },
    event: 'backup_created',
    id,
    ...overrides,
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function resetAdminHarness(): void {
  const all: Array<ReturnType<typeof vi.fn>> = [
    adminHarness.accountGet,
    adminHarness.authStatus,
    adminHarness.authStepUp,
    ...Object.values(adminHarness.backups),
    ...Object.values(adminHarness.accounts),
    adminHarness.auditList,
    adminHarness.load,
  ];
  for (const fn of all) fn.mockReset();

  const actor = defaultActor();
  statusSubject.next({ ...baseStatus(actor), updatedAt: (statusSubject.value.updatedAt ?? 0) + 1 });
  adminHarness.accountGet.mockResolvedValue(actor);
  adminHarness.authStepUp.mockResolvedValue({ step_up: true });
  adminHarness.authStatus.mockResolvedValue({
    account: actor,
    authenticated: true,
    auto_login: false,
    has_accounts: true,
    login_required: true,
    mode: 'multi',
    setup_allowed: false,
    step_up_required: false,
    user_count: 2,
  });
  adminHarness.backups.list.mockResolvedValue([]);
  adminHarness.backups.pending.mockResolvedValue({ pending: false });
  adminHarness.backups.cancelRestore.mockResolvedValue({});
  adminHarness.backups.applyRestore.mockResolvedValue({ accepted: true });
  adminHarness.backups.databases.mockResolvedValue({
    bytes: 4096,
    databases: [{ tier: 'app', path: 'App_Core.db', bytes: 4096, wal_bytes: 0 }],
  });
  adminHarness.backups.create.mockResolvedValue(makeBackup('backup-new'));
  adminHarness.backups.get.mockResolvedValue(makeBackupDetail('backup-1'));
  adminHarness.backups.delete.mockResolvedValue({});
  adminHarness.backups.restore.mockResolvedValue({
    pending: makePendingRestore(),
    restart_required: true,
  } satisfies RestoreStagedResponse);
  adminHarness.accounts.list.mockResolvedValue([]);
  adminHarness.accounts.delete.mockResolvedValue({});
  adminHarness.accounts.invite.mockResolvedValue({ expires_at: 1760001000000, token: 'tok-1' });
  adminHarness.accounts.stats.mockResolvedValue({ accounts: [] });
  adminHarness.accounts.signOut.mockResolvedValue({ revoked: 2 });
  adminHarness.load.mockResolvedValue({
    at: 1760000000000,
    server: { cpu_ms: 0, cpus: 4, memory_bytes: 1048576, disk_free_bytes: 0 },
    accounts: [],
  });
  adminHarness.auditList.mockResolvedValue([]);
}

export function createAdminSyncModule() {
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: statusSubject.asObservable(),
      nudgeOutbox: vi.fn(),
      observeRecords: () => of([]),
      observeRecord: () => of(undefined),
      auth: {
        status: adminHarness.authStatus,
        stepUp: adminHarness.authStepUp,
      },
      account: {
        get: adminHarness.accountGet,
      },
      admin: {
        systemConfig: { get: vi.fn(), update: vi.fn() },
        status: { get: vi.fn() },
        controls: {
          restart: vi.fn(),
          relisten: vi.fn(),
          kickAllSessions: vi.fn(),
          rotateKey: vi.fn(),
          companion: vi.fn(),
        },
        backups: {
          list: adminHarness.backups.list,
          get: adminHarness.backups.get,
          create: adminHarness.backups.create,
          delete: adminHarness.backups.delete,
          restore: adminHarness.backups.restore,
          pending: adminHarness.backups.pending,
          applyRestore: adminHarness.backups.applyRestore,
          cancelRestore: adminHarness.backups.cancelRestore,
          databases: adminHarness.backups.databases,
        },
        accounts: {
          list: adminHarness.accounts.list,
          create: adminHarness.accounts.create,
          update: adminHarness.accounts.update,
          delete: adminHarness.accounts.delete,
          invite: adminHarness.accounts.invite,
          signOut: adminHarness.accounts.signOut,
          stats: adminHarness.accounts.stats,
          usage: adminHarness.accounts.usage,
        },
        load: adminHarness.load,
        audit: { list: adminHarness.auditList },
      },
    },
  };
}

export async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', component: { render: () => null } },
    { path: '/server/:tab?', name: 'server', component: { render: () => null } },
  ],
});

export async function mountAdminSection(
  component: Component,
  options: { flush?: boolean; pinia?: Pinia } = {},
) {
  const pinia = options.pinia ?? createPinia();
  setActivePinia(pinia);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia, router] },
    slots: { default: () => h(component) },
    attachTo: document.body,
  });
  if (options.flush !== false) await settle();
  return { app, wrapper: app.findComponent(component), pinia };
}

export function bodyQuery<T extends Element = HTMLElement>(selector: string): T {
  const element = document.body.querySelector<T>(selector);
  if (!element) throw new Error(`Expected element matching ${selector}`);
  return element;
}

export function bodyQueryAll<T extends Element = HTMLElement>(selector: string): T[] {
  return Array.from(document.body.querySelectorAll<T>(selector));
}

/** Set a UInput value whether the data hook sits on the input or its wrapper. */
export function setBodyInput(selector: string, value: string): void {
  const root = bodyQuery(selector);
  const input =
    root.tagName === 'INPUT'
      ? (root as HTMLInputElement)
      : (root.querySelector('input') as HTMLInputElement | null);
  if (!input) throw new Error(`No input inside ${selector}`);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
