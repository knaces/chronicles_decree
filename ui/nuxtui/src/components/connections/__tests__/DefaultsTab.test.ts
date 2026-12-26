// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toastText } from '@/composables/__tests__/toast-text';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import { useDraftsStore } from '@/stores';
import type { ProfileConfigResponse } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('../../../composables/__tests__/profile-test-utils')).createProfileSyncModule());

import DefaultsTab from '../DefaultsTab.vue';
import RoleDefaultRow from '../RoleDefaultRow.vue';
import {
  makeCharacter,
  makeConfig,
  makeConnection,
  makeDefaults,
  makeEffective,
  makeLorebook,
  makePromptbookEntry,
  mountProfileComponent,
  profileHarness,
  resetProfileHarness,
  settleProfile,
} from '../../../composables/__tests__/profile-test-utils';

enableAutoUnmount(afterEach);

const CHAT_1 = makeConnection('chat-1', 'chat', { name: 'Chatty', model: 'gpt-x' });
const CHAT_2 = makeConnection('chat-2', 'chat', { name: 'Other', model: 'gpt-y' });
const IMG_1 = makeConnection('img-1', 'image', { name: 'Imager', model: 'flux' });

const BASE_CONFIG = {
  chat: { connection_id: 'chat-1' },
  party: {
    role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-2' },
    user_character_id: 'char-2',
  },
  image: { connection_id: 'img-1', text_connection_id: 'chat-1' },
  guided: { connection_id: 'chat-1', universe: { template: 'old-template' } },
  prompting: {
    promptbook: ['pb1'],
    lorebook: ['lb1'],
    scene: {
      action_writer_enabled: false,
      action_writer: 'write scene',
      image_model: 'img-model',
      final_instruction: 'old final',
      final_role: 'system',
    },
    universe: {
      party_pacing: ['calm', 'tense'],
      party_pacing_index: 1,
      reactions: 'react now',
      party_header: 'Header',
    },
    party: { single: 'single old' },
  },
};

const BASE_EFFECTIVE = {
  chat: { connection_id: 'chat-1' },
  party: {
    role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-2' },
    user_character_id: 'char-1',
  },
  image: { connection_id: 'img-1', text_connection_id: 'chat-1' },
  guided: { connection_id: 'chat-1', universe: { template: '', schema: '{"type":"object"}' } },
  prompting: {
    promptbook: ['pb1'],
    lorebook: ['lb1'],
    scene: {
      action_writer_enabled: false,
      action_writer: 'Shipped writer',
      image_model: 'Shipped image model',
      final_instruction: 'Shipped final',
      final_role: 'system',
    },
    universe: {
      party_final: 'shipped final',
      party_final_name: 'FINAL',
      party_footer: 'footer',
      party_header: 'Header',
      party_post: 'post',
      party_post_name: 'POST',
      reactions: 'shipped reactions',
      party_pacing: ['calm', 'tense'],
      party_pacing_index: 0,
    },
    party: {
      example: 'example',
      group: 'group',
      group_sticky: 'group sticky',
      instruction_append: 'append',
      member_info: 'member info',
      post: 'post',
      post_piggyback: 'piggy',
      single: 'shipped single',
      single_sticky: 'single sticky',
      single_asked: 'single asked',
    },
  },
};

const BASE_PROVENANCE = [
  { path: 'chat.connection_id', status: 'edited' },
  { path: 'prompting.scene.final_instruction', status: 'edited' },
  { path: 'prompting.scene.action_writer_enabled', status: 'seeded' },
  { path: 'prompting.scene.action_writer', status: 'seeded' },
  { path: 'prompting.scene.image_model', status: 'missing' },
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
  connections?: ReturnType<typeof makeConnection>[];
  characters?: ReturnType<typeof makeCharacter>[];
  promptbooks?: ReturnType<typeof makePromptbookEntry>[];
  lorebooks?: ReturnType<typeof makeLorebook>[];
  provenance?: Array<{ path: string; status: string }>;
}

function setup(options: SetupOptions = {}) {
  resetProfileHarness();
  profileHarness.connectionsList.mockResolvedValue(options.connections ?? [CHAT_1, CHAT_2, IMG_1]);
  profileHarness.configGet.mockResolvedValue(
    makeConfig(options.config ?? BASE_CONFIG, options.revision ?? 3),
  );
  profileHarness.effectiveGet.mockResolvedValue(makeEffective(options.effective ?? BASE_EFFECTIVE));
  profileHarness.defaultsGet.mockResolvedValue(makeDefaults(options.provenance ?? BASE_PROVENANCE));
  profileHarness.library.characters.list.mockResolvedValue(
    options.characters ?? [makeCharacter('char-1', 'Ada'), makeCharacter('char-2', 'Bram')],
  );
  profileHarness.library.promptbook.list.mockResolvedValue(
    options.promptbooks ?? [makePromptbookEntry('pb1', 'Core'), makePromptbookEntry('pb2', 'Style')],
  );
  profileHarness.library.lorebooks.list.mockResolvedValue(
    options.lorebooks ?? [makeLorebook('lb1', 'Ember Lore'), makeLorebook('lb2', 'Depths')],
  );
}

function drafts(): any {
  return useDraftsStore().drafts['profile_config:defaults'];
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

function roleRow(app: ReturnType<typeof mountProfileComponent>['app'], kind: string): any {
  const row = app
    .findAllComponents(RoleDefaultRow)
    .find((candidate) => (candidate.props('def') as { kind: string }).kind === kind);
  expect(row, `role row ${kind}`).toBeDefined();
  return row!;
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

describe('DefaultsTab', () => {
  it('loads profile form + collections, renders role rows/fields/advanced and one footer Save', async () => {
    setup();
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    expect(app.find('[data-profile-form="defaults"]').exists()).toBe(true);
    expect(app.find('[data-profile-body]').exists()).toBe(true);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    const save = app.find('[data-footer-save]');
    expect(save.text()).toContain('Save defaults');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(save.attributes('disabled')).toBeDefined();
    expect(app.find('[data-footer-cancel]').exists()).toBe(false);
    for (const path of ['expressions.mode', 'expressions.keywords']) {
      expect(app.find(`[data-profile-field="${path}"]`).exists(), path).toBe(true);
    }

    expect(profileHarness.library.characters.list).toHaveBeenCalledTimes(1);
    expect(profileHarness.library.promptbook.list).toHaveBeenCalledTimes(1);
    expect(profileHarness.library.lorebooks.list).toHaveBeenCalledTimes(1);

    for (const kind of [
      'chat',
      'party.response',
      'party.generation',
      'image',
      'image.text',
      'guided',
    ]) {
      expect(app.find(`[data-role-default="${kind}"]`).exists(), kind).toBe(true);
      expect(roleRow(app, kind).findComponent(USelectMenu).exists(), kind).toBe(true);
    }
    expect(app.find('[data-role-universe-reaction]').exists()).toBe(true);
    expect(app.find('[data-role-universe-reaction] [data-role-default]').exists()).toBe(false);

    for (const path of [
      'prompting.promptbook',
      'prompting.lorebook',
      'guided.universe.template',
      'guided.universe.schema',
      'guided.scenario.template',
      'guided.scenario.schema',
      'guided.greeting.template',
      'guided.greeting.schema',
      'guided.character.template',
      'guided.character.schema',
      'guided.lorebook.template',
      'guided.lorebook.schema',
      'guided.lore_entry.template',
      'guided.lore_entry.schema',
      'party.user_character_id',
      'prompting.scene.action_writer_enabled',
      'prompting.scene.action_writer',
      'prompting.scene.image_model',
      'prompting.scene.final_instruction',
      'prompting.scene.final_role',
      'prompting.scene.continue_instruction',
      'prompting.scene.draft_instruction',
      'prompting.universe.party_final',
      'prompting.universe.party_final_name',
      'prompting.universe.party_footer',
      'prompting.universe.party_header',
      'prompting.universe.party_post',
      'prompting.universe.party_post_name',
      'prompting.universe.reactions',
      'prompting.universe.party_pacing',
      'prompting.universe.party_pacing_index',
      'prompting.party.example',
      'prompting.party.group',
      'prompting.party.group_sticky',
      'prompting.party.instruction_append',
      'prompting.party.member_info',
      'prompting.party.post',
      'prompting.party.post_piggyback',
      'prompting.party.single',
      'prompting.party.single_sticky',
      'prompting.party.single_asked',
    ]) {
      expect(field(app, path).exists(), path).toBe(true);
    }
    expect(field(app, 'prompting.image.focus').exists()).toBe(false);
    expect(field(app, 'prompting.regex.disabled').exists()).toBe(false);
    expect(app.find('[data-form-section="Advanced"] [data-section-toggle]').exists()).toBe(true);

    const chatSelect = roleRow(app, 'chat').findComponent(USelectMenu);
    expect(chatSelect.props('modelValue')).toBe('chat-1');
    expect((chatSelect.props('items') as Array<{ value: string }>).map((item) => item.value)).toEqual([
      '__inherit__',
      'chat-1',
      'chat-2',
    ]);
    const imageSelect = roleRow(app, 'image').findComponent(USelectMenu);
    expect((imageSelect.props('items') as Array<{ value: string }>).map((item) => item.value)).toEqual([
      '__inherit__',
      'img-1',
    ]);
    expect(roleRow(app, 'chat').text()).toContain('Chatty');
    expect(roleRow(app, 'chat').attributes('data-role-source')).toBe('stored');

    // Shared settings chrome: single gap-4 scroll panel with section cards,
    // and simple prompt leaves render as compact inline rows like the
    // Settings tabs (textarea leaves stay stacked).
    const panel = app.find('[data-profile-body]');
    expect(panel.classes()).toContain('gap-4');
    expect(panel.classes()).not.toContain('gap-6');
    expect(
      profileFieldComponent(app, 'prompting.universe.party_pacing_index')?.props('inline'),
    ).toBe(true);
    expect(profileFieldComponent(app, 'prompting.scene.final_role')?.props('inline')).toBe(true);
    expect(
      profileFieldComponent(app, 'prompting.scene.final_instruction')?.props('inline'),
    ).toBe(false);
  });

  it('exposes stored/seed state and live effective values; field edits update them', async () => {
    const { action_writer: _omit, ...sceneWithoutWriter } = BASE_CONFIG.prompting.scene;
    setup({
      config: {
        ...BASE_CONFIG,
        prompting: { ...BASE_CONFIG.prompting, scene: sceneWithoutWriter },
      },
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const stored = field(app, 'prompting.scene.final_instruction');
    expect(stored.attributes('data-profile-stored')).toBe('true');
    expect(stored.attributes('data-profile-seed')).toBe('edited');
    expect(stored.attributes('data-profile-effective')).toContain('old final');
    expect(stored.find('[data-profile-reset]').exists()).toBe(true);

    const inherited = field(app, 'prompting.scene.action_writer');
    expect(inherited.attributes('data-profile-stored')).toBe('false');
    expect(inherited.attributes('data-profile-seed')).toBe('seeded');
    expect(inherited.attributes('data-profile-effective')).toContain('Shipped writer');
    expect(inherited.find('[data-profile-reset]').exists()).toBe(false);

    const missingSeed = field(app, 'prompting.scene.image_model');
    expect(missingSeed.attributes('data-profile-seed')).toBe('missing');

    await inherited.find('[data-profile-input]').setValue('Typed writer');
    await nextTick();
    expect(inherited.attributes('data-profile-stored')).toBe('true');
    expect(inherited.attributes('data-profile-effective')).toContain('Typed writer');
    expect(inherited.find('[data-profile-reset]').exists()).toBe(true);
    expect(drafts().value.prompting).toBeDefined();
    expect(
      (drafts().value as { prompting: { scene: { action_writer: string } } }).prompting.scene
        .action_writer,
    ).toBe('Typed writer');
  });

  it('edits role pickers, keeps incompatible current options, and clears to inherit with a clear path', async () => {
    const incompatible = makeConnection('chat-old', 'image', { name: 'Old Image' });
    setup({
      connections: [CHAT_1, CHAT_2, IMG_1, incompatible],
      config: { ...BASE_CONFIG, chat: { connection_id: 'chat-old' } },
      effective: { ...BASE_EFFECTIVE, chat: { connection_id: 'chat-old' } },
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const chatRow = roleRow(app, 'chat');
    const chatSelect = chatRow.findComponent(USelectMenu);
    const optionValues = (chatSelect.props('items') as Array<{ value: string }>).map(
      (item) => item.value,
    );
    expect(optionValues).toContain('chat-old');
    expect(optionValues).toContain('chat-1');
    expect(chatRow.find('[data-role-warning]').text()).toContain('requires a chat connection');
    expect(chatRow.attributes('data-role-source')).toBe('stored');

    const imageRow = roleRow(app, 'image');
    await imageRow.findComponent(USelectMenu).vm.$emit('update:modelValue', '__inherit__');
    await nextTick();
    expect(field(app, 'image.connection_id').attributes('data-profile-stored')).toBe('false');
    expect(
      (drafts().value as { image?: { connection_id?: string } }).image?.connection_id,
    ).toBeUndefined();
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    profileHarness.configPatch.mockResolvedValueOnce(makeConfig({}, 4));
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledTimes(1);
    const body = profileHarness.configPatch.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(expect.arrayContaining(['expected_revision']));
    expect(body.expected_revision).toBe(3);
    expect(body.clear).toEqual(['image.connection_id']);
    expect(drafts().baseline).toMatchObject({});
  });

  it('validates the party pair half-set and blocks Save until both are selected', async () => {
    setup({
      config: {},
      effective: {
        ...BASE_EFFECTIVE,
        party: { user_character_id: 'char-1' },
      },
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const responseRow = roleRow(app, 'party.response');
    const generationRow = roleRow(app, 'party.generation');
    await responseRow.findComponent(USelectMenu).vm.$emit('update:modelValue', 'chat-1');
    await nextTick();

    const message =
      'party.role.response_connection_id and party.role.generation_connection_id must be set together';
    expect(responseRow.find('[data-profile-error]').text()).toContain(message);
    expect(generationRow.find('[data-profile-error]').text()).toContain(message);
    expect(app.find('[data-footer-error]').text()).toContain(message);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();
    const value = drafts().value as { party?: { role?: Record<string, string> } };
    expect(value.party?.role).toEqual({ response_connection_id: 'chat-1' });

    await generationRow.findComponent(USelectMenu).vm.$emit('update:modelValue', 'chat-2');
    await nextTick();
    expect(responseRow.find('[data-profile-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          party: {
            role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-2' },
          },
        },
        4,
      ),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 3,
      patch: {
        party: {
          role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-2' },
        },
      },
    });
  });

  it('clears both party pair leaves on sentinel selection or reset on either picker', async () => {
    setup({
      config: {
        party: {
          role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-2' },
        },
      },
      effective: {
        ...BASE_EFFECTIVE,
        party: {
          role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-2' },
        },
      },
      provenance: [],
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const responseRow = roleRow(app, 'party.response');
    const generationRow = roleRow(app, 'party.generation');
    await generationRow.findComponent(USelectMenu).vm.$emit('update:modelValue', '__inherit__');
    await nextTick();
    expect(drafts().value.party).toBeUndefined();
    expect(field(app, 'party.role.response_connection_id').attributes('data-profile-stored')).toBe('false');
    expect(field(app, 'party.role.generation_connection_id').attributes('data-profile-stored')).toBe('false');

    await app.find('[data-footer-cancel]').trigger('click');
    await nextTick();
    expect((drafts().value as { party: { role: Record<string, string> } }).party.role).toEqual({
      response_connection_id: 'chat-1',
      generation_connection_id: 'chat-2',
    });

    await responseRow.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(drafts().value.party).toBeUndefined();
    profileHarness.configPatch.mockResolvedValueOnce(makeConfig({}, 4));
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 3,
      clear: ['party.role.response_connection_id', 'party.role.generation_connection_id'],
    });
  });

  it('renders read-only universe reaction from party generation and never writes an invented path', async () => {
    setup();
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const reaction = app.find('[data-role-universe-reaction]');
    expect(reaction.text()).toContain('Other');
    expect(reaction.attributes('data-role-source')).toBe('stored');
    expect(reaction.findAllComponents(USelectMenu)).toHaveLength(0);
    expect(reaction.findAll('button')).toHaveLength(0);
    expect(reaction.find('[data-profile-reset]').exists()).toBe(false);

    await roleRow(app, 'party.generation')
      .findComponent(USelectMenu)
      .vm.$emit('update:modelValue', 'chat-1');
    await nextTick();
    expect(reaction.text()).toContain('Chatty');

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          ...BASE_CONFIG,
          party: {
            ...BASE_CONFIG.party,
            role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-1' },
          },
        },
        4,
      ),
    );
    await clickSave(app);
    const body = profileHarness.configPatch.mock.calls[0][0];
    expect(JSON.stringify(body)).not.toContain('universe');
    expect(body).toEqual({
      expected_revision: 3,
      patch: { party: { role: { generation_connection_id: 'chat-1' } } },
    });
  });

  it('updates attachments (with unknown ids and empty clear), party character, guided and prompt fields', async () => {
    setup({
      config: {
        ...BASE_CONFIG,
        prompting: {
          ...BASE_CONFIG.prompting,
          promptbook: ['pb1', 'ghost-pb'],
        },
      },
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const promptbookMenu = (app.findAllComponents(USelectMenu) as any[]).find((menu) =>
      (menu.props('items') as Array<{ value: string }>).some((item) => item.value === 'pb1'),
    )!;
    expect(promptbookMenu).toBeDefined();
    expect(
      (promptbookMenu.props('items') as Array<{ label: string; value: string }>).find(
        (item) => item.value === 'ghost-pb',
      )?.label,
    ).toBe('ghost-pb');
    expect(promptbookMenu.props('modelValue')).toEqual(['pb1', 'ghost-pb']);

    await promptbookMenu.vm.$emit('update:modelValue', ['pb1', 'pb2', ' pb2 ']);
    await nextTick();
    type DefaultsDraft = {
      prompting: {
        promptbook?: string[];
        lorebook?: string[];
        scene?: { final_instruction?: string; final_role?: string };
        universe?: { party_pacing?: string[]; party_pacing_index?: number };
        party?: { single?: string };
      };
    };
    expect((drafts().value as DefaultsDraft).prompting.promptbook).toEqual(['pb1', 'pb2']);

    const lorebookMenu = (app.findAllComponents(USelectMenu) as any[]).find((menu) =>
      (menu.props('items') as Array<{ value: string }>).some((item) => item.value === 'lb1'),
    )!;
    await lorebookMenu.vm.$emit('update:modelValue', []);
    await nextTick();
    expect((drafts().value as DefaultsDraft).prompting.lorebook).toBeUndefined();

    const characterSelect = (app.findAllComponents(USelectMenu) as any[]).find((select) =>
      (select.props('items') as Array<{ value: string }>).some(
        (item) => item.value === '__none__',
      ),
    )!;
    expect(characterSelect).toBeDefined();
    expect(characterSelect.props('modelValue')).toBe('char-2');
    await characterSelect.vm.$emit('update:modelValue', '__none__');
    await nextTick();
    expect(drafts().value.party?.user_character_id).toBeUndefined();

    const templateField = field(app, 'guided.universe.template');
    // The text in force stands in the field; Reset is there only while it differs.
    const templateText = () => (templateField.find('textarea').element as HTMLTextAreaElement).value;
    expect(templateText()).toBe('old-template');
    await templateField.find('[data-profile-reset]').trigger('click');
    await nextTick();
    expect(templateText()).toBe('Shipped universe {{BRIEF}}');
    expect(templateField.find('[data-profile-reset]').exists()).toBe(false);
    await templateField.find('textarea').setValue('');
    await nextTick();
    expect(templateText()).toBe('');
    await templateField.find('textarea').setValue('Shipped universe {{BRIEF}}');
    await nextTick();
    expect((drafts().value as { guided: { universe?: object } }).guided.universe).toBeUndefined();
    const loreSchema = field(app, 'guided.lore_entry.schema').find('textarea');
    expect(JSON.parse((loreSchema.element as HTMLTextAreaElement).value)).toEqual({ title: 'lore_entry' });
    await templateField.find('textarea').setValue('{{BRIEF}} {{SCHEMA}}');
    await nextTick();
    expect(
      (drafts().value as { guided: { universe: { template: string } } }).guided.universe.template,
    ).toBe('{{BRIEF}} {{SCHEMA}}');

    const finalInstruction = field(app, 'prompting.scene.final_instruction').find('textarea');
    await finalInstruction.setValue('New final instruction');
    await nextTick();

    const finalRoleSelect = (app.findAllComponents(USelect) as any[]).find((select) =>
      (select.props('items') as Array<{ value: string }>)
        .map((item) => item.value)
        .includes('assistant'),
    )!;
    expect(finalRoleSelect).toBeDefined();
    expect(finalRoleSelect.props('modelValue')).toBe('system');
    await finalRoleSelect.vm.$emit('update:modelValue', 'user');
    await nextTick();

    const pacingField = field(app, 'prompting.universe.party_pacing');
    expect((pacingField.find('textarea').element as HTMLTextAreaElement).value).toContain('calm');
    await pacingField.find('textarea').setValue('["alpha", "beta"]');
    await nextTick();
    expect((drafts().value as DefaultsDraft).prompting.universe?.party_pacing).toEqual([
      'alpha',
      'beta',
    ]);

    const indexField = field(app, 'prompting.universe.party_pacing_index');
    await indexField.find('input').setValue('2');
    await nextTick();
    expect((drafts().value as DefaultsDraft).prompting.universe?.party_pacing_index).toBe(2);

    const singleField = field(app, 'prompting.party.single');
    await singleField.find('textarea').setValue('party single updated');
    await nextTick();
    const finalDraft = drafts().value as DefaultsDraft;
    expect(finalDraft.prompting.party?.single).toBe('party single updated');
    expect(finalDraft.prompting.scene?.final_instruction).toBe('New final instruction');
    expect(finalDraft.prompting.scene?.final_role).toBe('user');

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          ...BASE_CONFIG,
          party: { role: BASE_CONFIG.party.role },
          guided: { connection_id: 'chat-1', universe: { template: '{{BRIEF}} {{SCHEMA}}' } },
          prompting: {
            ...BASE_CONFIG.prompting,
            promptbook: ['pb1', 'pb2'],
            scene: {
              ...BASE_CONFIG.prompting.scene,
              final_instruction: 'New final instruction',
              final_role: 'user',
            },
            universe: {
              ...BASE_CONFIG.prompting.universe,
              party_pacing: ['alpha', 'beta'],
              party_pacing_index: 2,
            },
            party: { ...BASE_CONFIG.prompting.party, single: 'party single updated' },
          },
        },
        4,
      ),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledWith({
      expected_revision: 3,
      patch: {
        prompting: {
          promptbook: ['pb1', 'pb2'],
          scene: { final_instruction: 'New final instruction', final_role: 'user' },
          universe: { party_pacing: ['alpha', 'beta'], party_pacing_index: 2 },
          party: { single: 'party single updated' },
        },
        guided: { universe: { template: '{{BRIEF}} {{SCHEMA}}' } },
      },
      clear: ['prompting.lorebook', 'party.user_character_id'],
    });
  });

  it('shows inline local JSON/number errors and blocks Save while invalid', async () => {
    setup();
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const instruction = field(app, 'prompting.scene.final_instruction').find('textarea');
    await instruction.setValue('changed');

    const pacing = field(app, 'prompting.universe.party_pacing');
    await pacing.find('textarea').setValue('["not-closed"');
    await nextTick();
    expect(pacing.find('[data-profile-error]').text()).toContain('Invalid JSON');
    expect(app.find('[data-footer-error]').text()).toContain('Invalid JSON');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await pacing.find('textarea').setValue('{"not":"array"}');
    await nextTick();
    expect(pacing.find('[data-profile-error]').text()).toContain('list of strings');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await pacing.find('textarea').setValue('["ok", "list"]');
    await nextTick();
    expect(pacing.find('[data-profile-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    const index = field(app, 'prompting.universe.party_pacing_index');
    await index.find('input').setValue('not-a-number');
    await nextTick();
    expect(index.find('[data-profile-error]').text()).toContain('must be an integer');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await index.find('input').setValue('-1');
    await nextTick();
    expect(index.find('[data-profile-error]').text()).toContain('at least 0');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await index.find('input').setValue('0');
    await nextTick();
    expect(index.find('[data-profile-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    await index.find('input').setValue('bad');
    await nextTick();
    expect(index.find('[data-profile-error]').text()).toContain('must be an integer');
    await app.find('[data-footer-cancel]').trigger('click');
    await nextTick();
    expect((index.find('input').element as HTMLInputElement).value).toBe('1');
    expect(index.find('[data-profile-error]').exists()).toBe(false);
    expect(pacing.find('textarea').element as HTMLTextAreaElement).toBeDefined();
    expect((pacing.find('textarea').element as HTMLTextAreaElement).value).toContain('calm');
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('shows server guided validation errors inline through the footer error', async () => {
    setup();
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    const template = field(app, 'guided.universe.template').find('textarea');
    await template.setValue('broken template');
    await nextTick();
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    profileHarness.configPatch.mockRejectedValueOnce({
      message: 'guided.universe.template: template must contain exactly one {{BRIEF}} split marker',
      code: 'validation',
      status: 400,
    });
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledTimes(1);
    expect(app.find('[data-footer-error]').text()).toContain(
      'guided.universe.template: template must contain exactly one {{BRIEF}} split marker',
    );
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
  });

  it('resets a stored leaf and saves mixed patch + clear with one expected_revision', async () => {
    setup({
      config: {
        chat: { connection_id: 'chat-1' },
        prompting: { scene: { final_instruction: 'old final' } },
      },
      effective: BASE_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    await field(app, 'prompting.scene.final_instruction').find('textarea').setValue('New final');
    await nextTick();
    const reset = field(app, 'chat.connection_id').find('[data-profile-reset]');
    expect(reset.exists()).toBe(true);
    await reset.trigger('click');
    await nextTick();
    expect(field(app, 'chat.connection_id').attributes('data-profile-stored')).toBe('false');
    expect(field(app, 'chat.connection_id').find('[data-profile-reset]').exists()).toBe(false);

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig({ prompting: { scene: { final_instruction: 'New final' } } }, 4),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenCalledTimes(1);
    const body = profileHarness.configPatch.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['expected_revision', 'patch', 'clear']);
    expect(body).toEqual({
      expected_revision: 3,
      patch: { prompting: { scene: { final_instruction: 'New final' } } },
      clear: ['chat.connection_id'],
    });
    expect(drafts().value).toEqual({ prompting: { scene: { final_instruction: 'New final' } } });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('edits Advanced raw JSON: valid replaces draft, invalid/unknown keys block Save, external edits sync', async () => {
    setup({
      config: {
        chat: { connection_id: 'chat-1' },
        prompting: { scene: { final_instruction: 'old final' } },
      },
      effective: BASE_EFFECTIVE,
      provenance: [],
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    await app.find('[data-form-section="Advanced"] [data-section-toggle]').trigger('click');
    await nextTick();
    await settleProfile();
    const json = app.find('[data-profile-advanced-json]');
    expect(json.exists()).toBe(true);

    await json.setValue(
      '{"chat":{"connection_id":"chat-2"},"prompting":{"scene":{"final_instruction":"json final"}}}',
    );
    await nextTick();
    expect(drafts().value).toEqual({
      chat: { connection_id: 'chat-2' },
      prompting: { scene: { final_instruction: 'json final' } },
    });
    expect(app.find('[data-profile-advanced-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    await field(app, 'prompting.scene.final_instruction').find('textarea').setValue('field edit');
    await nextTick();
    await settleProfile();
    expect((app.find('[data-profile-advanced-json]').element as HTMLTextAreaElement).value).toContain(
      'field edit',
    );
    expect((app.find('[data-profile-advanced-json]').element as HTMLTextAreaElement).value).toContain(
      'chat-2',
    );

    await app.find('[data-profile-advanced-json]').setValue('{');
    await nextTick();
    expect(app.find('[data-profile-advanced-error]').text()).toContain('Invalid JSON');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await app.find('[data-profile-advanced-json]').setValue('{"chat":{"bogus":1}}');
    await nextTick();
    expect(app.find('[data-profile-advanced-error]').text()).toContain('Unknown path: chat.bogus');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await app.find('[data-profile-advanced-json]').setValue('{"generation":{"api_slots":4}}');
    await nextTick();
    expect(app.find('[data-profile-advanced-error]').text()).toContain('Unknown path: generation');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await app.find('[data-profile-advanced-json]').setValue('{}');
    await nextTick();
    expect(app.find('[data-profile-advanced-error]').exists()).toBe(false);
    expect(drafts().value).toEqual({});
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    await app.find('[data-profile-advanced-json]').setValue('{bad');
    await nextTick();
    expect(app.find('[data-profile-advanced-error]').text()).toContain('Invalid JSON');
    await app.find('[data-footer-cancel]').trigger('click');
    await nextTick();
    await settleProfile();
    expect(app.find('[data-profile-advanced-error]').exists()).toBe(false);
    expect(
      (app.find('[data-profile-advanced-json]').element as HTMLTextAreaElement).value,
    ).toContain('old final');
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('handles 409 conflict: footer Reload adopts current snapshot and next save uses its revision', async () => {
    setup({
      config: {
        chat: { connection_id: 'chat-1' },
        prompting: { scene: { final_instruction: 'old final' } },
      },
      effective: BASE_EFFECTIVE,
      provenance: [],
    });
    const conflictCurrent = {
      values: {
        chat: { connection_id: 'chat-2' },
        prompting: { scene: { final_instruction: 'server final' } },
      },
      revision: 7,
      updated_at: 9,
    };
    profileHarness.configPatch.mockRejectedValueOnce({
      message: 'Profile config changed elsewhere',
      code: 'conflict',
      status: 409,
      current: conflictCurrent,
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    await field(app, 'prompting.scene.final_instruction').find('textarea').setValue('local final');
    await nextTick();
    await clickSave(app);

    const conflict = app.find('[data-footer-conflict]');
    expect(conflict.exists()).toBe(true);
    expect(conflict.text()).toContain('Profile config changed elsewhere');
    expect(app.find('[data-footer-reload]').exists()).toBe(true);
    expect(app.find('[data-footer-overwrite]').exists()).toBe(true);
    expect((drafts().value as { prompting: { scene: { final_instruction: string } } }).prompting.scene.final_instruction).toBe('local final');

    await app.find('[data-footer-reload]').trigger('click');
    await settleProfile();
    expect(app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(drafts().revision).toBe(7);
    expect(drafts().expectedRevision).toBe(7);
    expect(drafts().baseline).toEqual(conflictCurrent.values);
    expect(drafts().value).toEqual(conflictCurrent.values);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(roleRow(app, 'chat').findComponent(USelectMenu).props('modelValue')).toBe('chat-2');
    expect(
      (field(app, 'prompting.scene.final_instruction').find('textarea').element as HTMLTextAreaElement)
        .value,
    ).toBe('server final');

    await field(app, 'prompting.scene.final_instruction').find('textarea').setValue('after reload');
    await nextTick();
    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig(
        {
          chat: { connection_id: 'chat-2' },
          prompting: { scene: { final_instruction: 'after reload' } },
        },
        8,
      ),
    );
    await clickSave(app);
    expect(profileHarness.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 7,
      patch: { prompting: { scene: { final_instruction: 'after reload' } } },
    });
  });

  it('409 conflict Overwrite resends with the conflict revision', async () => {
    setup({
      config: {
        chat: { connection_id: 'chat-1' },
        prompting: { scene: { final_instruction: 'old final' } },
      },
      effective: BASE_EFFECTIVE,
      provenance: [],
    });
    profileHarness.configPatch.mockRejectedValueOnce({
      message: 'Profile config changed elsewhere',
      code: 'conflict',
      status: 409,
      current: {
        values: { prompting: { scene: { final_instruction: 'server final' } } },
        revision: 7,
        updated_at: 9,
      },
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();

    await field(app, 'prompting.scene.final_instruction').find('textarea').setValue('local final');
    await nextTick();
    await clickSave(app);
    expect(app.find('[data-footer-conflict]').text()).toContain('Profile config changed elsewhere');

    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig({ prompting: { scene: { final_instruction: 'local final' } } }, 8),
    );
    await app.find('[data-footer-overwrite]').trigger('click');
    await settleProfile();

    expect(profileHarness.configPatch).toHaveBeenCalledTimes(2);
    expect(profileHarness.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 7,
      patch: { prompting: { scene: { final_instruction: 'local final' } } },
    });
    expect(app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('shows loading state, then load error with Retry that restores the form', async () => {
    setup();
    const pending = deferred<ProfileConfigResponse>();
    profileHarness.configGet.mockReturnValueOnce(pending.promise);
    const loadingMount = mountProfileComponent(DefaultsTab);
    await nextTick();
    await nextTick();
    expect(loadingMount.app.find('[data-profile-form="defaults"]').exists()).toBe(true);
    const loading = loadingMount.app.find('[data-profile-loading]');
    expect(loading.exists()).toBe(true);
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(loadingMount.app.find('[data-footer-save]').exists()).toBe(false);
    pending.resolve(makeConfig(BASE_CONFIG, 3));
    await settleProfile();
    expect(loadingMount.app.find('[data-profile-loading]').exists()).toBe(false);
    expect(loadingMount.app.find('[data-footer-save]').exists()).toBe(true);
    loadingMount.app.unmount();

    setup();
    profileHarness.configGet.mockRejectedValueOnce({
      message: 'Profile config unavailable',
      code: 'internal',
      status: 500,
    });
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();
    const error = app.find('[data-profile-load-error]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('Profile config unavailable');
    expect(app.find('[data-profile-retry]').exists()).toBe(true);
    expect(app.find('[data-footer-save]').exists()).toBe(false);
    const callsBeforeRetry = profileHarness.configGet.mock.calls.length;
    await app.find('[data-profile-retry]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet.mock.calls.length).toBe(callsBeforeRetry + 1);
    expect(app.find('[data-profile-load-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').exists()).toBe(true);
    expect(roleRow(app, 'chat').exists()).toBe(true);
  });

  it('renders no duplicate footer inside the body', async () => {
    setup();
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();
    expect(app.find('[data-profile-body] [data-footer-save]').exists()).toBe(false);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
  });

  it('refreshes cleanly, adopting an external server change without marking stale', async () => {
    setup();
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(1);
    expect(roleRow(app, 'chat').findComponent(USelectMenu).props('modelValue')).toBe('chat-1');

    profileHarness.configGet.mockResolvedValueOnce(
      makeConfig({ ...BASE_CONFIG, chat: { connection_id: 'chat-2' } }, 6),
    );
    await app.find('[data-profile-refresh]').trigger('click');
    await settleProfile();
    expect(profileHarness.configGet).toHaveBeenCalledTimes(2);
    expect(roleRow(app, 'chat').findComponent(USelectMenu).props('modelValue')).toBe('chat-2');
    expect(app.find('[data-profile-stale]').exists()).toBe(false);
    expect(app.find('[data-profile-refreshing]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(drafts().revision).toBe(6);
    expect(drafts().baseline).toMatchObject({ chat: { connection_id: 'chat-2' } });
  });

  it('announces Saved via the shell status region after a clean save and suppresses failures', async () => {
    setup();
    const { app } = mountProfileComponent(DefaultsTab);
    await settleProfile();
    expect(app.find('[data-profile-saved]').exists()).toBe(false);

    await field(app, 'prompting.scene.final_instruction').find('textarea').setValue('New final');
    await nextTick();
    profileHarness.configPatch.mockResolvedValueOnce(
      makeConfig({ prompting: { scene: { final_instruction: 'New final' } } }, 4),
    );
    await clickSave(app);
    expect(toastText()).toContain('Saved');

    await field(app, 'prompting.scene.final_instruction').find('textarea').setValue('Broken');
    await nextTick();
    profileHarness.configPatch.mockRejectedValueOnce({
      message: 'Server validation failed',
      code: 'validation',
      status: 400,
    });
    await clickSave(app);
    expect(app.find('[data-profile-saved]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').text()).toContain('Server validation failed');
  });
});
