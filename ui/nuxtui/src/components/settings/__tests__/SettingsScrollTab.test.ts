// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import { useDraftsStore } from '@/stores';

vi.mock('@/sync', async () => (await import('../../../composables/__tests__/profile-test-utils')).createProfileSyncModule());

import SettingsScrollTab from '../SettingsScrollTab.vue';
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

const SCROLL_CONFIG = {
  scroll: {
    turn_grouping: 'full_round',
    lore: { percent: 20, tokens: 1500 },
    connection: {
      budget: {
        mode: 'simple',
        preset: 'balanced',
        compression: 'off',
        recent_rounds: 2,
        rebuild_turns: 1,
        shares: { reserved: 30, verbatim: 40, compression: 10 },
      },
      cache: {
        ttl_secs: 300,
        death_secs: 600,
        previous_response_id: 'auto',
        prompt_cache_key: 'auto',
        breakpoints: 'auto',
        breakpoint_ttl: '5m',
        billing_mode: 'payg',
        keepalive: 'auto',
      },
    },
  },
};

const SCROLL_EFFECTIVE = {
  scroll: {
    turn_grouping: 'full_round',
    party_turn_grouping: 'full_round',
    lore: {
      allow_overage: false,
      percent: 10,
      tokens: 1000,
      append_percent: 10,
      append_tokens: 500,
      transient_percent: 10,
    },
    connection: {
      budget: {
        mode: 'simple',
        preset: 'balanced',
        compression: 'off',
        rebuild_turns: 1,
        recent_rounds: 2,
        shares: { reserved: 30, verbatim: 40, compression: 10 },
      },
      cache: {
        ttl_secs: 300,
        death_secs: 600,
        previous_response_id: 'auto',
        prompt_cache_key: 'auto',
        breakpoints: 'auto',
        breakpoint_ttl: '5m',
        billing_mode: 'payg',
        keepalive: 'auto',
      },
    },
  },
};

const SCROLL_FIELDS = [
  'scroll.turn_grouping',
  'scroll.party_turn_grouping',
  'scroll.lore.allow_overage',
  'scroll.lore.percent',
  'scroll.lore.tokens',
  'scroll.lore.append_percent',
  'scroll.lore.append_tokens',
  'scroll.lore.transient_percent',
  'scroll.recall.max_tokens',
  'scroll.examples.mode',
  'scroll.examples.turns',
  'scroll.connection.budget.mode',
  'scroll.connection.budget.preset',
  'scroll.connection.cache.ttl_secs',
  'scroll.connection.cache.death_secs',
  'scroll.connection.cache.previous_response_id',
  'scroll.connection.cache.prompt_cache_key',
  'scroll.connection.cache.breakpoints',
  'scroll.connection.cache.breakpoint_ttl',
  'scroll.connection.cache.billing_mode',
  'scroll.connection.cache.keepalive',
];

// Only on the Advanced tab of the context split.
const ADVANCED_FIELDS = [
  'scroll.connection.budget.cot',
  'scroll.connection.budget.recent_rounds',
  'scroll.connection.budget.rebuild_turns',
  'scroll.connection.budget.shares.reserved',
  'scroll.connection.budget.shares.verbatim',
  'scroll.connection.budget.shares.compression',
];

const SCROLL_PROVENANCE = [
  { path: 'scroll.turn_grouping', status: 'edited' },
  { path: 'scroll.party_turn_grouping', status: 'seeded' },
  { path: 'scroll.connection.budget.mode', status: 'edited' },
  { path: 'scroll.connection.budget.shares.reserved', status: 'edited' },
];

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
    makeConfig(options.config ?? SCROLL_CONFIG, options.revision ?? 2),
  );
  profileHarness.effectiveGet.mockResolvedValue(
    makeEffective(options.effective ?? SCROLL_EFFECTIVE),
  );
  profileHarness.defaultsGet.mockResolvedValue(
    makeDefaults(options.provenance ?? SCROLL_PROVENANCE),
  );
}

function drafts(): any {
  return useDraftsStore().drafts['profile_config:scroll'];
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

describe('SettingsScrollTab', () => {
  it('renders all scroll/grouping/budget/cache fields and one sticky footer Save', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    expect(app.find('[data-profile-form="scroll"]').exists()).toBe(true);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    const save = app.find('[data-footer-save]');
    expect(save.text()).toContain('Save scroll settings');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(app.find('[data-profile-body] [data-footer-save]').exists()).toBe(false);

    for (const path of SCROLL_FIELDS) {
      expect(field(app, path).exists(), path).toBe(true);
    }
    for (const heading of [
      'Turn grouping',
      'Lore budget',
      'Context split',
      'Prompt cache',
    ]) {
      expect(app.text()).toContain(heading);
    }
    const stored = field(app, 'scroll.turn_grouping');
    expect(stored.attributes('data-profile-stored')).toBe('true');
    expect(stored.attributes('data-profile-seed')).toBe('edited');
    expect(stored.find('[data-profile-reset]').exists()).toBe(true);
    const inherited = field(app, 'scroll.party_turn_grouping');
    expect(inherited.attributes('data-profile-stored')).toBe('false');
    expect(inherited.find('[data-profile-reset]').exists()).toBe(false);
    // Simple single-value options render as compact inline rows.
    expect(profileFieldComponent(app, 'scroll.turn_grouping')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'scroll.lore.allow_overage')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'scroll.lore.tokens')?.props('inline')).toBe(true);
  });

  it('shows only the fields of the chosen tab and keeps the Advanced values', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();
    const pick = async (tab: string) => {
      const trigger = app.findAll('[role="tab"]').find((el) => el.find(`[data-budget-tab="${tab}"]`).exists())!;
      await trigger.trigger('mousedown', { button: 0 });
      await trigger.trigger('click');
      await nextTick();
    };
    for (const path of ADVANCED_FIELDS) expect(field(app, path).exists(), path).toBe(false);

    await pick('advanced');
    for (const path of ADVANCED_FIELDS) expect(field(app, path).exists(), path).toBe(true);
    expect(field(app, 'scroll.connection.budget.preset').exists()).toBe(false);
    expect(app.findAll('[data-budget-fields] [data-field-group] legend').map((el) => el.text())).toEqual([
      'Shares in percent',
      'Chat history',
    ]);
    const reserved = field(app, 'scroll.connection.budget.shares.reserved').find('input');
    expect((reserved.element as HTMLInputElement).value).toBe('30');

    await pick('simple');
    for (const path of ADVANCED_FIELDS) expect(field(app, path).exists(), path).toBe(false);
    expect((drafts().value as typeof SCROLL_CONFIG).scroll.connection.budget.shares.reserved).toBe(30);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('switches COT in Advanced, prefilled with what the preset does', async () => {
    const values = { scroll: { connection: { budget: { mode: 'advanced', preset: 'traditional' } } } };
    setup({ config: values, effective: values });
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();
    const toggle = () => field(app, 'scroll.connection.budget.cot').find('[role="switch"]');
    expect(toggle().attributes('aria-checked')).toBe('false');
    expect(app.find('[data-budget-fields]').text()).toContain('Its room goes to Verbatim');
    await toggle().trigger('click');
    expect(toggle().attributes('aria-checked')).toBe('true');
    expect(drafts().value.scroll.connection.budget.cot).toBe(true);
    const cot = () => app.find<HTMLInputElement>('[data-budget-share="summary"] input, input[data-budget-share="summary"]').element;
    expect(cot().value).toMatch(/, auto$/);
    expect(cot().disabled).toBe(true);
  });

  it('validates that budget shares total at most 100 via the profile form core and blocks Save', async () => {
    const advancedConfig = {
      scroll: {
        ...SCROLL_CONFIG.scroll,
        connection: {
          ...SCROLL_CONFIG.scroll.connection,
          budget: { ...SCROLL_CONFIG.scroll.connection.budget, mode: 'advanced' },
        },
      },
    };
    const advancedEffective = {
      scroll: {
        ...SCROLL_EFFECTIVE.scroll,
        connection: {
          ...SCROLL_EFFECTIVE.scroll.connection,
          budget: { ...SCROLL_EFFECTIVE.scroll.connection.budget, mode: 'advanced' },
        },
      },
    };
    setup({
      config: advancedConfig,
      effective: advancedEffective,
      provenance: [],
    });
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const reserved = field(app, 'scroll.connection.budget.shares.reserved');
    await reserved.find('input').setValue('60');
    await nextTick();

    expect(reserved.find('[data-profile-error]').text()).toContain(
      'or all parts are more than 100% together',
    );
    expect(app.find('[data-footer-error]').text()).toContain('or all parts are more than 100% together');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    // It is taken once another part makes room for it.
    await field(app, 'scroll.connection.budget.shares.verbatim').find('input').setValue('0');
    await nextTick();
    expect(reserved.find('[data-profile-error]').exists()).toBe(false);
    expect(
      (drafts().value as typeof SCROLL_CONFIG).scroll.connection.budget.shares,
    ).toMatchObject({ reserved: 60, verbatim: 0 });

    await reserved.find('input').setValue('40');
    await nextTick();
    expect(reserved.find('[data-profile-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
  });

  it('dirty Save sends one profile patch with expected_revision and adopts the server echo', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const grouping = field(app, 'scroll.turn_grouping').findComponent(USelect) as any;
    await grouping.vm.$emit('update:modelValue', 'party_rows');
    await field(app, 'scroll.lore.tokens').find('input').setValue('2048');
    await nextTick();
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          scroll: {
            ...SCROLL_CONFIG.scroll,
            turn_grouping: 'party_rows',
            lore: { ...SCROLL_CONFIG.scroll.lore, tokens: 2048 },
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
        scroll: {
          turn_grouping: 'party_rows',
          lore: { tokens: 2048 },
        },
      },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(drafts().revision).toBe(3);
  });

  it('offers Reset only for values that differ from the default, and tracks dirtiness by meaning', async () => {
    setup({
      // Seeded profile: a stored leaf that equals the shipped default.
      config: { scroll: { turn_grouping: 'full_round' } },
      revision: 2,
      effective: SCROLL_EFFECTIVE,
      provenance: [],
    });
    profileHarness.defaultsGet.mockResolvedValue({
      ...makeDefaults(),
      configs: [{ id: 'scroll', values: { scroll: { turn_grouping: 'full_round' } } }],
    } as never);
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const grouping = field(app, 'scroll.turn_grouping');
    const select = grouping.findComponent(USelect) as any;
    const dirty = () => app.find('[data-footer-save]').attributes('data-dirty');
    expect(grouping.find('[data-profile-reset]').exists()).toBe(false);

    await select.vm.$emit('update:modelValue', 'single_response');
    await nextTick();
    expect(grouping.find('[data-profile-reset]').exists()).toBe(true);
    expect(dirty()).toBe('true');

    // Back to the loaded (and default) value: nothing to reset or save.
    await select.vm.$emit('update:modelValue', 'full_round');
    await nextTick();
    expect(grouping.find('[data-profile-reset]').exists()).toBe(false);
    expect(dirty()).toBe('false');

    await select.vm.$emit('update:modelValue', 'single_response');
    await nextTick();
    await grouping.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect((grouping.findComponent(USelect) as any).props('modelValue')).toBe('full_round');
    expect(grouping.find('[data-profile-reset]').exists()).toBe(false);
    expect(dirty()).toBe('false');
  });

  it('Reset on a stored override restores the shipped default and saves it', async () => {
    setup({
      config: { scroll: { turn_grouping: 'single_response' } },
      revision: 2,
      effective: SCROLL_EFFECTIVE,
      provenance: [],
    });
    profileHarness.defaultsGet.mockResolvedValue({
      ...makeDefaults(),
      configs: [{ id: 'scroll', values: { scroll: { turn_grouping: 'full_round' } } }],
    } as never);
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const grouping = field(app, 'scroll.turn_grouping');
    await grouping.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect((grouping.findComponent(USelect) as any).props('modelValue')).toBe('full_round');
    profileHarness.configPatch.mockResolvedValueOnce(makeConfig({}, 3));
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 2,
      patch: { scroll: { turn_grouping: 'full_round' } },
    });
  });

  it('edits the recall budget, offers Reset only off the shipped 0, and saves the patch', async () => {
    setup({ config: { scroll: { recall: { max_tokens: 0 } } }, provenance: [] });
    profileHarness.defaultsGet.mockResolvedValue({
      ...makeDefaults(),
      configs: [{ id: 'scroll', values: { scroll: { recall: { max_tokens: 0 } } } }],
    } as never);
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const recall = field(app, 'scroll.recall.max_tokens');
    expect(recall.text()).toContain('0 is off');
    expect(recall.find('[data-profile-reset]').exists()).toBe(false);
    await recall.find('input').setValue('1000');
    await nextTick();
    expect(recall.find('[data-profile-reset]').exists()).toBe(true);
    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig({ scroll: { recall: { max_tokens: 1000 } } }, 3),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 2,
      patch: { scroll: { recall: { max_tokens: 1000 } } },
    });
  });

  it('saves billing_mode/keepalive changes as prompt-cache patch leaves', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const billing = field(app, 'scroll.connection.cache.billing_mode');
    expect(billing.attributes('data-profile-stored')).toBe('true');

    const billingSelect = billing.findComponent(USelect) as any;
    await billingSelect.vm.$emit('update:modelValue', 'subscription');
    await field(app, 'scroll.connection.cache.keepalive').find('[role="switch"]').trigger('click');
    await nextTick();
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          scroll: {
            ...SCROLL_CONFIG.scroll,
            connection: {
              ...SCROLL_CONFIG.scroll.connection,
              cache: { ...SCROLL_CONFIG.scroll.connection.cache, billing_mode: 'subscription', keepalive: 'off' },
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
        scroll: {
          connection: { cache: { billing_mode: 'subscription', keepalive: 'off' } },
        },
      },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('shows inherited billing/keepalive defaults when unset and resets stored leaves to clear paths', async () => {
    setup({
      config: {},
      revision: 2,
      effective: SCROLL_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const billing = field(app, 'scroll.connection.cache.billing_mode');
    expect(billing.attributes('data-profile-stored')).toBe('false');
    expect(billing.find('[data-profile-reset]').exists()).toBe(false);
    expect((billing.findComponent(USelect) as any).props('modelValue')).toBe('payg');
    expect(
      field(app, 'scroll.connection.cache.keepalive').find('[role="switch"]').attributes('aria-checked'),
    ).toBe('true');
  });

  it('per-field reset on billing_mode clears only that leaf with provenance shown', async () => {
    setup({
      config: {
        scroll: {
          connection: { cache: { billing_mode: 'subscription', keepalive: 'off' } },
        },
      },
      revision: 2,
      effective: SCROLL_EFFECTIVE,
      provenance: [{ path: 'scroll.connection.cache.billing_mode', status: 'edited' }],
    });
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();

    const billing = field(app, 'scroll.connection.cache.billing_mode');
    expect(billing.attributes('data-profile-stored')).toBe('true');
    expect(billing.attributes('data-profile-seed')).toBe('edited');
    await billing.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(billing.attributes('data-profile-stored')).toBe('false');
    expect(billing.find('[data-profile-reset]').exists()).toBe(false);

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        { scroll: { connection: { cache: { keepalive: 'off' } } } },
        3,
      ),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 2,
      clear: ['scroll.connection.cache.billing_mode'],
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('mount revalidates once and manual Refresh refetches while keeping fields visible', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsScrollTab);
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(1);
    await app.find('[data-profile-refresh]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(2);
    expect(app.find('[data-profile-loading]').exists()).toBe(false);
    expect(app.find('[data-profile-refreshing]').exists()).toBe(false);
    expect(field(app, 'scroll.turn_grouping').exists()).toBe(true);
  });
});
