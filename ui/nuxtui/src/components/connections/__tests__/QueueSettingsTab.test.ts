// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import { useDraftsStore } from '@/stores';
import type { ProfileConfigResponse } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('../../../composables/__tests__/profile-test-utils')).createProfileSyncModule());

import QueueSettingsTab from '../QueueSettingsTab.vue';
import {
  makeConfig,
  makeDefaults,
  makeEffective,
  mountProfileComponent,
  profileHarness,
  resetProfileHarness,
  settleProfile,
} from '../../../composables/__tests__/profile-test-utils';

enableAutoUnmount(afterEach);

const QUEUE_CONFIG = {
  generation: {
    api_slots: 4,
    connection_slots: 2,
    max_global_jobs: 8,
    adaptive: {
      enabled: true,
      pool_max: 4,
      initial_cooldown_secs: 1,
      max_cooldown_secs: 30,
      max_retry_wait_secs: 60,
    },
  },
};

const QUEUE_EFFECTIVE = {
  generation: {
    api_slots: 4,
    connection_slots: 2,
    max_global_jobs: 8,
    max_chat_jobs: 2,
    adaptive: {
      enabled: true,
      min_concurrency: 1,
      pool_max: 4,
      increment_timer_secs: 10,
      initial_cooldown_secs: 1,
      max_cooldown_secs: 30,
      max_retry_wait_secs: 60,
      max_attempts: 3,
    },
  },
};

const QUEUE_PROVENANCE = [
  { path: 'generation.api_slots', status: 'edited' },
  { path: 'generation.max_chat_jobs', status: 'seeded' },
  { path: 'generation.adaptive.enabled', status: 'edited' },
  { path: 'generation.adaptive.max_attempts', status: 'missing' },
];

const QUEUE_FIELDS = [
  'generation.api_slots',
  'generation.connection_slots',
  'generation.max_global_jobs',
  'generation.max_chat_jobs',
  'generation.adaptive.enabled',
  'generation.adaptive.min_concurrency',
  'generation.adaptive.pool_max',
  'generation.adaptive.increment_timer_secs',
  'generation.adaptive.initial_cooldown_secs',
  'generation.adaptive.max_cooldown_secs',
  'generation.adaptive.max_retry_wait_secs',
  'generation.adaptive.max_attempts',
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface SetupOptions {
  config?: Record<string, unknown>;
  revision?: number;
  effective?: Record<string, unknown>;
  provenance?: Array<{ path: string; status: string }>;
}

function setup(options: SetupOptions = {}) {
  resetProfileHarness();
  profileHarness.connectionsList.mockResolvedValue([]);
  profileHarness.configGet.mockResolvedValue(
    makeConfig(options.config ?? QUEUE_CONFIG, options.revision ?? 2),
  );
  profileHarness.effectiveGet.mockResolvedValue(makeEffective(options.effective ?? QUEUE_EFFECTIVE));
  profileHarness.defaultsGet.mockResolvedValue(makeDefaults(options.provenance ?? QUEUE_PROVENANCE));
}

function drafts(): any {
  return useDraftsStore().drafts['profile_config:global-queue'];
}

function field(app: ReturnType<typeof mountProfileComponent>['app'], path: string) {
  return app.find(`[data-profile-field="${path}"]`);
}

function profileFieldComponent(
  app: ReturnType<typeof mountProfileComponent>['app'],
  path: string,
) {
  return app.findAllComponents(ConfigField).find((component) => component.props('path') === path);
}

async function clickSave(app: ReturnType<typeof mountProfileComponent>['app']): Promise<void> {
  await app.find('[data-footer-save]').trigger('click');
  await settleProfile();
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('QueueSettingsTab', () => {
  it('renders queue/adaptive fields with badges, effective values, and one footer Save', async () => {
    setup();
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();

    expect(app.find('[data-profile-form="global-queue"]').exists()).toBe(true);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    const save = app.find('[data-footer-save]');
    expect(save.text()).toContain('Save queue settings');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(app.find('[data-profile-body] [data-footer-save]').exists()).toBe(false);

    expect(profileHarness.library.characters.list).not.toHaveBeenCalled();
    expect(profileHarness.library.promptbook.list).not.toHaveBeenCalled();
    for (const path of QUEUE_FIELDS) {
      expect(field(app, path).exists(), path).toBe(true);
    }
    expect(app.find('[data-profile-advanced-toggle]').exists()).toBe(false);

    const stored = field(app, 'generation.api_slots');
    expect(stored.find('[data-profile-stored="true"]').text()).toBe('Stored');
    expect(stored.find('[data-profile-seed="edited"]').text()).toBe('Seed: edited');
    expect(stored.find('[data-profile-effective]').text()).toContain('4');
    expect(stored.find('[data-profile-reset]').exists()).toBe(true);

    const inherited = field(app, 'generation.max_chat_jobs');
    expect(inherited.find('[data-profile-stored="false"]').text()).toBe('Inherited');
    expect(inherited.find('[data-profile-seed="seeded"]').text()).toBe('Seed: seeded');
    expect(inherited.find('[data-profile-effective]').text()).toContain('2');
    expect(inherited.find('[data-profile-reset]').exists()).toBe(false);
    expect(inherited.find('[data-profile-seed="missing"]').exists()).toBe(false);

    const missing = field(app, 'generation.adaptive.max_attempts');
    expect(missing.find('[data-profile-seed="missing"]').text()).toBe('Seed: missing');
    expect(missing.find('[data-profile-effective]').text()).toContain('3');

    // Simple integer/boolean queue leaves use the same compact inline rows
    // as Settings > Scroll/Compression (label left, control right).
    expect(profileFieldComponent(app, 'generation.api_slots')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'generation.adaptive.enabled')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'generation.adaptive.max_attempts')?.props('inline')).toBe(
      true,
    );
    const panel = app.find('[data-profile-body]');
    expect(panel.classes()).toContain('gap-4');
    expect(panel.classes()).not.toContain('gap-6');
  });

  it('edits nested adaptive settings, toggles the boolean switch, and saves one nested patch', async () => {
    setup();
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();

    await field(app, 'generation.api_slots').find('input').setValue('6');
    await field(app, 'generation.adaptive.min_concurrency').find('input').setValue('2');
    await field(app, 'generation.adaptive.pool_max').find('input').setValue('6');
    await nextTick();

    const toggle = field(app, 'generation.adaptive.enabled').findComponent(USwitch) as any;
    expect(toggle.props('modelValue')).toBe(true);
    await toggle.vm.$emit('update:modelValue', false);
    await nextTick();

    const draft = drafts().value as {
      generation: {
        api_slots: number;
        adaptive: {
          enabled: boolean;
          min_concurrency: number;
          pool_max: number;
        };
      };
    };
    expect(draft.generation.api_slots).toBe(6);
    expect(draft.generation.adaptive.enabled).toBe(false);
    expect(draft.generation.adaptive.min_concurrency).toBe(2);
    expect(draft.generation.adaptive.pool_max).toBe(6);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          generation: {
            ...QUEUE_CONFIG.generation,
            api_slots: 6,
            adaptive: {
              ...QUEUE_CONFIG.generation.adaptive,
              enabled: false,
              min_concurrency: 2,
              pool_max: 6,
            },
          },
        },
        3,
      ),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledTimes(1);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 2,
      patch: {
        generation: {
          api_slots: 6,
          adaptive: {
            enabled: false,
            min_concurrency: 2,
            pool_max: 6,
          },
        },
      },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(drafts().revision).toBe(3);
  });

  it('validates integer bounds locally and blocks Save while invalid', async () => {
    setup();
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();

    const apiSlots = field(app, 'generation.api_slots');
    await apiSlots.find('input').setValue('6');
    await nextTick();
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    await apiSlots.find('input').setValue('-1');
    await nextTick();
    expect(apiSlots.find('[data-profile-error]').text()).toContain('must be at least 0');
    expect(app.find('[data-footer-error]').text()).toContain('must be at least 0');
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await apiSlots.find('input').setValue('1.5');
    await nextTick();
    expect(apiSlots.find('[data-profile-error]').text()).toContain('must be an integer');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await apiSlots.find('input').setValue('nope');
    await nextTick();
    expect(apiSlots.find('[data-profile-error]').text()).toContain('must be an integer');

    const cooldown = field(app, 'generation.adaptive.initial_cooldown_secs');
    await cooldown.find('input').setValue('-1');
    await nextTick();
    expect(cooldown.find('[data-profile-error]').text()).toContain('must be at least 0');
    expect(app.find('[data-footer-error]').text()).toContain('must be at least 0');

    await cooldown.find('input').setValue('0');
    await apiSlots.find('input').setValue('6');
    await nextTick();
    expect(apiSlots.find('[data-profile-error]').exists()).toBe(false);
    expect(cooldown.find('[data-profile-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
    const draft = drafts().value as {
      generation: { api_slots: number; adaptive: { initial_cooldown_secs: number } };
    };
    expect(draft.generation.api_slots).toBe(6);
    expect(draft.generation.adaptive.initial_cooldown_secs).toBe(0);
  });

  it('clears a stored leaf through reset or empty numeric input with a clear path', async () => {
    setup({
      config: { generation: { api_slots: 4 } },
      effective: QUEUE_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();

    const apiSlots = field(app, 'generation.api_slots');
    await apiSlots.find('input').setValue('');
    await nextTick();
    expect(drafts().value.generation).toBeUndefined();
    expect(apiSlots.find('[data-profile-stored="false"]').text()).toBe('Inherited');
    expect(apiSlots.find('[data-profile-reset]').exists()).toBe(false);

    await app.find('[data-footer-cancel]').trigger('click');
    await nextTick();
    expect((drafts().value as { generation: { api_slots: number } }).generation.api_slots).toBe(4);

    const reset = apiSlots.find('[data-profile-reset]');
    expect(reset.exists()).toBe(true);
    await reset.trigger('click');
    await nextTick();
    expect(drafts().value.generation).toBeUndefined();

    profileHarness.configPatch.mockResolvedValueOnce(makeConfig({}, 3));
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 2,
      clear: ['generation.api_slots'],
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('uses the effective boolean for an inherited switch and stores an override on toggle', async () => {
    setup({
      config: {},
      effective: QUEUE_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();

    const fieldEl = field(app, 'generation.adaptive.enabled');
    expect(fieldEl.find('[data-profile-stored="false"]').text()).toBe('Inherited');
    const toggle = fieldEl.findComponent(USwitch) as any;
    expect(toggle.props('modelValue')).toBe(true);

    await toggle.vm.$emit('update:modelValue', false);
    await nextTick();
    expect(
      (drafts().value as { generation: { adaptive: { enabled: boolean } } }).generation.adaptive
        .enabled,
    ).toBe(false);
    expect(fieldEl.find('[data-profile-stored="true"]').text()).toBe('Stored');

    await fieldEl.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(drafts().value.generation).toBeUndefined();
    // Revert is visible in the row: switch back to the inherited value and
    // the reset affordance disappears once nothing remains to revert.
    expect((fieldEl.findComponent(USwitch) as any).props('modelValue')).toBe(true);
    expect(fieldEl.find('[data-profile-reset]').exists()).toBe(false);
  });

  it('shows Reset for a boolean toggled back to its inherited value and reset removes the leaf', async () => {
    setup({
      config: {},
      effective: {
        generation: {
          ...QUEUE_EFFECTIVE.generation,
          adaptive: { ...QUEUE_EFFECTIVE.generation.adaptive, enabled: false },
        },
      },
      provenance: [],
    });
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();

    const fieldEl = field(app, 'generation.adaptive.enabled');
    // Pristine inherited row: no draft leaf, so no Reset affordance.
    expect(fieldEl.find('[data-profile-stored="false"]').text()).toBe('Inherited');
    expect(fieldEl.find('[data-profile-reset]').exists()).toBe(false);

    const toggle = fieldEl.findComponent(USwitch) as any;
    expect(toggle.props('modelValue')).toBe(false);
    await toggle.vm.$emit('update:modelValue', true);
    await nextTick();
    expect(
      (drafts().value as { generation: { adaptive: { enabled: boolean } } }).generation.adaptive
        .enabled,
    ).toBe(true);
    expect(fieldEl.find('[data-profile-reset]').exists()).toBe(true);

    // Toggling back to the inherited value still writes an explicit leaf:
    // the row must keep its Reset affordance so the override is revertible.
    await toggle.vm.$emit('update:modelValue', false);
    await nextTick();
    expect(
      (drafts().value as { generation: { adaptive: { enabled: boolean } } }).generation.adaptive
        .enabled,
    ).toBe(false);
    expect(fieldEl.find('[data-profile-stored="true"]').text()).toBe('Stored');
    expect(fieldEl.find('[data-profile-reset]').exists()).toBe(true);

    await fieldEl.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(drafts().value.generation).toBeUndefined();
    expect((fieldEl.findComponent(USwitch) as any).props('modelValue')).toBe(false);
    expect(fieldEl.find('[data-profile-stored="false"]').text()).toBe('Inherited');
    expect(fieldEl.find('[data-profile-reset]').exists()).toBe(false);
  });

  it('handles 409 conflict Reload and Overwrite with the shared footer', async () => {
    setup({
      config: { generation: { api_slots: 4 } },
      revision: 2,
      effective: QUEUE_EFFECTIVE,
      provenance: [],
    });
    profileHarness.configPatch.mockRejectedValueOnce({
      message: 'Queue config changed elsewhere',
      code: 'conflict',
      status: 409,
      current: { values: { generation: { api_slots: 5 } }, revision: 9, updated_at: 1 },
    });
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();

    await field(app, 'generation.api_slots').find('input').setValue('6');
    await nextTick();
    await clickSave(app);
    expect(app.find('[data-footer-conflict]').text()).toContain('Queue config changed elsewhere');
    expect(app.find('[data-footer-reload]').exists()).toBe(true);
    expect(app.find('[data-footer-overwrite]').exists()).toBe(true);

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig({ generation: { api_slots: 6 } }, 10),
    );
    await app.find('[data-footer-overwrite]').trigger('click');
    await settleProfile();
    expect(profileHarness.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 9,
      patch: { generation: { api_slots: 6 } },
    });

    setup({
      config: { generation: { api_slots: 4 } },
      revision: 2,
      effective: QUEUE_EFFECTIVE,
      provenance: [],
    });
    profileHarness.configPatch.mockRejectedValueOnce({
      message: 'Queue config changed elsewhere',
      code: 'conflict',
      status: 409,
      current: { values: { generation: { api_slots: 5 } }, revision: 9, updated_at: 1 },
    });
    const reloadMount = mountProfileComponent(QueueSettingsTab);
    await settleProfile();
    await field(reloadMount.app, 'generation.api_slots').find('input').setValue('6');
    await nextTick();
    await clickSave(reloadMount.app);
    await reloadMount.app.find('[data-footer-reload]').trigger('click');
    await settleProfile();
    expect(reloadMount.app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(reloadMount.app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(
      (field(reloadMount.app, 'generation.api_slots').find('input').element as HTMLInputElement)
        .value,
    ).toBe('5');
    expect(drafts().revision).toBe(9);
  });

  it('shows loading and load error with Retry', async () => {
    setup();
    const pending = deferred<ProfileConfigResponse>();
    profileHarness.configGet.mockReturnValueOnce(pending.promise);
    const loadingMount = mountProfileComponent(QueueSettingsTab);
    await nextTick();
    await nextTick();
    const loading = loadingMount.app.find('[data-profile-loading]');
    expect(loading.exists()).toBe(true);
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(loadingMount.app.find('[data-profile-form="global-queue"]').exists()).toBe(true);
    pending.resolve(makeConfig(QUEUE_CONFIG, 2));
    await settleProfile();
    expect(loadingMount.app.find('[data-profile-loading]').exists()).toBe(false);
    expect(field(loadingMount.app, 'generation.api_slots').exists()).toBe(true);
    loadingMount.app.unmount();

    setup();
    profileHarness.configGet.mockRejectedValueOnce({
      message: 'Config unavailable',
      code: 'internal',
      status: 500,
    });
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();
    const error = app.find('[data-profile-load-error]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('Config unavailable');
    const callsBefore = profileHarness.configGet.mock.calls.length;
    await app.find('[data-profile-retry]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet.mock.calls.length).toBe(callsBefore + 1);
    expect(app.find('[data-profile-load-error]').exists()).toBe(false);
    expect(field(app, 'generation.api_slots').exists()).toBe(true);
  });

  it('revalidates on mount once, then keeps dirty content/local invalid text while refreshing with stale banner', async () => {
    setup();
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(1);
    expect(app.find('[data-profile-loading]').exists()).toBe(false);

    await field(app, 'generation.api_slots').find('input').setValue('6');
    const cooldown = field(app, 'generation.adaptive.initial_cooldown_secs');
    await cooldown.find('input').setValue('bad');
    await nextTick();
    expect(cooldown.find('[data-profile-error]').text()).toContain('must be an integer');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    const pending = deferred<ProfileConfigResponse>();
    profileHarness.configGet.mockReturnValueOnce(pending.promise);
    await app.find('[data-profile-refresh]').trigger('click');
    await nextTick();
    expect(app.find('[data-profile-form="global-queue"]').attributes('aria-busy')).toBe('true');
    expect(app.find('[data-profile-refreshing]').exists()).toBe(true);
    expect(app.find('[data-profile-loading]').exists()).toBe(false);
    expect(field(app, 'generation.api_slots').exists()).toBe(true);

    pending.resolve(
      makeConfig({ generation: { ...QUEUE_CONFIG.generation, api_slots: 8 } }, 5),
    );
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(2);
    expect(app.find('[data-profile-refreshing]').exists()).toBe(false);
    expect(app.find('[data-profile-form="global-queue"]').attributes('aria-busy')).toBeUndefined();
    expect(app.find('[data-profile-stale]').exists()).toBe(true);
    expect(
      (field(app, 'generation.api_slots').find('input').element as HTMLInputElement).value,
    ).toBe('6');
    expect((cooldown.find('input').element as HTMLInputElement).value).toBe('bad');
    expect(cooldown.find('[data-profile-error]').text()).toContain('must be an integer');
    expect((drafts().value as { generation: { api_slots: number } }).generation.api_slots).toBe(6);

    profileHarness.configGet.mockResolvedValueOnce(
      makeConfig({ generation: { ...QUEUE_CONFIG.generation, api_slots: 8 } }, 5),
    );
    await app.find('[data-profile-stale-refresh]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(3);
    expect(app.find('[data-profile-stale]').exists()).toBe(true);
    expect(
      (field(app, 'generation.api_slots').find('input').element as HTMLInputElement).value,
    ).toBe('6');
  });

  it('retains loaded content with an inline refresh error on refresh failure and clears it on retry', async () => {
    setup();
    const { app } = mountProfileComponent(QueueSettingsTab);
    await settleProfile();
    await field(app, 'generation.api_slots').find('input').setValue('6');
    await nextTick();

    profileHarness.configGet.mockRejectedValueOnce({
      message: 'Queue refresh unavailable',
      code: 'internal',
      status: 500,
      requestId: 'req-q',
    });
    await app.find('[data-profile-refresh]').trigger('click');
    await settleProfile();
    const refreshError = app.find('[data-profile-refresh-error]');
    expect(refreshError.exists()).toBe(true);
    expect(refreshError.text()).toContain('Queue refresh unavailable');
    expect(refreshError.text()).toContain('Request ID: req-q');
    expect(app.find('[data-profile-load-error]').exists()).toBe(false);
    expect(app.find('[data-profile-loading]').exists()).toBe(false);
    expect((field(app, 'generation.api_slots').find('input').element as HTMLInputElement).value).toBe(
      '6',
    );
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    await app.find('[data-profile-refresh]').trigger('click');
    await settleProfile();
    expect(app.find('[data-profile-refresh-error]').exists()).toBe(false);
    expect(field(app, 'generation.api_slots').exists()).toBe(true);
  });

  it('revalidates once on remount when the profile store is already loaded without a skeleton', async () => {
    setup();
    const first = mountProfileComponent(QueueSettingsTab);
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(1);
    expect(first.app.find('[data-profile-loading]').exists()).toBe(false);
    first.app.unmount();

    const second = mountProfileComponent(QueueSettingsTab, first.pinia);
    await nextTick();
    expect(second.app.find('[data-profile-loading]').exists()).toBe(false);
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(2);
    expect(second.app.find('[data-profile-form="global-queue"]').exists()).toBe(true);
    expect(second.app.find('[data-profile-refreshing]').exists()).toBe(false);
    expect(field(second.app, 'generation.api_slots').exists()).toBe(true);
  });
});
