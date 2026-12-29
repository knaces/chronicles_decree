// Shared Vitest harness for the Admin System / Compression server / Companion
// section tests (owned by the admin-system wave). One mocked sync facade with
// the admin RPC surface, fixture builders, and a UApp + Pinia mount helper for
// teleported ConfirmDialogs. Use through
// `vi.mock('@/sync', async () => (await import('./admin-system-test-utils')).createAdminSystemSyncModule())`.
import { vi } from 'vitest';
import { BOOTING_SYNC_STATUS } from '@/sync/worker-rpc';
import { h, nextTick } from 'vue';
import type { Component } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { of } from 'rxjs';
import UApp from '@nuxt/ui/components/App.vue';
import type {
  CompanionStatus,
  CompressionStatus,
  SyscontrolStatus,
} from '@/contracts/wire.generated';

function testStatus() {
  return {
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
}

export const adminSystemHarness = {
  systemConfigGet: vi.fn(),
  systemConfigUpdate: vi.fn(),
  statusGet: vi.fn(),
  restart: vi.fn(),
  relisten: vi.fn(),
  kickAllSessions: vi.fn(),
  rotateKey: vi.fn(),
  companion: vi.fn(),
  accountsList: vi.fn(),
  accountsCreate: vi.fn(),
  accountsUpdate: vi.fn(),
  accountsDelete: vi.fn(),
  accountsInvite: vi.fn(),
  auditList: vi.fn(),
  backupsList: vi.fn(),
  backupsGet: vi.fn(),
  backupsCreate: vi.fn(),
  backupsDelete: vi.fn(),
  backupsRestore: vi.fn(),
  backupsPending: vi.fn(),
  stepUp: vi.fn(),
};

export function createAdminSystemSyncModule() {
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: of(testStatus()),
      observeRecords: () => of([]),
      observeRecord: () => of(undefined),
      observeJobs: () => of([]),
      nudgeOutbox: vi.fn(),
      auth: { stepUp: adminSystemHarness.stepUp },
      admin: {
        serverSetup: vi.fn(async () => ({})),
        systemConfig: {
          get: adminSystemHarness.systemConfigGet,
          update: adminSystemHarness.systemConfigUpdate,
        },
        status: { get: adminSystemHarness.statusGet },
        controls: {
          restart: adminSystemHarness.restart,
          relisten: adminSystemHarness.relisten,
          kickAllSessions: adminSystemHarness.kickAllSessions,
          rotateKey: adminSystemHarness.rotateKey,
          companion: adminSystemHarness.companion,
        },
        accounts: {
          list: adminSystemHarness.accountsList,
          create: adminSystemHarness.accountsCreate,
          update: adminSystemHarness.accountsUpdate,
          delete: adminSystemHarness.accountsDelete,
          invite: adminSystemHarness.accountsInvite,
        },
        audit: { list: adminSystemHarness.auditList },
        backups: {
          list: adminSystemHarness.backupsList,
          get: adminSystemHarness.backupsGet,
          create: adminSystemHarness.backupsCreate,
          delete: adminSystemHarness.backupsDelete,
          restore: adminSystemHarness.backupsRestore,
          pending: adminSystemHarness.backupsPending,
        },
      },
    },
  };
}

export function companionStatusFixture(
  overrides: Partial<CompanionStatus> = {},
): CompanionStatus {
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
    state: 'ready',
    ...overrides,
  };
}

export function compressionStatusFixture(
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

export function syscontrolStatusFixture(
  overrides: Partial<SyscontrolStatus> = {},
): SyscontrolStatus {
  return {
    companion: companionStatusFixture(),
    compression: compressionStatusFixture(),
    listen: '127.0.0.1:8080',
    restart_reasons: [],
    restart_required: false,
    started_at: 1760000000000,
    version: '0.1.0',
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

export function resetAdminSystemHarness(): void {
  const all: Array<ReturnType<typeof vi.fn>> = [
    adminSystemHarness.systemConfigGet,
    adminSystemHarness.systemConfigUpdate,
    adminSystemHarness.statusGet,
    adminSystemHarness.restart,
    adminSystemHarness.relisten,
    adminSystemHarness.kickAllSessions,
    adminSystemHarness.rotateKey,
    adminSystemHarness.companion,
    adminSystemHarness.accountsList,
    adminSystemHarness.accountsCreate,
    adminSystemHarness.accountsUpdate,
    adminSystemHarness.accountsDelete,
    adminSystemHarness.accountsInvite,
    adminSystemHarness.auditList,
    adminSystemHarness.backupsList,
    adminSystemHarness.backupsGet,
    adminSystemHarness.backupsCreate,
    adminSystemHarness.backupsDelete,
    adminSystemHarness.backupsRestore,
    adminSystemHarness.backupsPending,
    adminSystemHarness.stepUp,
  ];
  for (const fn of all) fn.mockReset();

  adminSystemHarness.stepUp.mockResolvedValue({ step_up: true });
  adminSystemHarness.systemConfigGet.mockResolvedValue({ values: {}, revision: 0 });
  adminSystemHarness.systemConfigUpdate.mockImplementation(
    async (body: {
      expected_revision?: number;
      patch?: Record<string, unknown>;
    }) => ({
      values: body?.patch ?? {},
      revision: (body?.expected_revision ?? 0) + 1,
      restart_required: false,
    }),
  );
  adminSystemHarness.statusGet.mockResolvedValue(syscontrolStatusFixture());
  adminSystemHarness.restart.mockResolvedValue({ accepted: true });
  adminSystemHarness.relisten.mockResolvedValue({ accepted: true });
  adminSystemHarness.kickAllSessions.mockResolvedValue({ revoked: 1 });
  adminSystemHarness.rotateKey.mockResolvedValue({
    key: { created_at: 10, id: 'key-2', retired_at: 0 },
  });
  adminSystemHarness.companion.mockResolvedValue({
    status: companionStatusFixture(),
  });
}

export function mountAdminSystemComponent(component: Component) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(component) },
    attachTo: document.body,
  });
  return { app, pinia };
}

export async function settleAdminSystem(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
  await flushPromises();
}

export function bodyQuery<T extends Element = HTMLElement>(selector: string): T {
  const element = document.body.querySelector<T>(selector);
  if (!element) throw new Error(`Expected element matching ${selector}`);
  return element;
}

export function bodyQueryAll<T extends Element = HTMLElement>(selector: string): T[] {
  return Array.from(document.body.querySelectorAll<T>(selector));
}
