// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toastText } from '@/composables/__tests__/toast-text';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import { useDraftsStore } from '@/stores';
import type { SystemConfigPatchResponse } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./admin-system-test-utils')).createAdminSystemSyncModule());

import AdminSystemSection from '../admin/AdminSystemSection.vue';
import {
  adminSystemHarness,
  bodyQuery,
  deferred,
  mountAdminSystemComponent,
  resetAdminSystemHarness,
  settleAdminSystem,
  syscontrolStatusFixture,
} from './admin-system-test-utils';

enableAutoUnmount(afterEach);

const MB = 1024 ** 2;

const SYSTEM_PATHS = [
  'auth.password_min_length',
  'auth.access_ttl_seconds',
  'auth.refresh_ttl_seconds',
  'auth.refresh_grace_seconds',
  'auth.invite_ttl_seconds',
  'auth.throttle.max_attempts',
  'auth.throttle.window_seconds',
  'auth.throttle.lockout_seconds',
  'server.listen',
  'http.max_body_bytes',
  'http.trusted_proxies',
];

interface SetupOptions {
  values?: Record<string, unknown>;
  revision?: number;
  status?: ReturnType<typeof syscontrolStatusFixture>;
}

function setup(options: SetupOptions = {}) {
  resetAdminSystemHarness();
  adminSystemHarness.systemConfigGet.mockResolvedValue({
    values: options.values ?? {},
    revision: options.revision ?? 2,
  });
  adminSystemHarness.statusGet.mockResolvedValue(
    options.status ?? syscontrolStatusFixture(),
  );
}

function field(app: ReturnType<typeof mountAdminSystemComponent>['app'], path: string) {
  return app.find(`[data-system-field="${path}"]`);
}

async function clickSave(app: ReturnType<typeof mountAdminSystemComponent>['app']) {
  await app.find('[data-footer-save]').trigger('click');
  await settleAdminSystem();
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AdminSystemSection', () => {
  it('loads system config + status and renders owned leaves, groups, status, controls, and footer', async () => {
    setup({ values: { server: { listen: '127.0.0.1:8080' } }, revision: 4 });
    const { app } = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();

    expect(app.find('[data-admin-section="system"]').exists()).toBe(true);
    expect(adminSystemHarness.systemConfigGet).toHaveBeenCalledTimes(1);
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(1);

    for (const path of SYSTEM_PATHS) {
      expect(field(app, path).exists(), path).toBe(true);
    }
    expect(app.findAll('[data-system-config-form] h3').map((heading) => heading.text())).toEqual([
      'Accounts and sign-in',
      'Address and limits',
      'Sharing',
      'Lore by meaning',
    ]);
    expect(app.find('[data-system-restart-note]').text()).toContain('restart');
    expect(
      (field(app, 'server.listen').find('input').element as HTMLInputElement).value,
    ).toBe('127.0.0.1:8080');
    expect(
      (field(app, 'http.max_body_bytes').find('input').element as HTMLInputElement).value,
    ).toBe('256');
    const shown = (path: string) => {
      const input = field(app, path).find('input').element as HTMLInputElement;
      return `${input.value} ${field(app, path).find('[data-unit]').text()}`;
    };
    expect(shown('http.max_body_bytes')).toBe('256 MB');
    expect(shown('auth.refresh_ttl_seconds')).toBe('30 days');
    expect(shown('auth.access_ttl_seconds')).toBe('15 minutes');
    expect(shown('auth.refresh_grace_seconds')).toBe('30 seconds');

    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    expect(app.find('[data-footer-save]').text()).toContain('Save system settings');
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');

    const status = app.find('[data-admin-status]');
    expect(status.exists()).toBe(true);
    expect(status.find('[data-admin-status-field="version"]').text()).toBe('0.1.0');
    expect(status.find('[data-admin-status-field="listen"]').text()).toBe('127.0.0.1:8080');
    expect(status.find('[data-admin-status-field="restart-required"]').text()).toContain('no');

    for (const key of ['kick-all', 'relisten', 'restart', 'rotate-key']) {
      expect(app.find(`[data-admin-control="${key}"]`).exists(), key).toBe(true);
    }

    // Auth mode / single-account fields never exist here.
    expect(app.find('[data-system-field="auth.mode"]').exists()).toBe(false);
    expect(app.text()).not.toContain('Auth mode');
    expect(app.find('[data-admin-restart-banner]').exists()).toBe(false);
  });

  it('shows load and status errors with Retry and recovers', async () => {
    resetAdminSystemHarness();
    adminSystemHarness.systemConfigGet.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'config offline',
    });
    adminSystemHarness.statusGet.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'status offline',
    });
    const { app } = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();

    expect(app.find('[data-admin-load-error]').exists()).toBe(true);
    expect(app.find('[data-admin-load-error]').text()).toContain('config offline');
    expect(app.find('[data-admin-status-error]').exists()).toBe(true);
    expect(app.find('[data-admin-status-error]').text()).toContain('status offline');
    expect(app.find('[data-footer-save]').exists()).toBe(false);

    await app.find('[data-admin-retry]').trigger('click');
    await settleAdminSystem();

    expect(adminSystemHarness.systemConfigGet).toHaveBeenCalledTimes(2);
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);
    expect(app.find('[data-admin-load-error]').exists()).toBe(false);
    expect(app.find('[data-admin-status-error]').exists()).toBe(false);
    expect(field(app, 'server.listen').exists()).toBe(true);
    expect(app.find('[data-footer-save]').exists()).toBe(true);
  });

  it('saves only changed owned leaves with expected_revision, adopts the echo, shows feedback, banner, and reloads status', async () => {
    const statusBefore = syscontrolStatusFixture();
    const statusAfter = syscontrolStatusFixture({
      restart_required: true,
      restart_reasons: ['listen'],
    });
    setup({
      values: { server: { listen: '127.0.0.1:8080' }, auth: { password_min_length: 8 } },
      revision: 2,
      status: statusBefore,
    });
    const { app } = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();

    await field(app, 'server.listen').find('input').setValue('127.0.0.1:9000');
    await field(app, 'http.max_body_bytes').find('input').setValue('2');
    await nextTick();

    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
    const drafts = useDraftsStore();
    expect(drafts.drafts['system_config:system']).toBeDefined();
    const draftValue = drafts.get('system_config:system')?.value as Record<string, unknown>;
    expect(draftValue['server.listen']).toBe('127.0.0.1:9000');
    expect(draftValue['http.max_body_bytes']).toBe(2 * MB);

    const echo: SystemConfigPatchResponse = {
      values: {
        server: { listen: '127.0.0.1:9000' },
        http: { max_body_bytes: 2 * MB },
        auth: { password_min_length: 8 },
      },
      revision: 3,
      restart_required: true,
    };
    adminSystemHarness.systemConfigUpdate.mockResolvedValueOnce(echo);
    adminSystemHarness.statusGet.mockResolvedValueOnce(statusAfter);
    await clickSave(app);

    expect(adminSystemHarness.systemConfigUpdate).toHaveBeenCalledTimes(1);
    expect(adminSystemHarness.systemConfigUpdate).toHaveBeenCalledWith({
      expected_revision: 2,
      patch: { server: { listen: '127.0.0.1:9000' }, http: { max_body_bytes: 2 * MB } },
    });
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);

    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(toastText()).toContain(
      'Saved',
    );
    const banner = app.find('[data-admin-restart-banner]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain(
      'Restart required: saved system changes are not active until the server restarts.',
    );
    expect(banner.find('[data-admin-restart-reasons]').text()).toBe('Listen address');

    const after = drafts.get('system_config:system');
    expect(after?.revision).toBe(3);
    expect(drafts.isDirty('system_config:system')).toBe(false);
    const restartField = app.find('[data-admin-status-field="restart-required"]').text();
    expect(restartField).toContain('yes');
    expect(restartField).toContain('Listen address');
  });

  it('validates bounds, listen format, and trusted proxies inline and blocks Save', async () => {
    setup({ values: { server: { listen: '127.0.0.1:8080' } }, revision: 2 });
    const { app } = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();

    const maxBody = field(app, 'http.max_body_bytes');
    await maxBody.find('input').setValue('0');
    await nextTick();
    expect(maxBody.find('[data-system-field-error="http.max_body_bytes"]').text()).toContain(
      'must be at least 1',
    );
    expect(app.find('[data-footer-error]').text()).toContain('must be at least 1');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await maxBody.find('input').setValue('2');
    await nextTick();
    expect(maxBody.find('[data-system-field-error="http.max_body_bytes"]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    await field(app, 'server.listen').find('input').setValue('bad');
    await nextTick();
    expect(field(app, 'server.listen').find('[data-system-field-error="server.listen"]').text()).toContain(
      'host:port',
    );
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await field(app, 'server.listen').find('input').setValue('127.0.0.1:8080');
    await nextTick();
    expect(field(app, 'server.listen').find('[data-system-field-error="server.listen"]').exists()).toBe(
      false,
    );

    const addProxies = async (text: string) => {
      const input = field(app, 'http.trusted_proxies').find('input');
      (input.element as HTMLInputElement).value = text;
      await input.trigger('blur');
      await nextTick();
    };
    await addProxies('not-an-ip');
    expect(
      field(app, 'http.trusted_proxies').find('[data-system-field-error="http.trusted_proxies"]').text(),
    ).toContain('Invalid trusted proxy entry');
    expect(app.find('[data-system-validation-summary]').text()).toContain(
      'Fix 1 issue before saving.',
    );
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await field(app, 'http.trusted_proxies').find('[data-slot="itemDelete"]').trigger('click');
    await addProxies('127.0.0.1');
    await addProxies('10.0.0.0/8');
    expect(
      field(app, 'http.trusted_proxies').find('[data-system-field-error="http.trusted_proxies"]').exists(),
    ).toBe(false);
    expect(app.find('[data-system-validation-summary]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
  });

  it('handles 409 conflict Overwrite and Reload through the shared footer', async () => {
    setup({ values: { server: { listen: '127.0.0.1:8080' } }, revision: 2 });
    const conflict = {
      message: 'system config revision conflict',
      code: 'conflict',
      status: 409,
      current: {
        values: { server: { listen: '127.0.0.1:9001' } },
        revision: 9,
        updated_at: 1,
      },
    };
    adminSystemHarness.systemConfigUpdate.mockRejectedValueOnce(conflict);
    const { app } = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();

    await field(app, 'server.listen').find('input').setValue('127.0.0.1:9000');
    await nextTick();
    await clickSave(app);
    expect(app.find('[data-footer-conflict]').text()).toContain(
      'system config revision conflict',
    );
    expect(app.find('[data-footer-reload]').exists()).toBe(true);
    expect(app.find('[data-footer-overwrite]').exists()).toBe(true);

    adminSystemHarness.systemConfigUpdate.mockResolvedValueOnce({
      values: { server: { listen: '127.0.0.1:9000' } },
      revision: 10,
      restart_required: true,
    });
    adminSystemHarness.statusGet.mockResolvedValue(
      syscontrolStatusFixture({ restart_required: true, restart_reasons: ['listen'] }),
    );
    await app.find('[data-footer-overwrite]').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.systemConfigUpdate).toHaveBeenLastCalledWith({
      expected_revision: 9,
      patch: { server: { listen: '127.0.0.1:9000' } },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(useDraftsStore().get('system_config:system')?.revision).toBe(10);
    expect(app.find('[data-admin-restart-banner]').exists()).toBe(true);
    app.unmount();

    // Reload adopts the conflict current snapshot + revision.
    setup({ values: { server: { listen: '127.0.0.1:8080' } }, revision: 2 });
    adminSystemHarness.systemConfigUpdate.mockRejectedValueOnce(conflict);
    const reloadMount = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();
    await field(reloadMount.app, 'server.listen').find('input').setValue('127.0.0.1:9000');
    await nextTick();
    await clickSave(reloadMount.app);
    await reloadMount.app.find('[data-footer-reload]').trigger('click');
    await settleAdminSystem();
    expect(reloadMount.app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(reloadMount.app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(
      (field(reloadMount.app, 'server.listen').find('input').element as HTMLInputElement).value,
    ).toBe('127.0.0.1:9001');
    expect(useDraftsStore().get('system_config:system')?.revision).toBe(9);
  });

  it('confirms controls, calls store actions, shows feedback/errors, and refreshes status where needed', async () => {
    setup();
    const { app } = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();

    // Kick all sessions confirmation + singular/plural feedback.
    await app.find('[data-admin-control="kick-all"]').trigger('click');
    await settleAdminSystem();
    let dialog = bodyQuery('[role="dialog"]');
    expect(dialog.textContent).toContain('Kick all sessions');
    expect(dialog.textContent).toContain(
      'Sign out every session? Other devices must authenticate again. This window is also signed out.',
    );
    await bodyQuery('[data-confirm-dialog-confirm]').click();
    await settleAdminSystem();
    expect(adminSystemHarness.kickAllSessions).toHaveBeenCalledTimes(1);
    expect(toastText()).toContain('Revoked 1 session.');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    adminSystemHarness.kickAllSessions.mockResolvedValueOnce({ revoked: 3 });
    await app.find('[data-admin-control="kick-all"]').trigger('click');
    await settleAdminSystem();
    await bodyQuery('[data-confirm-dialog-confirm]').click();
    await settleAdminSystem();
    expect(toastText()).toContain('Revoked 3 sessions.');

    // Rotate signing key error keeps the confirm open with inline error, then cancel closes.
    adminSystemHarness.rotateKey.mockRejectedValueOnce({
      status: 403,
      code: 'forbidden',
      message: 'admin required',
    });
    await app.find('[data-admin-control="rotate-key"]').trigger('click');
    await settleAdminSystem();
    dialog = bodyQuery('[role="dialog"]');
    expect(dialog.textContent).toContain('Rotate signing key');
    expect(dialog.textContent).toContain('retired keys');
    await bodyQuery('[data-confirm-dialog-confirm]').click();
    await settleAdminSystem();
    expect(adminSystemHarness.rotateKey).toHaveBeenCalledTimes(1);
    expect(bodyQuery('[role="dialog"]').textContent).toContain('admin required');
    expect(app.find('[data-admin-control-feedback]').exists()).toBe(false);
    bodyQuery('[data-confirm-dialog-cancel]').click();
    await settleAdminSystem();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Rotate signing key success.
    await app.find('[data-admin-control="rotate-key"]').trigger('click');
    await settleAdminSystem();
    await bodyQuery('[data-confirm-dialog-confirm]').click();
    await settleAdminSystem();
    expect(adminSystemHarness.rotateKey).toHaveBeenCalledTimes(2);
    expect(toastText()).toContain(
      'Signing key key-2 created.',
    );

    // Re-listen confirmation reloads status.
    await app.find('[data-admin-control="relisten"]').trigger('click');
    await settleAdminSystem();
    expect(bodyQuery('[role="dialog"]').textContent).toContain('No restart is needed');
    const statusBeforeRelisten = adminSystemHarness.statusGet.mock.calls.length;
    await bodyQuery('[data-confirm-dialog-confirm]').click();
    await settleAdminSystem();
    expect(adminSystemHarness.relisten).toHaveBeenCalledTimes(1);
    expect(adminSystemHarness.statusGet.mock.calls.length).toBe(statusBeforeRelisten + 1);
    expect(toastText()).toContain('The server uses the saved address now.');

    // Restart confirmation exact title/message/label and status refresh.
    await app.find('[data-admin-control="restart"]').trigger('click');
    await settleAdminSystem();
    dialog = bodyQuery('[role="dialog"]');
    expect(dialog.textContent).toContain('Restart server');
    expect(dialog.textContent).toContain(
      'Restart the server process? Active streams and requests are interrupted.',
    );
    expect(bodyQuery('[data-confirm-dialog-confirm]').textContent).toContain('Restart server');
    const statusBeforeRestart = adminSystemHarness.statusGet.mock.calls.length;
    await bodyQuery('[data-confirm-dialog-confirm]').click();
    await settleAdminSystem();
    expect(adminSystemHarness.restart).toHaveBeenCalledTimes(1);
    expect(adminSystemHarness.statusGet.mock.calls.length).toBe(statusBeforeRestart + 1);
    expect(toastText()).toContain('Restart accepted.');
  });

  it('disables admin controls while a confirmation action is in flight', async () => {
    setup();
    const pending = deferred<{ revoked: number }>();
    adminSystemHarness.kickAllSessions.mockReturnValueOnce(pending.promise);
    const { app } = mountAdminSystemComponent(AdminSystemSection);
    await settleAdminSystem();

    await app.find('[data-admin-control="kick-all"]').trigger('click');
    await settleAdminSystem();
    bodyQuery('[data-confirm-dialog-confirm]').click();
    await settleAdminSystem();

    expect(app.find('[data-admin-control="kick-all"]').attributes('disabled')).toBeDefined();
    expect(app.find('[data-admin-control="relisten"]').attributes('disabled')).toBeDefined();
    expect(app.find('[data-admin-control="restart"]').attributes('disabled')).toBeDefined();
    expect(app.find('[data-admin-control="rotate-key"]').attributes('disabled')).toBeDefined();
    const confirm = bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]');
    expect(confirm.getAttribute('disabled')).not.toBeNull();
    expect(confirm.getAttribute('aria-busy')).toBe('true');

    pending.resolve({ revoked: 2 });
    await settleAdminSystem();

    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(app.find('[data-admin-control="kick-all"]').attributes('disabled')).toBeUndefined();
    expect(toastText()).toContain('Revoked 2 sessions.');
  });
});
