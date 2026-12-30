// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import { useDraftsStore } from '@/stores';
import type { ProfileConfigResponse } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('../../../composables/__tests__/profile-test-utils')).createProfileSyncModule());

import ImagesTab from '../ImagesTab.vue';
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

const FOCUS_VALUES = ['free', 'blank', 'env', 'user', 'npc', 'active'] as const;

const IMAGE_CONFIG = {
  image: { max_tokens: 256, width: 512, height: 512, steps: 20, cfg: 7 },
  prompting: {
    image: {
      focus: 'env',
      focus_instructions: { env: 'old env instruction', user: 'user instruction' },
      style: 'ink',
    },
  },
};

const IMAGE_EFFECTIVE = {
  image: { max_tokens: 256, max_turns: 8, width: 512, height: 768, steps: 30, cfg: 7.5 },
  prompting: {
    image: {
      focus: 'env',
      focus_instructions: {
        free: 'default free',
        blank: 'default blank',
        env: 'default env',
        user: 'default user',
        npc: 'default npc',
        active: 'default active',
      },
      style: 'default style',
      textgen_pre: 'default pre',
      textgen_post: 'default post',
    },
  },
};

const IMAGE_PROVENANCE = [
  { path: 'image.width', status: 'edited' },
  { path: 'image.max_turns', status: 'seeded' },
  { path: 'prompting.image.focus', status: 'edited' },
  { path: 'prompting.image.focus_instructions.free', status: 'seeded' },
  { path: 'prompting.image.style', status: 'edited' },
  { path: 'prompting.image.textgen_pre', status: 'missing' },
];

const IMAGE_FIELDS = [
  'image.auto_every',
  'image.auto_max',
  'image.auto_turns',
  'image.auto_rest',
  'image.auto_per_speaker',
  'image.scene_backgrounds',
  'image.scenes_per_place',
  'image.max_tokens',
  'image.max_turns',
  'image.width',
  'image.height',
  'image.steps',
  'image.cfg',
  'prompting.image.focus',
  ...FOCUS_VALUES.map((focus) => `prompting.image.focus_instructions.${focus}`),
  'prompting.image.style',
  'prompting.image.textgen_pre',
  'prompting.image.textgen_post',
  'prompting.image.background',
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
    makeConfig(options.config ?? IMAGE_CONFIG, options.revision ?? 2),
  );
  profileHarness.effectiveGet.mockResolvedValue(makeEffective(options.effective ?? IMAGE_EFFECTIVE));
  profileHarness.defaultsGet.mockResolvedValue(makeDefaults(options.provenance ?? IMAGE_PROVENANCE));
}

function drafts(): any {
  return useDraftsStore().drafts['profile_config:images'];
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

describe('ImagesTab', () => {
  it('renders image defaults + image prompt fields (no role refs/advanced), badges, focus select and one footer Save', async () => {
    setup();
    const { app } = mountProfileComponent(ImagesTab);
    await settleProfile();

    expect(app.find('[data-profile-form="images"]').exists()).toBe(true);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    const save = app.find('[data-footer-save]');
    expect(save.text()).toContain('Save image defaults');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(app.find('[data-profile-body] [data-footer-save]').exists()).toBe(false);
    expect(app.find('[data-profile-advanced-toggle]').exists()).toBe(false);
    expect(app.find('[data-profile-advanced-json]').exists()).toBe(false);
    expect(profileHarness.library.characters.list).not.toHaveBeenCalled();
    expect(app.find('[data-images-role-note]').text()).toContain('Defaults');
    expect(app.find('[data-images-role-note]').text()).toContain('Defaults tab');

    for (const path of IMAGE_FIELDS) {
      expect(field(app, path).exists(), path).toBe(true);
    }
    for (const forbidden of [
      'image.connection_id',
      'image.text_connection_id',
      'generation.api_slots',
      'prompting.image.regex',
      'prompting.regex.disabled',
    ]) {
      expect(field(app, forbidden).exists(), forbidden).toBe(false);
    }
    expect(app.findAll('[data-role-default]')).toHaveLength(0);

    const width = field(app, 'image.width');
    expect(width.attributes('data-profile-stored')).toBe('true');
    expect(width.attributes('data-profile-seed')).toBe('edited');
    expect(width.attributes('data-profile-effective')).toContain('512');
    expect(width.find('[data-profile-reset]').exists()).toBe(true);

    const inherited = field(app, 'image.max_turns');
    expect(inherited.attributes('data-profile-stored')).toBe('false');
    expect(inherited.attributes('data-profile-seed')).toBe('seeded');
    expect(inherited.attributes('data-profile-effective')).toContain('8');
    expect(inherited.find('[data-profile-reset]').exists()).toBe(false);

    const instruction = field(app, 'prompting.image.focus_instructions.free');
    expect(instruction.attributes('data-profile-stored')).toBe('false');
    expect(instruction.attributes('data-profile-seed')).toBe('seeded');
    expect(instruction.attributes('data-profile-effective')).toContain('default free');

    expect(field(app, 'prompting.image.textgen_pre').attributes('data-profile-seed')).toBe('missing');

    const focusSelect = app.findComponent(USelect) as any;
    expect(focusSelect.exists()).toBe(true);
    expect(focusSelect.props('modelValue')).toBe('env');
    expect((focusSelect.props('items') as Array<{ value: string }>).map((item) => item.value)).toEqual([
      ...FOCUS_VALUES,
    ]);
    await focusSelect.vm.$emit('update:modelValue', 'npc');
    await nextTick();
    expect(
      (drafts().value as { prompting: { image: { focus: string } } }).prompting.image.focus,
    ).toBe('npc');
    expect(field(app, 'prompting.image.focus').attributes('data-profile-effective')).toContain(
      'npc',
    );

    // Shared settings chrome + compact inline rows for simple leaves (like
    // Settings > Scroll/Compression and Queue); textarea leaves stay stacked.
    const panel = app.find('[data-profile-body]');
    expect(panel.classes()).toContain('gap-4');
    expect(panel.classes()).not.toContain('gap-6');
    expect(profileFieldComponent(app, 'image.width')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'image.cfg')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'prompting.image.focus')?.props('inline')).toBe(true);
    expect(profileFieldComponent(app, 'prompting.image.style')?.props('inline')).toBe(false);
  });

  it('edits image cfg decimal + focus/instructions and saves the exact nested patch', async () => {
    setup();
    const { app } = mountProfileComponent(ImagesTab);
    await settleProfile();

    await field(app, 'image.cfg').find('input').setValue('7.5');
    await field(app, 'image.width').find('input').setValue('640');
    await (app.findComponent(USelect) as any).vm.$emit('update:modelValue', 'npc');
    await field(app, 'prompting.image.focus_instructions.npc')
      .find('textarea')
      .setValue('npc custom');
    await field(app, 'prompting.image.textgen_pre').find('textarea').setValue('new pre');
    await nextTick();

    const draft = drafts().value as {
      image: { cfg: number; width: number };
      prompting: { image: { focus: string; textgen_pre: string } };
    };
    expect(draft.image.cfg).toBe(7.5);
    expect(draft.image.width).toBe(640);
    expect(draft.prompting.image.focus).toBe('npc');
    expect(draft.prompting.image.textgen_pre).toBe('new pre');
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          ...IMAGE_CONFIG,
          image: { ...IMAGE_CONFIG.image, cfg: 7.5, width: 640 },
          prompting: {
            image: {
              ...IMAGE_CONFIG.prompting.image,
              focus: 'npc',
              focus_instructions: {
                ...IMAGE_CONFIG.prompting.image.focus_instructions,
                npc: 'npc custom',
              },
              textgen_pre: 'new pre',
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
        image: { width: 640, cfg: 7.5 },
        prompting: {
          image: {
            focus: 'npc',
            focus_instructions: { npc: 'npc custom' },
            textgen_pre: 'new pre',
          },
        },
      },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(drafts().revision).toBe(3);
  });

  it('validates image.cfg > 0 with decimal parsing and local number errors', async () => {
    setup();
    const { app } = mountProfileComponent(ImagesTab);
    await settleProfile();

    const cfg = field(app, 'image.cfg');
    await cfg.find('input').setValue('0');
    await nextTick();
    expect(cfg.find('[data-profile-error]').text()).toContain('greater than 0');
    expect(app.find('[data-footer-error]').text()).toContain('greater than 0');
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();
    expect((drafts().value as { image: { cfg: number } }).image.cfg).toBe(0);

    await cfg.find('input').setValue('-1');
    await nextTick();
    expect(cfg.find('[data-profile-error]').text()).toContain('greater than 0');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await cfg.find('input').setValue('abc');
    await nextTick();
    expect(cfg.find('[data-profile-error]').text()).toContain('must be a number');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await cfg.find('input').setValue('7.5');
    await nextTick();
    expect(cfg.find('[data-profile-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
    expect((drafts().value as { image: { cfg: number } }).image.cfg).toBe(7.5);
  });

  it('updates all six focus_instructions paths and saves their payload', async () => {
    setup({
      config: { prompting: { image: { focus: 'free' } } },
      revision: 1,
      effective: IMAGE_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(ImagesTab);
    await settleProfile();

    for (const focus of FOCUS_VALUES) {
      await field(app, `prompting.image.focus_instructions.${focus}`)
        .find('textarea')
        .setValue(`Instr ${focus}`);
      await nextTick();
    }
    await (app.findComponent(USelect) as any).vm.$emit('update:modelValue', 'active');
    await nextTick();

    const expectedInstructions: Record<string, string> = {};
    for (const focus of FOCUS_VALUES) expectedInstructions[focus] = `Instr ${focus}`;

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          prompting: {
            image: { focus: 'active', focus_instructions: expectedInstructions },
          },
        },
        2,
      ),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 1,
      patch: {
        prompting: {
          image: {
            focus: 'active',
            focus_instructions: expectedInstructions,
          },
        },
      },
    });
  });

  it('resets stored leaves and treats empty text as inherit with clear paths', async () => {
    setup({
      config: {
        prompting: {
          image: {
            focus: 'env',
            focus_instructions: { env: 'old env' },
            style: 'ink',
          },
        },
      },
      revision: 1,
      effective: IMAGE_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(ImagesTab);
    await settleProfile();

    const focus = field(app, 'prompting.image.focus');
    await focus.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(focus.attributes('data-profile-stored')).toBe('false');
    expect(focus.find('[data-profile-reset]').exists()).toBe(false);

    const envField = field(app, 'prompting.image.focus_instructions.env');
    await envField.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(envField.attributes('data-profile-stored')).toBe('false');

    const style = field(app, 'prompting.image.style');
    await style.find('textarea').setValue('');
    await nextTick();
    expect(style.attributes('data-profile-stored')).toBe('false');
    expect((drafts().value as { prompting?: { image?: { style?: string } } }).prompting?.image?.style).toBeUndefined();

    profileHarness.configPatch.mockResolvedValueOnce(makeConfig({}, 2));
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 1,
      clear: [
        'prompting.image.focus',
        'prompting.image.focus_instructions.env',
        'prompting.image.style',
      ],
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('shows loading and load error with Retry', async () => {
    setup();
    const pending = deferred<ProfileConfigResponse>();
    profileHarness.configGet.mockReturnValueOnce(pending.promise);
    const loadingMount = mountProfileComponent(ImagesTab);
    await nextTick();
    await nextTick();
    const loading = loadingMount.app.find('[data-profile-loading]');
    expect(loading.exists()).toBe(true);
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(loadingMount.app.find('[data-profile-form="images"]').exists()).toBe(true);
    pending.resolve(makeConfig(IMAGE_CONFIG, 2));
    await settleProfile();
    expect(loadingMount.app.find('[data-profile-loading]').exists()).toBe(false);
    expect(field(loadingMount.app, 'image.width').exists()).toBe(true);
    loadingMount.app.unmount();

    setup();
    profileHarness.configGet.mockRejectedValueOnce({
      message: 'Images config unavailable',
      code: 'internal',
      status: 500,
    });
    const { app } = mountProfileComponent(ImagesTab);
    await settleProfile();
    const error = app.find('[data-profile-load-error]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('Images config unavailable');
    const callsBefore = profileHarness.configGet.mock.calls.length;
    await app.find('[data-profile-retry]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet.mock.calls.length).toBe(callsBefore + 1);
    expect(app.find('[data-profile-load-error]').exists()).toBe(false);
    expect(field(app, 'image.width').exists()).toBe(true);
  });

  it('mount revalidates once and manual Refresh refetches while keeping fields visible', async () => {
    setup();
    const { app } = mountProfileComponent(ImagesTab);
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(1);
    await app.find('[data-profile-refresh]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(2);
    expect(app.find('[data-profile-loading]').exists()).toBe(false);
    expect(app.find('[data-profile-refreshing]').exists()).toBe(false);
    expect(field(app, 'image.width').exists()).toBe(true);
  });
});
