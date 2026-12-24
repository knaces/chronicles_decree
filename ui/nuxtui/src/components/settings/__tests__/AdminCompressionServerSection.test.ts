// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useDraftsStore } from '@/stores';

vi.mock('@/sync', async () => (await import('./admin-system-test-utils')).createAdminSystemSyncModule());

import AdminCompressionServerSection from '../admin/AdminCompressionServerSection.vue';
import {
  adminSystemHarness,
  companionStatusFixture,
  compressionStatusFixture,
  mountAdminSystemComponent,
  resetAdminSystemHarness,
  settleAdminSystem,
  syscontrolStatusFixture,
} from './admin-system-test-utils';

enableAutoUnmount(afterEach);

const COMPRESSION_PATHS = [
  'compression.server.enabled',
  'compression.server.endpoint',
  'compression.server.model',
  'compression.server.quantize',
  'compression.server.timeout_secs',
  'compression.server.max_per_scan',
  'compression.server.drop_consecutive',
  'compression.server.force_tokens',
  'compression.server.limits.max_keep_turns',
  'compression.server.limits.max_min_chars',
  'compression.server.scope.allowed_profiles',
  'compression.server.scope.custom_rate_min',
  'compression.server.scope.custom_rate_max',
  'compression.browser.rate',
  'compression.browser.quantize',
  'compression.browser.model',
  'compression.browser.force_tokens',
  'compression.browser.drop_consecutive',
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
    revision: options.revision ?? 1,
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

describe('AdminCompressionServerSection', () => {
  it('loads config + fresh status and renders policy leaves, groups, status tags, and scope note', async () => {
    const status = syscontrolStatusFixture({
      compression: compressionStatusFixture({
        enabled: true,
        ready: false,
        reason: 'llmlingua is not installed',
      }),
      companion: companionStatusFixture({ ready: false, setup_command: 'bash setup.sh' }),
    });
    setup({
      values: { compression: { server: { max_per_scan: 4, endpoint: '' } } },
      revision: 3,
      status,
    });
    const { app } = mountAdminSystemComponent(AdminCompressionServerSection);
    await settleAdminSystem();

    expect(app.find('[data-admin-section="compression-server"]').exists()).toBe(true);
    expect(adminSystemHarness.systemConfigGet).toHaveBeenCalledTimes(1);
    expect(adminSystemHarness.systemConfigGet).toHaveBeenCalledWith();
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(1);

    for (const path of COMPRESSION_PATHS) {
      expect(field(app, path).exists(), path).toBe(true);
    }
    expect(
      app.findAll('[data-compression-config-form] h3').map((heading) => heading.text()),
    ).toEqual(['Policy', 'Limits', 'Scope', 'Browser compression']);
    expect(app.find('[data-compression-config-revision]').text()).toContain('Revision 3');

    const statusSection = app.find('[data-compression-server-status]');
    expect(statusSection.exists()).toBe(true);
    expect(statusSection.find('[data-compression-status-enabled]').text()).toBe('enabled');
    expect(statusSection.find('[data-compression-unavailable-reason]').text()).toBe(
      'llmlingua is not installed',
    );
    expect(statusSection.find('[data-compression-setup-command]').text()).toBe('bash setup.sh');
    expect(statusSection.find('[data-compression-status-ready]').text()).toBe('not ready');
    expect(statusSection.find('[data-compression-engine-status="server"]').text()).toBe(
      'server: enabled, not ready',
    );
    expect(statusSection.find('[data-compression-engine-status="browser"]').text()).toBe(
      'browser: enabled, not ready',
    );
    expect(statusSection.find('[data-compression-local-worker]').text()).toContain(
      'browser worker: idle',
    );

    expect(app.find('[data-compression-scope-note]').text()).toContain('Settings > Compression');
    expect(app.find('[data-system-field="compression.keep_turns"]').exists()).toBe(false);
    expect(app.find('[data-system-field="compression.server_profile"]').exists()).toBe(false);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    expect(app.find('[data-footer-save]').text()).toContain('Save server compression policy');
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(app.find('[data-admin-restart-banner]').exists()).toBe(false);

    await app.find('[data-compression-status-refresh]').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);
  });

  it('shows a load error with Retry and reloads config and status fresh', async () => {
    resetAdminSystemHarness();
    adminSystemHarness.systemConfigGet.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'config offline',
    });
    const { app } = mountAdminSystemComponent(AdminCompressionServerSection);
    await settleAdminSystem();

    expect(app.find('[data-admin-load-error]').text()).toContain('config offline');
    expect(app.find('[data-footer-save]').exists()).toBe(false);
    expect(adminSystemHarness.systemConfigGet).toHaveBeenCalledTimes(1);
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(1);

    await app.find('[data-admin-retry]').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.systemConfigGet).toHaveBeenCalledTimes(2);
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);
    expect(app.find('[data-admin-load-error]').exists()).toBe(false);
    expect(field(app, 'compression.server.model').exists()).toBe(true);
  });

  it('validates custom rate ordering and saves one nested compression patch, adopting live echo', async () => {
    setup({ values: { compression: { server: { max_per_scan: 4 } } }, revision: 1 });
    const { app } = mountAdminSystemComponent(AdminCompressionServerSection);
    await settleAdminSystem();

    await field(app, 'compression.server.max_per_scan').find('input').setValue('2');
    const quantize = field(app, 'compression.server.quantize').findComponent(USelect) as any;
    await quantize.vm.$emit('update:modelValue', 'int8');
    const profiles = field(app, 'compression.server.scope.allowed_profiles').findComponent(
      USelectMenu,
    ) as any;
    await profiles.vm.$emit('update:modelValue', ['off', 'light']);
    await field(app, 'compression.server.scope.custom_rate_min').find('input').setValue('0.8');
    await field(app, 'compression.server.scope.custom_rate_max').find('input').setValue('0.2');
    await nextTick();

    expect(
      field(app, 'compression.server.scope.custom_rate_max').find(
        '[data-system-field-error="compression.server.scope.custom_rate_max"]',
      ).text(),
    ).toContain('Custom rate max must be at least custom rate min');
    expect(app.find('[data-system-validation-summary]').text()).toBe(
      'Fix 1 issue before saving.',
    );
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await field(app, 'compression.server.scope.custom_rate_max').find('input').setValue('0.9');
    const enabled = field(app, 'compression.server.enabled').findComponent(USwitch) as any;
    await enabled.vm.$emit('update:modelValue', false);
    await nextTick();
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    adminSystemHarness.systemConfigUpdate.mockResolvedValueOnce({
      values: {
        compression: {
          server: {
            enabled: false,
            max_per_scan: 2,
            quantize: 'int8',
            scope: {
              allowed_profiles: ['off', 'light'],
              custom_rate_min: 0.8,
              custom_rate_max: 0.9,
            },
          },
        },
      },
      revision: 2,
      restart_required: false,
    });
    await clickSave(app);

    expect(adminSystemHarness.systemConfigUpdate).toHaveBeenCalledTimes(1);
    expect(adminSystemHarness.systemConfigUpdate).toHaveBeenCalledWith({
      expected_revision: 1,
      patch: {
        compression: {
          server: {
            enabled: false,
            quantize: 'int8',
            max_per_scan: 2,
            scope: {
              allowed_profiles: ['off', 'light'],
              custom_rate_min: 0.8,
              custom_rate_max: 0.9,
            },
          },
        },
      },
    });
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(app.find('[data-admin-feedback]').text()).toBe('Compression server policy saved.');
    // Mock/server classifies compression policy as live: no restart required.
    expect(app.find('[data-admin-restart-banner]').exists()).toBe(false);
    expect(app.find('[data-compression-config-revision]').text()).toContain('Revision 2');

    const drafts = useDraftsStore();
    expect(drafts.get('system_config:compression-server')?.revision).toBe(2);
    expect(drafts.isDirty('system_config:compression-server')).toBe(false);
    expect(drafts.drafts['system_config:system']).toBeUndefined();
  });

  it('shows the restart banner when the save response or status requires a restart', async () => {
    setup({ values: {}, revision: 0 });
    const { app } = mountAdminSystemComponent(AdminCompressionServerSection);
    await settleAdminSystem();

    await field(app, 'compression.server.max_per_scan').find('input').setValue('2');
    await nextTick();
    adminSystemHarness.systemConfigUpdate.mockResolvedValueOnce({
      values: { compression: { server: { max_per_scan: 2 } } },
      revision: 1,
      restart_required: true,
    });
    adminSystemHarness.statusGet.mockResolvedValue(
      syscontrolStatusFixture({ restart_required: true, restart_reasons: ['config'] }),
    );
    await clickSave(app);

    expect(app.find('[data-admin-feedback]').text()).toContain(
      'Compression server policy saved. Restart the server to apply.',
    );
    const banner = app.find('[data-admin-restart-banner]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain(
      'Restart required: saved system changes are not active until the server restarts.',
    );
    expect(banner.find('[data-admin-restart-reasons]').text()).toBe('Configuration');
  });

  it('handles 409 conflict Overwrite with the conflict revision under its own draft key', async () => {
    setup({ values: { compression: { server: { max_per_scan: 4 } } }, revision: 1 });
    adminSystemHarness.systemConfigUpdate.mockRejectedValueOnce({
      message: 'system config revision conflict',
      code: 'conflict',
      status: 409,
      current: {
        values: { compression: { server: { max_per_scan: 3 } } },
        revision: 7,
        updated_at: 1,
      },
    });
    const { app } = mountAdminSystemComponent(AdminCompressionServerSection);
    await settleAdminSystem();

    await field(app, 'compression.server.max_per_scan').find('input').setValue('2');
    await nextTick();
    await clickSave(app);
    expect(app.find('[data-footer-conflict]').text()).toContain(
      'system config revision conflict',
    );

    adminSystemHarness.systemConfigUpdate.mockResolvedValueOnce({
      values: { compression: { server: { max_per_scan: 2 } } },
      revision: 8,
      restart_required: false,
    });
    await app.find('[data-footer-overwrite]').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.systemConfigUpdate).toHaveBeenLastCalledWith({
      expected_revision: 7,
      patch: { compression: { server: { max_per_scan: 2 } } },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(useDraftsStore().get('system_config:compression-server')?.revision).toBe(8);
  });
});
