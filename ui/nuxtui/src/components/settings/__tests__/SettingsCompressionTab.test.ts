// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import { useDraftsStore } from '@/stores';

vi.mock('@/sync', async () => (await import('../../../composables/__tests__/profile-test-utils')).createProfileSyncModule());

import SettingsCompressionTab from '../SettingsCompressionTab.vue';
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

const COMPRESSION_CONFIG = {
  compression: {
    keep_turns: 2,
    min_chars: 40,
    use_server: true,
    server_profile: 'balanced',
    server_rate: 0.5,
  },
};

const COMPRESSION_EFFECTIVE = {
  compression: {
    keep_turns: 1,
    min_chars: 20,
    use_server: false,
    server_profile: 'off',
    server_rate: 0.3,
  },
};

const COMPRESSION_FIELDS = [
  'compression.keep_turns',
  'compression.min_chars',
  'compression.use_server',
  'compression.server_profile',
  'compression.server_rate',
];

const COMPRESSION_PROVENANCE = [
  { path: 'compression.keep_turns', status: 'edited' },
  { path: 'compression.min_chars', status: 'seeded' },
  { path: 'compression.use_server', status: 'edited' },
  { path: 'compression.server_profile', status: 'edited' },
  { path: 'compression.server_rate', status: 'edited' },
];

interface SetupOptions {
  config?: Record<string, unknown>;
  revision?: number;
  effective?: Record<string, unknown>;
  serverAvailable?: boolean;
  serverReady?: boolean;
  provenance?: Array<{ path: string; status: string }>;
}

function setup(options: SetupOptions = {}) {
  resetProfileHarness();
  profileHarness.connectionsList.mockResolvedValue([]);
  profileHarness.configGet.mockResolvedValue(
    makeConfig(options.config ?? COMPRESSION_CONFIG, options.revision ?? 2),
  );
  profileHarness.effectiveGet.mockResolvedValue(
    makeEffective(
      options.effective ?? COMPRESSION_EFFECTIVE,
      options.serverAvailable ?? true,
      options.serverReady,
    ),
  );
  profileHarness.defaultsGet.mockResolvedValue(
    makeDefaults(options.provenance ?? COMPRESSION_PROVENANCE),
  );
}

function drafts(): any {
  return useDraftsStore().drafts['profile_config:compression'];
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

describe('SettingsCompressionTab', () => {
  it('renders profile compression fields, the admin-policy note, and one footer Save', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();

    expect(app.find('[data-profile-form="compression"]').exists()).toBe(true);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    const save = app.find('[data-footer-save]');
    expect(save.text()).toContain('Save compression settings');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(app.find('[data-profile-body] [data-footer-save]').exists()).toBe(false);

    for (const path of COMPRESSION_FIELDS) {
      expect(field(app, path).exists(), path).toBe(true);
    }
    for (const forbidden of [
      'compression.server.endpoint',
      'compression.server.quantize',
      'compression.server.model',
      'compression.server.limits.max_keep_turns',
      'compression.server.scope.allowed_profiles',
    ]) {
      expect(field(app, forbidden).exists(), forbidden).toBe(false);
    }
    expect(app.find('[data-system-field]').exists()).toBe(false);
    expect(app.text()).toContain('Compression defaults');
    expect(app.text()).toContain('Server compression');

    const note = app.find('[data-compression-admin-note]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain('Server > Compression server');
    expect(note.text()).toContain('administrators');
    expect(field(app, 'compression.keep_turns').attributes('data-profile-stored')).toBe('true');
    expect(field(app, 'compression.server_rate').attributes('data-profile-seed')).toBe('edited');
    // Simple options are compact inline rows; the grouped engines control is not.
    expect(profileFieldComponent(app, 'compression.keep_turns')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'compression.use_server')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'compression.engines')?.props('inline')).toBe(false);
  });

  it('gives ordered engine toggles distinct accessible controls', async () => {
    setup({ config: { compression: {
      ...COMPRESSION_CONFIG.compression,
      engines: [{ id: 'browser', enabled: true }, { id: 'server', enabled: false }],
    } } });
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();
    const group = field(app, 'compression.engines');
    const browser = group.find('[role="switch"][aria-label="browser engine"]');
    const server = group.find('[role="switch"][aria-label="server engine"]');
    expect(browser.attributes('id')).toBeTruthy();
    expect(server.attributes('id')).toBeTruthy();
    expect(browser.attributes('id')).not.toBe(server.attributes('id'));
  });

  const SHIPPED_ENGINES = [
    { id: 'browser', enabled: false },
    { id: 'server', enabled: true },
  ];

  it('opts in to the browser engine from the shipped order', async () => {
    setup({ config: {}, effective: { compression: {
      ...COMPRESSION_CONFIG.compression, engines: SHIPPED_ENGINES,
    } } });
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();
    expect(app.find('[data-compression-server-unavailable]').exists()).toBe(false);
    await field(app, 'compression.engines')
      .find('[role="switch"][aria-label="browser engine"]')
      .trigger('click');
    await nextTick();
    expect(drafts().value).toEqual({ compression: { engines: [
      { id: 'browser', enabled: true },
      { id: 'server', enabled: true },
    ] } });
  });

  it('adds the LLM method behind the others and saves its connection and engine entry', async () => {
    setup({ config: {}, effective: { compression: {
      ...COMPRESSION_CONFIG.compression, engines: SHIPPED_ENGINES,
      llm: { connection_id: '', mode: 'trim', min_chars: 400, context_rows: 6 },
    } } });
    profileHarness.connectionsList.mockResolvedValue([
      { id: 'cheap', name: 'Cheap model', type: 'chat' },
      { id: 'img', name: 'Painter', type: 'image' },
    ]);
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();
    expect(field(app, 'compression.llm.connection_id').exists()).toBe(false);

    const add = app.find('[data-compression-add-llm]');
    expect(add.element.parentElement?.textContent).toContain('paid call');
    await add.trigger('click');
    await nextTick();
    expect(app.find('[data-compression-add-llm]').exists()).toBe(false);
    expect(app.find('[data-compression-llm-note]').text()).toContain('alternative');
    expect(app.find('[data-compression-llm-no-connection]').exists()).toBe(true);

    const select = field(app, 'compression.llm.connection_id').findComponent(USelectMenu) as any;
    expect(select.props('items').map((item: { label: string }) => item.label).join()).not.toContain('Painter');
    await select.vm.$emit('update:modelValue', 'cheap');
    await nextTick();
    expect(app.find('[data-compression-llm-no-connection]').exists()).toBe(false);

    profileHarness.configPatch.mockResolvedValueOnce(makeConfig({}, 3));
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 2,
      patch: { compression: {
        engines: [...SHIPPED_ENGINES, { id: 'llm', enabled: true }],
        llm: { connection_id: 'cheap' },
      } },
    });
  });

  it('shows server compression as unavailable while the administrator has it off', async () => {
    setup({ serverAvailable: false, config: { compression: {
      ...COMPRESSION_CONFIG.compression, engines: SHIPPED_ENGINES,
    } } });
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();
    expect(app.find('[data-compression-server-unavailable]').text()).toContain('administrator');
    const engines = field(app, 'compression.engines');
    const server = engines.find('[role="switch"][aria-label="server engine"]');
    expect(server.attributes('disabled')).toBeDefined();
    expect(server.attributes('aria-checked')).toBe('false');
    expect(engines.find('[data-compression-engine="server"]').text()).toContain('Unavailable');
    expect(
      engines.find('[role="switch"][aria-label="browser engine"]').attributes('disabled'),
    ).toBeUndefined();
    const optIn = field(app, 'compression.use_server').findComponent(USwitch) as any;
    expect(optIn.props('disabled')).toBe(true);
    // The stored opt-in is kept, not rewritten.
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('says when offered server compression cannot run right now', async () => {
    setup({ serverReady: false });
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();
    expect(app.find('[data-compression-server-unavailable]').exists()).toBe(false);
    expect(app.find('[data-compression-server-not-ready]').text()).toContain('compressed once it');
    const optIn = field(app, 'compression.use_server').findComponent(USwitch) as any;
    expect(optIn.props('disabled')).toBe(false);
  });

  it('edits scan thresholds + server opt-in and saves the exact nested patch with expected_revision', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();

    await field(app, 'compression.min_chars').find('input').setValue('50');
    const toggle = field(app, 'compression.use_server').findComponent(USwitch) as any;
    expect(toggle.props('modelValue')).toBe(true);
    await toggle.vm.$emit('update:modelValue', false);
    await nextTick();

    const draft = drafts().value as { compression: { min_chars: number; use_server: boolean } };
    expect(draft.compression.min_chars).toBe(50);
    expect(draft.compression.use_server).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          compression: {
            ...COMPRESSION_CONFIG.compression,
            min_chars: 50,
            use_server: false,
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
        compression: {
          use_server: false,
          min_chars: 50,
        },
      },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(drafts().revision).toBe(3);
  });

  it('validates server_rate bounds locally and blocks Save while invalid', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();

    const rate = field(app, 'compression.server_rate');
    await rate.find('input').setValue('1.5');
    await nextTick();
    expect(rate.find('[data-profile-error]').text()).toContain('must be at most 1.');
    expect(app.find('[data-footer-error]').text()).toContain('must be at most 1.');
    // Local invalid text blocks Save without touching the stored draft.
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await rate.find('input').setValue('0.75');
    await nextTick();
    expect(rate.find('[data-profile-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
  });

  it('per-field reset clears a stored leaf and saves a clear path', async () => {
    setup({
      config: { compression: { server_rate: 0.5 } },
      revision: 2,
      effective: COMPRESSION_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();

    const rate = field(app, 'compression.server_rate');
    expect(rate.attributes('data-profile-stored')).toBe('true');
    await rate.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(rate.attributes('data-profile-stored')).toBe('false');
    expect(rate.find('[data-profile-reset]').exists()).toBe(false);

    profileHarness.configPatch.mockResolvedValueOnce(makeConfig({}, 3));
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 2,
      clear: ['compression.server_rate'],
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('mount revalidates once and manual Refresh refetches while keeping fields visible', async () => {
    setup();
    const { app } = mountProfileComponent(SettingsCompressionTab);
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(1);
    await app.find('[data-profile-refresh]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(2);
    expect(app.find('[data-profile-loading]').exists()).toBe(false);
    expect(app.find('[data-profile-refreshing]').exists()).toBe(false);
    expect(field(app, 'compression.keep_turns').exists()).toBe(true);
  });
});
