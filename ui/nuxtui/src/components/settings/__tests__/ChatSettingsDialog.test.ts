// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, provide, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import type { SurfaceContext } from '@/surfaces/types';
import { CHAT_SETTING_DEFS, INHERIT_SELECT_VALUE } from '../chat-settings-helpers';
import { OVERLAY_DIALOG_FOOTER_KEY } from '@/composables/overlay-dialog-footer';

const mocks = vi.hoisted(() => ({
  chats: null as any,
  chat: null as any,
  settings: null as any,
  collections: null as any,
  session: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const { resolveWorkerBootError } = await import('@/stores/helpers');
  mocks.chats = reactive({
    initialized: true,
    loading: false,
    error: null as any,
    docs: {} as Record<string, any>,
    get: vi.fn((id: string) => mocks.chats.docs[id]),
    init: vi.fn(() => {
      mocks.chats.initialized = true;
    }),
    refresh: vi.fn(async () => null as any),
    update: vi.fn(async () => null as any),
    clearError: vi.fn(() => {
      mocks.chats.error = null;
    }),
  });
  mocks.chat = reactive({
    activeChatId: null as string | null,
    chat: null as any,
    settings: null as any,
    error: null as any,
    resyncChat: vi.fn(async () => null as any),
    updateSettings: vi.fn(async () => null as any),
    clearError: vi.fn(() => {
      mocks.chat.error = null;
    }),
  });
  mocks.settings = reactive({
    loaded: true,
    loading: false,
    error: null as any,
    connections: [] as any[],
    chatConnections: [] as any[],
    roleDefault: '',
    profileEffective: null as any,
    profileRegex: null as any,
    regexLoaded: true,
    regexLoading: false,
    regexError: null as any,
    connectionById: vi.fn((id: string | null | undefined) => {
      if (!id) return undefined;
      return mocks.settings.connections.find((connection: any) => connection.id === id);
    }),
    defaultConnectionForRole: vi.fn((_role: string) => mocks.settings.roleDefault),
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    ensureRegexLoaded: vi.fn(async () => undefined),
    loadProfileRegex: vi.fn(async () => undefined),
    clearRegexError: vi.fn(() => {
      mocks.settings.regexError = null;
    }),
  });
  mocks.collections = reactive({
    universes: [] as any[],
    characters: [] as any[],
    promptbookEntries: [] as any[],
    lorebooks: [] as any[],
    quickReplies: [] as any[],
    loaded: {
      universes: true,
      characters: false,
      promptbook: true,
      lorebooks: false,
      quickReplies: false,
    },
    loading: {
      universes: false,
      characters: false,
      promptbook: false,
      lorebooks: false,
      quickReplies: false,
    },
    errors: {
      universes: null as any,
      characters: null as any,
      promptbook: null as any,
      lorebooks: null as any,
      quickReplies: null as any,
    },
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    loadUniverse: vi.fn(async () => null as any),
    clearError: vi.fn(),
  });
  mocks.session = reactive({
    state: 'authenticated',
    statusError: null as any,
    error: null as any,
    bootFailure: null as any,
    workerError: null as any,
  });
  return {
    CHAT_CONNECTION_ROLE: 'chat.connection_id',
    useChatsStore: () => mocks.chats,
    useChatStore: () => mocks.chat,
    useSettingsStore: () => mocks.settings,
    useCollectionsStore: () => mocks.collections,
    useSessionStore: () => mocks.session,
    resolveWorkerBootError,
  };
});

import ChatSettingsDialog from '../ChatSettingsDialog.vue';

enableAutoUnmount(afterEach);
afterEach(() => {
  document.querySelectorAll('[data-chat-settings-footer-target]').forEach((node) => node.remove());
});

const DEFAULT_CONNECTIONS = [
  { id: 'conn-1', name: 'Default chat', model: 'model-a', type: 'chat' },
  { id: 'conn-2', name: 'Override chat', model: 'model-b', type: 'chat' },
];

function makeChatDoc(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    name: 'Old name',
    created_at: 1,
    updated_at: 2,
    revision: 7,
    settings: { revision: 2, updated_at: 2, values: {} },
    has_more_rows: false,
    has_more_images: false,
    synced_at: 3,
    ...overrides,
  };
}

function makeSettings(revision: number, values: Record<string, unknown>) {
  return { revision, updated_at: revision, values };
}

interface ResetOptions {
  docs?: Record<string, any>;
  connections?: any[];
  roleDefault?: string;
  chatSettings?: any;
  settingsValues?: Record<string, unknown>;
  promptbookEntries?: any[];
  universes?: any[];
  profileRegex?: any;
  regexLoaded?: boolean;
  regexError?: any;
}

function resetMocks(options: ResetOptions = {}) {
  const connections = options.connections ?? DEFAULT_CONNECTIONS;
  const defaultDoc = makeChatDoc({
    settings: makeSettings(2, options.settingsValues ?? {}),
  });
  mocks.chats.docs = options.docs ?? { c1: defaultDoc };
  mocks.chats.initialized = true;
  mocks.chats.loading = false;
  mocks.chats.error = null;
  mocks.chats.init.mockClear();
  mocks.chats.get.mockClear();
  mocks.chats.refresh.mockReset();
  mocks.chats.refresh.mockResolvedValue(Object.values(mocks.chats.docs));
  mocks.chats.update.mockReset();
  mocks.chats.update.mockResolvedValue(null);
  mocks.chats.clearError.mockClear();
  mocks.session.state = 'authenticated';
  mocks.session.statusError = null;
  mocks.session.error = null;
  mocks.session.bootFailure = null;
  mocks.session.workerError = null;

  mocks.chat.activeChatId = 'c1';
  mocks.chat.chat = null;
  mocks.chat.settings = options.chatSettings ?? null;
  mocks.chat.error = null;
  mocks.chat.resyncChat.mockReset();
  mocks.chat.resyncChat.mockResolvedValue(null);
  mocks.chat.updateSettings.mockReset();
  mocks.chat.updateSettings.mockResolvedValue(null);
  mocks.chat.clearError.mockClear();

  mocks.settings.loaded = true;
  mocks.settings.loading = false;
  mocks.settings.error = null;
  mocks.settings.connections = connections;
  mocks.settings.chatConnections = connections.filter((c) => c.type === 'chat');
  mocks.settings.roleDefault = options.roleDefault ?? '';
  mocks.settings.profileEffective = null;
  mocks.settings.profileRegex = options.profileRegex ?? null;
  mocks.settings.regexLoaded = options.regexLoaded ?? true;
  mocks.settings.regexLoading = false;
  mocks.settings.regexError = options.regexError ?? null;
  mocks.settings.connectionById.mockClear();
  mocks.settings.defaultConnectionForRole.mockClear();
  mocks.settings.ensureLoaded.mockClear();
  mocks.settings.refresh.mockClear();
  mocks.settings.ensureRegexLoaded.mockReset();
  mocks.settings.ensureRegexLoaded.mockImplementation(async () => {
    mocks.settings.regexLoaded = true;
    mocks.settings.regexLoading = false;
  });
  mocks.settings.loadProfileRegex.mockReset();
  mocks.settings.loadProfileRegex.mockImplementation(async () => {
    mocks.settings.regexError = null;
    mocks.settings.regexLoaded = true;
    mocks.settings.regexLoading = false;
  });
  mocks.settings.clearRegexError.mockReset();

  mocks.collections.universes = options.universes ?? [];
  mocks.collections.promptbookEntries = options.promptbookEntries ?? [];
  mocks.collections.loaded = {
    ...mocks.collections.loaded,
    universes: true,
    promptbook: true,
  };
  mocks.collections.loading = {
    universes: false,
    characters: false,
    promptbook: false,
    lorebooks: false,
    quickReplies: false,
  };
  mocks.collections.errors = {
    universes: null,
    characters: null,
    promptbook: null,
    lorebooks: null,
    quickReplies: null,
  };
  mocks.collections.ensureLoaded.mockClear();
  mocks.collections.refresh.mockClear();
  mocks.collections.loadUniverse.mockReset();
  mocks.collections.loadUniverse.mockResolvedValue(null);
  mocks.collections.clearError.mockClear();
}

function mountDialog(context: SurfaceContext = { surfaceId: 'chat.settings', chatId: 'c1' }) {
  const footerTarget = ref<HTMLElement | null>(null);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/settings/regex', component: { template: '<div />' } },
    ],
  });
  const ChatSettingsTestHost = defineComponent({
    setup() {
      provide(OVERLAY_DIALOG_FOOTER_KEY, { target: footerTarget, busy: ref(false) });
      return () =>
        h('div', [
          h(ChatSettingsDialog, { context }),
          h('div', {
            ref: footerTarget,
            'data-chat-settings-footer-target': '',
          }),
        ]);
    },
  });
  return mount(UApp, {
    props: { toaster: null },
    global: {
      plugins: [router],
    },
    slots: { default: () => h(ChatSettingsTestHost) },
    attachTo: document.body,
  });
}

function tabLabels(wrapper: ReturnType<typeof mountDialog>): string[] {
  return wrapper.findAll('[role="tab"]').map((tab) => tab.text().trim());
}

async function selectTab(wrapper: ReturnType<typeof mountDialog>, label: string): Promise<void> {
  const tab = wrapper
    .findAll('[role="tab"]')
    .find((node) => node.text().trim() === label);
  expect(tab, `tab ${label}`).toBeDefined();
  await tab!.trigger('keydown', { key: 'Enter' });
  await flushPromises();
}

function setting(wrapper: ReturnType<typeof mountDialog>, key: string) {
  return wrapper.find(`[data-setting="${key}"]`);
}

function settingInput(wrapper: ReturnType<typeof mountDialog>, key: string) {
  return wrapper.find(`[data-setting-input="${key}"]`);
}

function nameInput(wrapper: ReturnType<typeof mountDialog>) {
  return wrapper.find('[data-chat-settings-name]');
}

async function clickClear(wrapper: ReturnType<typeof mountDialog>, key: string): Promise<void> {
  const button = wrapper.find(`[data-setting-clear="${key}"]`);
  expect(button.exists(), `clear ${key}`).toBe(true);
  await button.trigger('click');
  await nextTick();
}

async function clickSave(wrapper: ReturnType<typeof mountDialog>): Promise<void> {
  await footerSave(wrapper).trigger('click');
  await flushPromises();
}

function footerSave(wrapper: ReturnType<typeof mountDialog>) {
  return wrapper.find('[data-chat-settings-footer-target] [data-footer-save]');
}

describe('ChatSettingsDialog', () => {
  it('renders General/History/Images/Regex tabs, registered fields only, and a clean footer', async () => {
    const values = {
      universe_id: 'u1',
      scenario: 'night',
      greetings: ['hi'],
      greeting_index: 0,
      connection_id: 'conn-2',
      'lorebook.refs': ['lb1'],
      unknown_key: 'secret',
      'context.settings.max_tokens': 512,
      'history.main_turns': 4,
      'image.style': 'ink',
      'regex.disabled': ['r1'],
    };
    resetMocks({ chatSettings: makeSettings(2, values) });
    const wrapper = mountDialog();
    await flushPromises();

    expect(tabLabels(wrapper)).toEqual(['General', 'History', 'Images', 'Regex']);
    expect(tabLabels(wrapper)).not.toContain('Party');
    const triggers = wrapper.findAll('[role="tab"]');
    for (const trigger of triggers) {
      const id = trigger.attributes('aria-controls');
      expect(id).toBeTruthy();
      const panel = wrapper.findAll('[role="tabpanel"]').find((node) => node.attributes('id') === id);
      expect(panel).toBeDefined();
      expect(panel!.attributes('aria-labelledby')).toBe(trigger.attributes('id'));
      expect(panel!.attributes('data-state')).toBe(trigger.attributes('data-state'));
    }
    expect(wrapper.find('[data-chat-settings-tabs]').attributes('data-active-tab')).toBe('general');
    expect(wrapper.find('[data-chat-settings-tab="general"]').exists()).toBe(true);
    expect(wrapper.find('[data-chat-settings-tab="history"]').exists()).toBe(true);
    expect(wrapper.find('[data-chat-settings-tab="images"]').exists()).toBe(true);
    expect(wrapper.find('[data-chat-settings-tab="regex"]').exists()).toBe(true);

    for (const def of CHAT_SETTING_DEFS) {
      expect(setting(wrapper, def.key).exists(), `setting ${def.key}`).toBe(true);
    }
    for (const hidden of [
      'universe_id',
      'scenario',
      'greetings',
      'greeting_index',
      'connection_id',
      'lorebook.refs',
      'unknown_key',
      'branch',
    ]) {
      expect(wrapper.find(`[data-setting="${hidden}"]`).exists()).toBe(false);
    }

    expect(nameInput(wrapper).element as HTMLInputElement).toHaveProperty(
      'value',
      'Old name',
    );
    expect(nameInput(wrapper).attributes('maxlength')).toBe('200');
    expect(wrapper.text()).toContain('This chat uses connection "Override chat (model-b)".');
    expect(wrapper.text()).toContain('Change the connection in the chat composer.');

    const save = footerSave(wrapper);
    expect(save.attributes('data-dirty')).toBe('false');
    expect(save.attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);
    expect(mocks.collections.ensureLoaded).toHaveBeenCalledWith('promptbook');
    expect(mocks.settings.ensureLoaded).toHaveBeenCalled();
    expect(mocks.chats.init).toHaveBeenCalled();
  });

  it('renders a stable field header (state strip + label/hint) above the control for every setting field', async () => {
    resetMocks({
      settingsValues: {
        'context.settings.max_tokens': 512,
        'actions.toggles.db': true,
      },
    });
    const wrapper = mountDialog();
    await flushPromises();

    for (const def of CHAT_SETTING_DEFS) {
      // The regex tab renders its own rule list/custom shell; field shells own
      // every other registered setting.
      if (def.key === 'regex.disabled') continue;
      const node = setting(wrapper, def.key);
      expect(node.exists(), `field ${def.key}`).toBe(true);
      const overridden = node.attributes('data-setting-override') === 'true';

      const state = node.find('[data-setting-state]');
      expect(state.exists(), `state strip ${def.key}`).toBe(true);
      expect(state.text()).toContain(overridden ? 'Chat override' : 'Inherited');
      expect(state.find('[data-setting-clear]').exists(), `clear ${def.key}`).toBe(overridden);

      const header = node.find('[data-slot="labelWrapper"]');
      expect(header.exists(), `label wrapper ${def.key}`).toBe(true);
      expect(header.find('[data-slot="label"]').text()).toBe(def.label);
      const hint = header.find('[data-slot="hint"]');
      expect(hint.exists(), `hint ${def.key}`).toBe(true);
      expect(hint.text()).toBe(def.hint);

      // Promptbook extras renders USelectMenu (no data-setting-input hook);
      // every other field exposes its control through data-setting-input.
      const control =
        def.key === 'promptbook.refs'
          ? node.findComponent(USelectMenu)
          : node.find('[data-setting-input]');
      expect(control.exists(), `control ${def.key}`).toBe(true);
      expect(state.element.contains(control.element)).toBe(false);
      expect(header.element.contains(control.element)).toBe(false);
    }
  });

  it('keeps the two-column context grid fields on one resolved header structure and label/hint wiring', async () => {
    resetMocks({
      settingsValues: { 'context.settings.max_tokens': 512 },
    });
    const wrapper = mountDialog();
    await flushPromises();

    const maxTokens = setting(wrapper, 'context.settings.max_tokens');
    const rebuildTurns = setting(wrapper, 'context.settings.rebuild_turns');
    // Both numeric fields share the same two-column grid container.
    expect(maxTokens.element.parentElement).toBe(rebuildTurns.element.parentElement);

    const overridden = maxTokens.find('[data-setting-state]');
    const inherited = rebuildTurns.find('[data-setting-state]');
    expect(overridden.text()).toContain('Chat override');
    expect(overridden.find('[data-setting-clear]').text()).toBe('Clear override');
    expect(inherited.text()).toContain('Inherited');
    expect(inherited.find('[data-setting-clear]').exists()).toBe(false);

    for (const node of [maxTokens, rebuildTurns]) {
      const labelWrapper = node.find('[data-slot="labelWrapper"]');
      expect(labelWrapper.exists()).toBe(true);
      expect(labelWrapper.findAll('[data-slot="label"]')).toHaveLength(1);
      expect(labelWrapper.findAll('[data-slot="hint"]')).toHaveLength(1);
      const input = node.find('[data-setting-input]');
      expect(input.exists()).toBe(true);
      expect(labelWrapper.element.contains(input.element)).toBe(false);
      expect(node.find('[data-setting-state]').element.contains(input.element)).toBe(false);
    }

    const input = maxTokens.find('[data-setting-input]');
    const label = maxTokens.find('[data-slot="labelWrapper"] [data-slot="label"]');
    const hint = maxTokens.find('[data-slot="labelWrapper"] [data-slot="hint"]');
    expect(label.attributes('for')).toBe(input.attributes('id'));
    expect((input.attributes('aria-describedby') ?? '').split(/\s+/)).toContain(
      hint.attributes('id'),
    );

    await clickClear(wrapper, 'context.settings.max_tokens');
    expect(maxTokens.attributes('data-setting-override')).toBe('false');
    const afterClear = maxTokens.find('[data-setting-state]');
    expect(afterClear.text()).toContain('Inherited');
    expect(afterClear.find('[data-setting-clear]').exists()).toBe(false);
    expect(maxTokens.find('[data-slot="labelWrapper"]').findAll('[data-slot="hint"]')).toHaveLength(
      1,
    );
    expect(
      afterClear.element.contains(maxTokens.find('[data-setting-input]').element),
    ).toBe(false);
  });

  it('uses the context tab when valid and falls back to General otherwise', async () => {
    resetMocks();
    const wrapper = mountDialog({ surfaceId: 'chat.settings', chatId: 'c1', tab: 'images' });
    await flushPromises();
    expect(wrapper.find('[data-chat-settings-tabs]').attributes('data-active-tab')).toBe('images');

    const fallback = mountDialog({ surfaceId: 'chat.settings', chatId: 'c1', tab: 'party' });
    await flushPromises();
    expect(fallback.find('[data-chat-settings-tabs]').attributes('data-active-tab')).toBe(
      'general',
    );
  });

  it('preserves dirty drafts across tabs with one footer dirty highlight', async () => {
    resetMocks({ settingsValues: { 'history.main_turns': 4 } });
    const wrapper = mountDialog();
    await flushPromises();

    await nameInput(wrapper).setValue('Renamed');
    await settingInput(wrapper, 'history.main_turns').setValue('8');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');

    await selectTab(wrapper, 'Images');
    expect(wrapper.find('[data-chat-settings-tabs]').attributes('data-active-tab')).toBe('images');
    expect(wrapper.findAll('[data-chat-settings-footer-target] [data-footer-save]')).toHaveLength(1);
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');
    expect(wrapper.findAll('[data-footer-dirty]')).toHaveLength(1);

    await selectTab(wrapper, 'History');
    expect((settingInput(wrapper, 'history.main_turns').element as HTMLInputElement).value).toBe(
      '8',
    );
    await selectTab(wrapper, 'General');
    expect((nameInput(wrapper).element as HTMLInputElement).value).toBe('Renamed');
  });

  it('highlights the footer only for real name changes and saves trimmed names with the latest revision', async () => {
    resetMocks();
    let resolveSave!: (value: any) => void;
    mocks.chats.update.mockReturnValue(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    const wrapper = mountDialog();
    await flushPromises();

    const input = nameInput(wrapper);
    expect((input.element as HTMLInputElement).value).toBe('Old name');
    await input.setValue('Old name   ');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('false');
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);

    mocks.chats.docs.c1 = makeChatDoc({ name: 'Old name', revision: 11 });
    await nextTick();
    await input.setValue('  Renamed chat  ');
    const save = footerSave(wrapper);
    expect(save.attributes('data-dirty')).toBe('true');
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(true);

    await save.trigger('click');
    expect(mocks.chats.update).toHaveBeenCalledTimes(1);
    expect(mocks.chats.update).toHaveBeenCalledWith('c1', 'Renamed chat', 11);
    expect(save.attributes('disabled')).toBeDefined();
    expect(save.attributes('data-dirty')).toBe('true');

    resolveSave({ id: 'c1', name: 'Renamed chat', revision: 12 });
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('Renamed chat');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(save.attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);
  });

  it('keeps edits made during a save dirty after the server echo returns', async () => {
    resetMocks();
    let resolveSave!: (value: any) => void;
    mocks.chats.update.mockReturnValue(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    const wrapper = mountDialog();
    await flushPromises();

    const input = nameInput(wrapper);
    await input.setValue('First rename');
    await footerSave(wrapper).trigger('click');
    expect(mocks.chats.update).toHaveBeenCalledWith('c1', 'First rename', 7);

    await input.setValue('Later rename');
    resolveSave({ id: 'c1', name: 'First rename', revision: 8 });
    await flushPromises();

    expect((input.element as HTMLInputElement).value).toBe('Later rename');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');
    expect(footerSave(wrapper).attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(true);

    await wrapper.find('[data-footer-cancel]').trigger('click');
    expect((input.element as HTMLInputElement).value).toBe('First rename');
  });

  it('keeps setting edits made during a settings save dirty after the server echo', async () => {
    resetMocks({ settingsValues: { 'context.settings.max_tokens': 512 } });
    let resolveSave!: (value: any) => void;
    mocks.chat.updateSettings.mockReturnValue(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    const wrapper = mountDialog();
    await flushPromises();

    const input = settingInput(wrapper, 'context.settings.max_tokens');
    await input.setValue('1024');
    await footerSave(wrapper).trigger('click');
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'context.settings.max_tokens': 1024 },
      { clear: [], expectedRevision: 2 },
    );

    await input.setValue('2048');
    resolveSave(makeSettings(3, { 'context.settings.max_tokens': 1024 }));
    await flushPromises();

    expect((input.element as HTMLInputElement).value).toBe('2048');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');
    expect(footerSave(wrapper).attributes('disabled')).toBeUndefined();

    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(4, { 'context.settings.max_tokens': 2048 }),
    );
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      { 'context.settings.max_tokens': 2048 },
      { clear: [], expectedRevision: 3 },
    );
  });

  it('validates a blank chat name inline and never calls the store', async () => {
    resetMocks();
    const wrapper = mountDialog();
    await flushPromises();

    await nameInput(wrapper).setValue('   ');
    expect(wrapper.text()).toContain('Chat name is required');
    const save = footerSave(wrapper);
    expect(save.attributes('data-dirty')).toBe('true');
    expect(save.attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(true);

    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(mocks.chats.update).not.toHaveBeenCalled();
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();
  });

  it('saves settings-only drafts with the exact patch/clear/expectedRevision payload and echo', async () => {
    resetMocks({ settingsValues: { 'context.settings.max_tokens': 512 } });
    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(3, { 'context.settings.max_tokens': 1024 }),
    );
    const wrapper = mountDialog();
    await flushPromises();

    const input = settingInput(wrapper, 'context.settings.max_tokens');
    expect((input.element as HTMLInputElement).value).toBe('512');
    await input.setValue('1024');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');
    await clickSave(wrapper);

    expect(mocks.chats.update).not.toHaveBeenCalled();
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'context.settings.max_tokens': 1024 },
      { clear: [], expectedRevision: 2 },
    );
    expect((input.element as HTMLInputElement).value).toBe('1024');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('false');
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);

    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(4, {
        'context.settings.max_tokens': 1024,
        'context.settings.rebuild_turns': 6,
      }),
    );
    await settingInput(wrapper, 'context.settings.rebuild_turns').setValue('6');
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(2);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      { 'context.settings.rebuild_turns': 6 },
      { clear: [], expectedRevision: 3 },
    );
  });

  it('submits name then settings when both are dirty and recovers from partial failure on retry', async () => {
    resetMocks({ settingsValues: { 'history.main_turns': 4 } });
    mocks.chats.update.mockResolvedValueOnce({ id: 'c1', name: 'New name', revision: 8 });
    mocks.chat.updateSettings.mockImplementationOnce(async () => {
      mocks.chat.error = {
        message: 'Settings failed',
        code: 'internal',
        status: 500,
        requestId: 'req-s',
      };
      return null;
    });
    const wrapper = mountDialog();
    await flushPromises();

    await nameInput(wrapper).setValue('New name');
    await settingInput(wrapper, 'history.main_turns').setValue('6');
    await clickSave(wrapper);

    expect(mocks.chats.update).toHaveBeenCalledWith('c1', 'New name', 7);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'history.main_turns': 6 },
      { clear: [], expectedRevision: 2 },
    );
    expect(mocks.chats.update.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.chat.updateSettings.mock.invocationCallOrder[0],
    );

    const alert = wrapper.find('[data-chat-settings-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Settings failed');
    expect(alert.text()).toContain('Request ID: req-s');
    expect(alert.findAll('button').some((button) => button.text() === 'Reload')).toBe(false);
    expect(mocks.chat.clearError).toHaveBeenCalledTimes(1);
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');
    expect((nameInput(wrapper).element as HTMLInputElement).value).toBe('New name');

    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(3, { 'history.main_turns': 6 }),
    );
    await clickSave(wrapper);
    expect(mocks.chats.update).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(2);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      { 'history.main_turns': 6 },
      { clear: [], expectedRevision: 2 },
    );
    expect(wrapper.find('[data-chat-settings-error]').exists()).toBe(false);
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('resets all drafts to the baseline on Cancel', async () => {
    resetMocks({
      settingsValues: {
        'context.settings.max_tokens': 512,
        'history.main_turns': 4,
      },
    });
    const wrapper = mountDialog();
    await flushPromises();
    expect(footerSave(wrapper).attributes('disabled')).toBeDefined();

    await nameInput(wrapper).setValue('Changed');
    await settingInput(wrapper, 'context.settings.max_tokens').setValue('2048');
    await settingInput(wrapper, 'history.main_turns').setValue('9');
    const cancel = wrapper.find('[data-footer-cancel]');
    expect(cancel.exists()).toBe(true);
    await cancel.trigger('click');

    expect((nameInput(wrapper).element as HTMLInputElement).value).toBe('Old name');
    expect(
      (settingInput(wrapper, 'context.settings.max_tokens').element as HTMLInputElement).value,
    ).toBe('512');
    expect((settingInput(wrapper, 'history.main_turns').element as HTMLInputElement).value).toBe(
      '4',
    );
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('false');
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);
    expect(mocks.chats.update).not.toHaveBeenCalled();
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();
  });

  it('shows inline field validation errors that block Save until corrected', async () => {
    resetMocks({
      settingsValues: {
        'history.main_turns': 4,
        'image.cfg': 7,
        'toggles.instructions': { a: true },
      },
    });
    const wrapper = mountDialog();
    await flushPromises();

    await settingInput(wrapper, 'history.main_turns').setValue('0');
    expect(setting(wrapper, 'history.main_turns').text()).toContain('must be at least 1');
    expect(footerSave(wrapper).attributes('disabled')).toBeDefined();
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');

    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();
    expect(mocks.chats.update).not.toHaveBeenCalled();

    await settingInput(wrapper, 'image.cfg').setValue('-1');
    expect(setting(wrapper, 'image.cfg').text()).toContain('greater than 0');
    await settingInput(wrapper, 'toggles.instructions').setValue('{"a":');
    expect(setting(wrapper, 'toggles.instructions').text()).toContain(
      'JSON object mapping names to true or false',
    );

    await settingInput(wrapper, 'history.main_turns').setValue('8');
    await settingInput(wrapper, 'image.cfg').setValue('7.5');
    await settingInput(wrapper, 'toggles.instructions').setValue('{"a": false}');
    expect(footerSave(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('edits General context limits/toggles, patches typed values, and clears overrides', async () => {
    resetMocks({
      settingsValues: {
        'context.settings.max_tokens': 512,
        'toggles.instructions': { a: true },
        'actions.toggles.db': false,
      },
    });
    const wrapper = mountDialog();
    await flushPromises();

    await settingInput(wrapper, 'context.settings.max_tokens').setValue('1024');
    await settingInput(wrapper, 'context.settings.rebuild_turns').setValue('2');
    await settingInput(wrapper, 'toggles.instructions').setValue('{"a": false, "b": true}');
    await settingInput(wrapper, 'toggles.promptbook').setValue('{"p1": true}');
    const toggle = wrapper.findComponent(USwitch) as any;
    expect(toggle.props('modelValue')).toBe(false);
    await toggle.vm.$emit('update:modelValue', true);
    await nextTick();

    const expectedValues: Record<string, unknown> = {
      'context.settings.max_tokens': 1024,
      'context.settings.rebuild_turns': 2,
      'toggles.instructions': { a: false, b: true },
      'toggles.promptbook': { p1: true },
      'actions.toggles.db': true,
    };
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(3, expectedValues));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(expectedValues, {
      clear: [],
      expectedRevision: 2,
    });
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('false');

    await clickClear(wrapper, 'actions.toggles.db');
    expect(setting(wrapper, 'actions.toggles.db').attributes('data-setting-override')).toBe(
      'false',
    );
    expect(setting(wrapper, 'actions.toggles.db').text()).toContain('Inherited');
    const clearedValues: Record<string, unknown> = { ...expectedValues };
    delete clearedValues['actions.toggles.db'];
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(4, clearedValues));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      {},
      { clear: ['actions.toggles.db'], expectedRevision: 3 },
    );
  });

  it('edits promptbook extras, saves a deduped refs patch, and clears to inherit', async () => {
    resetMocks({
      settingsValues: { 'promptbook.refs': ['pb1'] },
      promptbookEntries: [
        { id: 'pb1', name: 'Core', display_name: 'Core' },
        { id: 'pb2', name: 'Style', display_name: 'Style' },
      ],
    });
    const wrapper = mountDialog();
    await flushPromises();

    expect(mocks.collections.ensureLoaded).toHaveBeenCalledWith('promptbook');
    expect(setting(wrapper, 'promptbook.refs').attributes('data-setting-override')).toBe('true');
    const menu = wrapper.findComponent(USelectMenu) as any;
    expect(menu.props('items')).toEqual([
      { label: 'Core', value: 'pb1' },
      { label: 'Style', value: 'pb2' },
    ]);
    await menu.vm.$emit('update:modelValue', ['pb1', 'pb2', ' pb2 ']);
    await nextTick();

    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(3, { 'promptbook.refs': ['pb1', 'pb2'] }),
    );
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'promptbook.refs': ['pb1', 'pb2'] },
      { clear: [], expectedRevision: 2 },
    );

    await clickClear(wrapper, 'promptbook.refs');
    expect(setting(wrapper, 'promptbook.refs').attributes('data-setting-override')).toBe('false');
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(4, {}));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      {},
      { clear: ['promptbook.refs'], expectedRevision: 3 },
    );
  });

  it('shows a Retry action when promptbook entries fail to load', async () => {
    resetMocks();
    mocks.collections.loaded.promptbook = false;
    mocks.collections.errors.promptbook = {
      message: 'Promptbook failed',
      code: 'internal',
      requestId: 'req-pb',
    };
    const wrapper = mountDialog();
    await flushPromises();

    const alert = wrapper.find('[data-promptbook-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Promptbook failed');
    expect(alert.text()).toContain('Request ID: req-pb');
    const retry = alert.findAll('button').find((button) => button.text() === 'Retry');
    expect(retry).toBeDefined();
    await retry!.trigger('click');
    expect(mocks.collections.refresh).toHaveBeenCalledWith('promptbook');
  });

  it('edits and clears History keys with no branch settings rows', async () => {
    resetMocks({
      settingsValues: {
        'history.main_turns': 4,
        'history.older_turns': 2,
        'history.main_images': 3,
        'history.older_images': 1,
      },
    });
    const wrapper = mountDialog();
    await flushPromises();
    await selectTab(wrapper, 'History');
    expect(wrapper.find('[data-chat-settings-tabs]').attributes('data-active-tab')).toBe('history');
    expect(wrapper.find('[data-chat-settings-tab="history"]').text()).toContain(
      'Branch creation starts from a turn in the timeline',
    );

    await settingInput(wrapper, 'history.main_turns').setValue('6');
    await settingInput(wrapper, 'history.older_turns').setValue('3');
    await settingInput(wrapper, 'history.main_images').setValue('5');
    await settingInput(wrapper, 'history.older_images').setValue('2');
    const updatedValues = {
      'history.main_turns': 6,
      'history.older_turns': 3,
      'history.main_images': 5,
      'history.older_images': 2,
    };
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(3, updatedValues));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(updatedValues, {
      clear: [],
      expectedRevision: 2,
    });

    await clickClear(wrapper, 'history.older_images');
    const clearedValues = {
      'history.main_turns': 6,
      'history.older_turns': 3,
      'history.main_images': 5,
    };
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(4, clearedValues));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      {},
      { clear: ['history.older_images'], expectedRevision: 3 },
    );
  });

  it('edits Images connection selects, style/numbers, validates cfg, and clears via Inherit sentinel', async () => {
    const connections = [
      ...DEFAULT_CONNECTIONS,
      { id: 'img-1', name: 'Image model', model: 'img-a', type: 'image' },
    ];
    resetMocks({
      connections,
      settingsValues: {
        'image.connection_id': 'img-1',
        'image.style': 'ink',
        'image.width': 768,
      },
    });
    const wrapper = mountDialog();
    await flushPromises();
    await selectTab(wrapper, 'Images');

    const selects = wrapper.findAllComponents(USelect) as any[];
    expect(selects).toHaveLength(2);
    const anySelect = selects[0]!;
    const chatSelect = selects[1]!;
    expect((anySelect.props('items') as any[]).map((item) => item.value)).toEqual([
      INHERIT_SELECT_VALUE,
      'conn-1',
      'conn-2',
      'img-1',
    ]);
    expect((chatSelect.props('items') as any[]).map((item) => item.value)).toEqual([
      INHERIT_SELECT_VALUE,
      'conn-1',
      'conn-2',
    ]);
    expect(anySelect.props('modelValue')).toBe('img-1');

    await anySelect.vm.$emit('update:modelValue', 'conn-2');
    await chatSelect.vm.$emit('update:modelValue', 'conn-1');
    await nextTick();
    const styleInput = settingInput(wrapper, 'image.style');
    expect((styleInput.element as HTMLTextAreaElement).value).toBe('ink');
    await styleInput.setValue(' ink wash ');
    await settingInput(wrapper, 'image.width').setValue('1024');
    await settingInput(wrapper, 'image.max_tokens').setValue('256');
    await settingInput(wrapper, 'image.cfg').setValue('0');
    expect(setting(wrapper, 'image.cfg').text()).toContain('greater than 0');
    expect(footerSave(wrapper).attributes('disabled')).toBeDefined();
    await settingInput(wrapper, 'image.cfg').setValue('7.5');

    const values = {
      'image.connection_id': 'conn-2',
      'image.text_connection_id': 'conn-1',
      'image.style': 'ink wash',
      'image.max_tokens': 256,
      'image.width': 1024,
      'image.cfg': 7.5,
    };
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(3, values));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(values, {
      clear: [],
      expectedRevision: 2,
    });

    await chatSelect.vm.$emit('update:modelValue', INHERIT_SELECT_VALUE);
    await nextTick();
    expect(setting(wrapper, 'image.text_connection_id').attributes('data-setting-override')).toBe(
      'false',
    );
    const cleared = { ...values };
    delete (cleared as Record<string, unknown>)['image.text_connection_id'];
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(4, cleared));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      {},
      { clear: ['image.text_connection_id'], expectedRevision: 3 },
    );
  });

  it('lists card then profile regex rules, toggles regex.disabled, and clears to inherit', async () => {
    resetMocks({
      chatSettings: makeSettings(2, {
        universe_id: 'u1',
        'regex.disabled': ['r-card-res'],
      }),
      universes: [],
      profileRegex: {
        revision: 4,
        rules: {
          request: [{ id: 'r-profile', name: 'Profile rule', find: 'y', replace: '' }],
          response: [{ id: 'legacy:old', name: 'Legacy', find: 'z', replace: '' }],
        },
      },
    });
    mocks.collections.loadUniverse.mockImplementation(async (id: string) => {
      expect(id).toBe('u1');
      const card = {
        id: 'u1',
        display_name: 'Ember',
        name: 'ember',
        data: {
          regex: {
            request: [{ id: 'r-card-req', name: 'Card request', find: 'x', replace: '' }],
            response: [{ id: 'r-card-res', name: 'Card response', note: 'Card note', find: 'b', replace: '' }],
          },
        },
      };
      mocks.collections.universes = [card];
      return card;
    });
    const wrapper = mountDialog();
    await flushPromises();
    await selectTab(wrapper, 'Regex');
    await flushPromises();

    expect(mocks.settings.ensureRegexLoaded).toHaveBeenCalled();
    expect(mocks.collections.loadUniverse).toHaveBeenCalledWith('u1');

    expect(
      wrapper.findAll('[data-regex-rule]').map((node) => node.attributes('data-regex-rule')),
    ).toEqual(['r-card-req', 'r-card-res', 'r-profile']);
    expect(wrapper.text()).toContain('Card request');
    expect(wrapper.text()).toContain('Card note');
    expect(wrapper.text()).toContain('Profile rule');
    expect(wrapper.text()).not.toContain('Legacy');

    const checkboxes = wrapper.findAllComponents(UCheckbox) as any[];
    expect(checkboxes.map((box) => box.props('modelValue'))).toEqual([true, false, true]);
    expect(wrapper.find('[data-setting="regex.disabled"]').attributes('data-regex-inherit')).toBe(
      'false',
    );

    await checkboxes[2]!.vm.$emit('update:modelValue', false);
    await nextTick();
    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(3, {
        universe_id: 'u1',
        'regex.disabled': ['r-card-res', 'r-profile'],
      }),
    );
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'regex.disabled': ['r-card-res', 'r-profile'] },
      { clear: [], expectedRevision: 2 },
    );

    await clickClear(wrapper, 'regex.disabled');
    expect(wrapper.find('[data-setting="regex.disabled"]').attributes('data-regex-inherit')).toBe(
      'true',
    );
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(4, { universe_id: 'u1' }));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      {},
      { clear: ['regex.disabled'], expectedRevision: 3 },
    );

    // Inherited (no regex.disabled override): disabling a rule creates the array.
    const after = wrapper.findAllComponents(UCheckbox) as any[];
    expect(after.map((box) => box.props('modelValue'))).toEqual([true, true, true]);
    await after[2]!.vm.$emit('update:modelValue', false);
    await nextTick();
    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(5, { universe_id: 'u1', 'regex.disabled': ['r-profile'] }),
    );
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      { 'regex.disabled': ['r-profile'] },
      { clear: [], expectedRevision: 4 },
    );
  });

  it('shows Regex loading skeletons and profile/rule errors with Retry', async () => {
    resetMocks({
      chatSettings: makeSettings(2, { universe_id: 'u1' }),
      regexLoaded: false,
    });
    mocks.settings.ensureRegexLoaded.mockReturnValue(new Promise(() => undefined));
    const loadingWrapper = mountDialog();
    await flushPromises();
    await selectTab(loadingWrapper, 'Regex');
    expect(loadingWrapper.find('[data-regex-loading]').exists()).toBe(true);

    resetMocks({
      chatSettings: makeSettings(2, { universe_id: 'u1' }),
      regexLoaded: false,
      regexError: { message: 'Regex failed', code: 'internal', requestId: 'req-r' },
    });
    mocks.settings.ensureRegexLoaded.mockImplementation(async () => {
      // Error remains until an explicit Retry reloads.
    });
    const wrapper = mountDialog();
    await flushPromises();
    await selectTab(wrapper, 'Regex');
    await flushPromises();

    const alert = wrapper.find('[data-regex-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Regex failed');
    expect(alert.text()).toContain('Request ID: req-r');
    mocks.collections.loadUniverse.mockImplementation(async () => {
      const card = {
        id: 'u1',
        display_name: 'Ember',
        name: 'ember',
        data: {
          regex: {
            request: [{ id: 'r-card', name: 'Card rule', find: 'x', replace: '' }],
          },
        },
      };
      mocks.collections.universes = [card];
      return card;
    });
    const retry = alert.findAll('button').find((button) => button.text() === 'Retry');
    expect(retry).toBeDefined();
    await retry!.trigger('click');
    await flushPromises();

    expect(mocks.settings.loadProfileRegex).toHaveBeenCalledWith(true);
    expect(mocks.collections.loadUniverse).toHaveBeenCalledWith('u1');
    expect(wrapper.find('[data-regex-error]').exists()).toBe(false);
    expect(wrapper.findAll('[data-regex-rule]').map((node) => node.attributes('data-regex-rule'))).toEqual(
      ['r-card'],
    );
  });

  it('renders a read-only connection summary with inherited/override/invalid states and no picker', async () => {
    resetMocks({
      roleDefault: 'conn-1',
      chatSettings: makeSettings(0, {}),
    });
    const wrapper = mountDialog();
    await flushPromises();

    expect(wrapper.text()).toContain(
      'Inherited from profile Normal chat role: "Default chat (model-a)".',
    );
    expect(wrapper.text()).toContain('Change the connection in the chat composer.');
    expect(wrapper.find('[data-connection-summary]').text()).toContain('Default chat');
    const section = wrapper.find('#chat-settings-connection-heading').element.parentElement;
    expect(section?.querySelector('select, [role="combobox"]')).toBeNull();
    expect(wrapper.find('[data-setting="connection_id"]').exists()).toBe(false);

    mocks.chat.settings = makeSettings(1, { connection_id: 'conn-2' });
    await nextTick();
    expect(wrapper.text()).toContain('This chat uses connection "Override chat (model-b)".');
    expect(wrapper.text()).toContain('Override');
    expect(wrapper.find('[data-connection-summary]').text()).toContain('Override chat');

    mocks.chat.settings = makeSettings(2, { connection_id: 'ghost' });
    await nextTick();
    expect(wrapper.text()).toContain('Connection override "ghost" is not available.');
    expect(wrapper.text()).toContain('Change the connection in the chat composer.');

    mocks.chat.settings = makeSettings(3, {});
    mocks.settings.roleDefault = '';
    await nextTick();
    expect(wrapper.text()).toContain('Inherited from profile Normal chat role (not configured).');

    // Popout/non-active chat window: settings come from the chat document.
    mocks.chat.activeChatId = 'another-chat';
    mocks.chats.docs.c1 = makeChatDoc({
      settings: makeSettings(4, { connection_id: 'conn-2' }),
    });
    await nextTick();
    expect(wrapper.text()).toContain('This chat uses connection "Override chat (model-b)".');
  });

  it('adopts clean external updates and holds dirty drafts while advancing known revisions', async () => {
    resetMocks({ settingsValues: { 'context.settings.max_tokens': 512 } });
    const wrapper = mountDialog();
    await flushPromises();

    mocks.chats.docs.c1 = makeChatDoc({
      name: 'Server name',
      revision: 9,
      settings: makeSettings(3, { 'context.settings.max_tokens': 1024 }),
    });
    await nextTick();
    await flushPromises();
    expect((nameInput(wrapper).element as HTMLInputElement).value).toBe('Server name');
    expect(
      (settingInput(wrapper, 'context.settings.max_tokens').element as HTMLInputElement).value,
    ).toBe('1024');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('false');

    await nameInput(wrapper).setValue('Local rename');
    await settingInput(wrapper, 'context.settings.max_tokens').setValue('2048');
    mocks.chats.docs.c1 = makeChatDoc({
      name: 'Server two',
      revision: 12,
      settings: makeSettings(4, { 'context.settings.max_tokens': 4096 }),
    });
    await nextTick();
    await flushPromises();
    expect((nameInput(wrapper).element as HTMLInputElement).value).toBe('Local rename');
    expect(
      (settingInput(wrapper, 'context.settings.max_tokens').element as HTMLInputElement).value,
    ).toBe('2048');
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');

    mocks.chats.update.mockResolvedValueOnce({
      id: 'c1',
      name: 'Local rename',
      revision: 13,
    });
    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(5, { 'context.settings.max_tokens': 2048 }),
    );
    await clickSave(wrapper);
    expect(mocks.chats.update).toHaveBeenCalledWith('c1', 'Local rename', 12);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'context.settings.max_tokens': 2048 },
      { clear: [], expectedRevision: 4 },
    );
  });

  it('shows inline save errors with request ids and clears the shared list error', async () => {
    resetMocks();
    mocks.chats.update.mockImplementation(async () => {
      mocks.chats.error = {
        message: 'Chat rename failed',
        code: 'internal',
        status: 500,
        requestId: 'req-500',
      };
      return null;
    });
    const wrapper = mountDialog();
    await flushPromises();

    await nameInput(wrapper).setValue('Renamed');
    await clickSave(wrapper);

    const alert = wrapper.find('[data-chat-settings-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Chat rename failed');
    expect(alert.text()).toContain('Request ID: req-500');
    expect(alert.findAll('button').some((button) => button.text() === 'Reload')).toBe(false);
    expect(mocks.chats.clearError).toHaveBeenCalledTimes(1);
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('true');
  });

  it('offers Reload on a 409 conflict, reloads chat and settings, and adopts refreshed revisions', async () => {
    resetMocks({ settingsValues: { 'history.main_turns': 4 } });
    mocks.chats.update.mockImplementationOnce(async () => {
      mocks.chats.error = {
        message: 'Chat changed elsewhere',
        code: 'conflict',
        status: 409,
        requestId: 'req-409',
      };
      return null;
    });
    const wrapper = mountDialog();
    await flushPromises();

    await nameInput(wrapper).setValue('My rename');
    await settingInput(wrapper, 'history.main_turns').setValue('6');
    await clickSave(wrapper);

    const alert = wrapper.find('[data-chat-settings-error]');
    expect(alert.text()).toContain('Chat changed elsewhere');
    expect(alert.text()).toContain('Request ID: req-409');
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();
    const reload = alert.findAll('button').find((button) => button.text() === 'Reload');
    expect(reload).toBeDefined();

    mocks.chats.refresh.mockImplementation(async () => {
      const updated = makeChatDoc({
        name: 'Server name',
        revision: 9,
        settings: makeSettings(5, { 'history.main_turns': 3 }),
      });
      mocks.chats.docs.c1 = updated;
      return [updated];
    });
    mocks.chat.resyncChat.mockImplementation(async () => {
      const state = {
        chat: { id: 'c1', name: 'Server name', revision: 9 },
        settings: makeSettings(5, { 'history.main_turns': 3 }),
      };
      mocks.chat.settings = state.settings;
      return state;
    });
    await reload!.trigger('click');
    await flushPromises();

    expect(mocks.chats.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect((nameInput(wrapper).element as HTMLInputElement).value).toBe('Server name');
    expect((settingInput(wrapper, 'history.main_turns').element as HTMLInputElement).value).toBe(
      '3',
    );
    expect(wrapper.find('[data-chat-settings-error]').exists()).toBe(false);
    expect(footerSave(wrapper).attributes('data-dirty')).toBe('false');

    mocks.chats.update.mockResolvedValueOnce({ id: 'c1', name: 'After reload', revision: 10 });
    mocks.chat.updateSettings.mockResolvedValueOnce(
      makeSettings(6, { 'history.main_turns': 4 }),
    );
    await nameInput(wrapper).setValue('After reload');
    await settingInput(wrapper, 'history.main_turns').setValue('4');
    await clickSave(wrapper);
    expect(mocks.chats.update).toHaveBeenLastCalledWith('c1', 'After reload', 9);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      { 'history.main_turns': 4 },
      { clear: [], expectedRevision: 5 },
    );
  });

  it('shows Chat unavailable with Retry for a missing chat and refreshes best-effort', async () => {
    resetMocks({ docs: {} });
    mocks.chats.refresh.mockResolvedValue([]);
    const wrapper = mountDialog({ surfaceId: 'chat.settings', chatId: 'missing' });
    await flushPromises();

    expect(mocks.chats.refresh).toHaveBeenCalledTimes(1);
    const alert = wrapper.find('[data-chat-settings-unavailable]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Chat unavailable');
    const retry = alert.findAll('button').find((button) => button.text() === 'Retry');
    expect(retry).toBeDefined();
    expect(alert.findAll('button').some((button) => button.text() === 'Close')).toBe(false);
    await retry!.trigger('click');
    await flushPromises();
    expect(mocks.chats.refresh).toHaveBeenCalledTimes(2);
  });

  it('shows Chat unavailable when no chat context is provided without body Close chrome', async () => {
    resetMocks();
    const wrapper = mountDialog({ surfaceId: 'chat.settings' });
    await flushPromises();

    expect(mocks.chats.refresh).not.toHaveBeenCalled();
    const alert = wrapper.find('[data-chat-settings-unavailable]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Chat unavailable');
    expect(alert.text()).toContain('No chat is selected');
    expect(alert.findAll('button').some((button) => button.text() === 'Close')).toBe(false);
  });

  it('renders one footer outside the non-scrolling dialog body region', async () => {
    resetMocks();
    const wrapper = mountDialog();
    await flushPromises();

    const body = wrapper.find('[data-chat-settings-body]');
    expect(body.exists()).toBe(true);
    expect(body.find('[data-footer-save]').exists()).toBe(false);
    const footers = wrapper.findAll('[data-chat-settings-footer-target] [data-footer-save]');
    expect(footers).toHaveLength(1);
    const target = wrapper.find('[data-chat-settings-footer-target]').element;
    expect(target?.querySelectorAll('footer[data-container-footer]')).toHaveLength(1);
    expect(wrapper.find('[data-chat-settings-form] footer[data-container-footer]').exists()).toBe(false);
  });

  it('shows a loading skeleton while the chat document is pending', async () => {
    resetMocks({ docs: {} });
    mocks.chats.initialized = false;
    mocks.chats.loading = true;
    const wrapper = mountDialog();
    await flushPromises();

    expect(wrapper.find('[data-chat-settings-loading]').exists()).toBe(true);
    expect(mocks.chats.refresh).not.toHaveBeenCalled();
  });

  it('describes worker/boot errors instead of the literal fallback and forces refresh on Retry while chats.loading is stuck', async () => {
    resetMocks({ docs: {} });
    mocks.chats.initialized = false;
    mocks.chats.loading = true;
    mocks.session.state = 'error';
    mocks.session.statusError = {
      message: 'Sync worker is not responding. Retry to reconnect.',
      code: 'worker_unavailable',
    };
    mocks.chats.refresh.mockResolvedValue([]);
    const wrapper = mountDialog({ surfaceId: 'chat.settings', chatId: 'c1' });
    await flushPromises();

    // Stuck loading must not mask the worker error as a skeleton, and the
    // mount auto-refresh is skipped while loading is true.
    expect(mocks.chats.refresh).not.toHaveBeenCalled();
    expect(wrapper.find('[data-chat-settings-loading]').exists()).toBe(false);
    const alert = wrapper.find('[data-chat-settings-unavailable]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Sync worker is not responding');
    expect(alert.text()).toContain('worker_unavailable');
    expect(alert.text()).not.toContain('Chat #c1 could not be loaded.');

    const retry = alert.findAll('button').find((button) => button.text() === 'Retry');
    expect(retry).toBeDefined();
    await retry!.trigger('click');
    await flushPromises();
    // Forced refresh ignores the stuck loading flag (never a silent no-op).
    expect(mocks.chats.refresh).toHaveBeenCalledTimes(1);
  });
});
