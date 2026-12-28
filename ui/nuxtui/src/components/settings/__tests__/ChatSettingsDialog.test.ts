// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, provide, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import type { SurfaceContext } from '@/surfaces/types';
import { CHAT_SETTING_DEFS, NO_CONNECTION_VALUE } from '../chat-settings-helpers';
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
  const { calculatedBudgetValue } = await import('@/stores/scroll-budget-core');
  // The real one: leaving with unsaved changes is its business.
  const { useDraftsStore } = await import('@/stores/drafts');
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
    textJobs: [] as any[],
    connectionOverrideId: null as string | null,
    normalChatDefaultConnectionId: null as string | null,
    setConnection: vi.fn(async () => true),
    resyncChat: vi.fn(async () => false),
    updateSettings: vi.fn(async () => null as any),
    clearError: vi.fn(() => {
      mocks.chat.error = null;
    }),
  });
  mocks.settings = reactive({
    loaded: true,
    loading: false,
    error: null as any,
    apis: [] as any[],
    connections: [] as any[],
    chatConnections: [] as any[],
    roleDefault: '',
    profileEffective: null as any,
    effectiveValues: {} as Record<string, any>,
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
    apiDisplayName: () => '',
    chatSettingValue: () => undefined,
    useUiStateStore: () => ({
      prefs: { connectionOrder: [], quickListHidden: [], connectionCacheGroups: true },
    }),
    useChatStore: () => mocks.chat,
    useSettingsStore: () => mocks.settings,
    useCollectionsStore: () => mocks.collections,
    useSessionStore: () => mocks.session,
    useBrowserVoicesStore: () => ({ available: false }),
    useSoundStore: () => ({ previewing: null, previewKey: () => '', hasHeard: () => false }),
    calculatedBudgetValue,
    scenarioLabel: (name: string) => name,
    useDraftsStore,
    resolveWorkerBootError,
  };
});

import ChatSettingsDialog from '../ChatSettingsDialog.vue';
import { useDraftsStore } from '@/stores/drafts';

enableAutoUnmount(afterEach);
beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  document.querySelectorAll('[data-chat-settings-footer-target]').forEach((node) => node.remove());
});

const DEFAULT_CONNECTIONS = [
  { id: 'conn-1', name: 'Default chat', model: 'model-a', type: 'chat', context_size: 8192 },
  { id: 'conn-2', name: 'Override chat', model: 'model-b', type: 'chat', context_size: 8192 },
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
  mocks.chat.resyncChat.mockResolvedValue(false);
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
      provide(OVERLAY_DIALOG_FOOTER_KEY, {
        target: footerTarget,
        busy: ref(false),
        unsaved: ref(false),
        close: () => undefined,
      });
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

/** Without a universe card there are no instruction sets to switch. */
const shownDefs = CHAT_SETTING_DEFS.filter((def) => def.key !== 'toggles.instructions');

describe('ChatSettingsDialog', () => {
  it('renders every settings tab, registered fields only, and a clean footer', async () => {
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

    expect(tabLabels(wrapper)).toEqual(['General', 'History', 'Images', 'Speech', 'Regex']);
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

    for (const def of shownDefs) {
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
    expect(wrapper.find('[data-connection-facts]').text()).toContain('model-b');

    const save = footerSave(wrapper);
    expect(save.attributes('data-dirty')).toBe('false');
    expect(save.attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);
    expect(mocks.collections.ensureLoaded).toHaveBeenCalledWith('promptbook');
    expect(mocks.settings.ensureLoaded).toHaveBeenCalled();
    expect(mocks.chats.init).toHaveBeenCalled();
  });

  it('shows label, control, and help per field, and marks only overridden fields', async () => {
    resetMocks({
      settingsValues: {
        'context.settings.max_tokens': 512,
        'actions.toggles.db': true,
      },
    });
    const wrapper = mountDialog();
    await flushPromises();

    for (const def of shownDefs) {
      // The regex tab renders its own rule list; field shells own every other
      // registered setting.
      if (def.key === 'regex.disabled') continue;
      const node = setting(wrapper, def.key);
      expect(node.exists(), `field ${def.key}`).toBe(true);
      const overridden = node.attributes('data-setting-override') === 'true';
      expect(node.find('[data-setting-state]').exists(), `state ${def.key}`).toBe(overridden);
      expect(node.find('[data-setting-clear]').exists(), `clear ${def.key}`).toBe(overridden);
      expect(node.find('[data-slot="label"]').text()).toBe(def.label);
      expect(node.find('[data-slot="help"]').text()).toBe(def.hint);
      const control =
        def.key === 'promptbook.refs'
          ? node.findComponent(USelectMenu)
          : node.find('[data-setting-input]');
      expect(control.exists(), `control ${def.key}`).toBe(true);
    }
  });

  it('wires label and help to the control and drops the marker on clear', async () => {
    resetMocks({
      settingsValues: { 'context.settings.max_tokens': 512 },
    });
    const wrapper = mountDialog();
    await flushPromises();

    const maxTokens = setting(wrapper, 'context.settings.max_tokens');
    const input = maxTokens.find('[data-setting-input]');
    expect(maxTokens.find('[data-setting-state]').text()).toContain('Set for this chat');
    expect(maxTokens.find('[data-setting-clear]').attributes('aria-label')).toBe(
      'Clear Context size for this chat override',
    );
    expect(maxTokens.find('[data-slot="label"]').attributes('for')).toBe(input.attributes('id'));
    expect((input.attributes('aria-describedby') ?? '').split(/\s+/)).toContain(
      maxTokens.find('[data-slot="help"]').attributes('id'),
    );

    expect(maxTokens.find('[data-context-size-note]').text()).toContain('Below 8k is not supported');

    await clickClear(wrapper, 'context.settings.max_tokens');
    expect(maxTokens.attributes('data-setting-override')).toBe('false');
    expect(maxTokens.find('[data-context-size-note]').exists()).toBe(false);
    expect(maxTokens.find('[data-setting-state]').exists()).toBe(false);
    expect(maxTokens.find('[data-setting-input]').attributes('placeholder')).toBe(
      'From the connection',
    );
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

  it('holds the context size to what the model takes, not to the connection size', async () => {
    const key = 'context.settings.max_tokens';
    const connection = { ...DEFAULT_CONNECTIONS[0], model: 'm1', context_size: 8192 };
    const open = async (window: number | undefined, saved: Record<string, unknown>) => {
      resetMocks({
        connections: [{ ...connection, model_context_window: window }],
        roleDefault: connection.id,
        settingsValues: saved,
      });
      const wrapper = mountDialog();
      await flushPromises();
      const input = settingInput(wrapper, key);
      return { wrapper, input, value: () => (input.element as HTMLInputElement).value };
    };

    const known = await open(128000, {});
    await known.input.setValue('64000');
    expect(setting(known.wrapper, key).text()).not.toContain('takes at most');
    await known.input.setValue('200000');
    expect(setting(known.wrapper, key).text()).toContain('m1 takes at most 128,000 tokens');
    await known.input.trigger('change');
    expect(known.value()).toBe('128000');
    await footerSave(known.wrapper).trigger('click');
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { [key]: 128000 },
      { clear: [], expectedRevision: 2 },
    );
    known.wrapper.unmount();

    // Saved for a larger model: shown held down, without an unsaved change.
    const stale = await open(128000, { [key]: 200000 });
    expect(stale.value()).toBe('128000');
    expect(setting(stale.wrapper, key).text()).toContain('takes at most 128,000 tokens');
    expect(footerSave(stale.wrapper).attributes('disabled')).toBeDefined();
    stale.wrapper.unmount();

    const unknown = await open(undefined, {});
    await unknown.input.setValue('900000');
    expect(setting(unknown.wrapper, key).text()).not.toContain('takes at most');
    expect(unknown.value()).toBe('900000');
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

    const alert = wrapper.find('[data-footer-error]');
    expect(alert.text()).toContain('Settings failed');
    expect(alert.text()).toContain('Request ID: req-s');
    expect(wrapper.find('[data-chat-settings-reload]').exists()).toBe(false);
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
    expect(wrapper.find('[data-footer-error]').exists()).toBe(false);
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

    await settingInput(wrapper, 'history.main_turns').setValue('8');
    await settingInput(wrapper, 'image.cfg').setValue('7.5');
    expect(footerSave(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('edits General context limits/toggles, patches typed values, and clears overrides', async () => {
    resetMocks({
      settingsValues: {
        'context.settings.max_tokens': 512,
        'toggles.instructions': { a: true },
        'actions.toggles.db': false,
      },
      promptbookEntries: [{ id: 'p1', name: 'Core', display_name: 'Core' }],
    });
    const wrapper = mountDialog();
    await flushPromises();

    await settingInput(wrapper, 'context.settings.max_tokens').setValue('1024');
    await settingInput(wrapper, 'context.settings.rebuild_turns').setValue('2');
    await (wrapper.findAllComponents(USelectMenu) as any[])
      .find((menu) => menu.vm.$attrs['data-setting-input'] === 'toggles.promptbook')
      .vm.$emit('update:modelValue', ['p1']);
    const toggle = wrapper.findComponent(USwitch) as any;
    expect(toggle.props('modelValue')).toBe(false);
    await toggle.vm.$emit('update:modelValue', true);
    await nextTick();

    const expectedValues: Record<string, unknown> = {
      'context.settings.max_tokens': 1024,
      'context.settings.rebuild_turns': 2,
      'toggles.promptbook': { p1: false },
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
    expect(setting(wrapper, 'actions.toggles.db').text()).toContain('On (default)');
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
    const menu = wrapper
      .findAllComponents(USelectMenu)
      .find((entry) => setting(wrapper, 'promptbook.refs').element.contains(entry.element)) as any;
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

  it('edits Images connection selects, style/numbers, validates cfg, and stores None as empty', async () => {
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

    const selects = (wrapper.find('[data-chat-settings-tab="images"]').findAllComponents(USelectMenu) as any[]).filter(
      (select) => select.props('items').some((item: any) => item.value === NO_CONNECTION_VALUE),
    );
    expect(selects).toHaveLength(2);
    const anySelect = selects[0]!;
    const chatSelect = selects[1]!;
    expect((anySelect.props('items') as any[]).map((item) => item.value)).toEqual([
      NO_CONNECTION_VALUE,
      'conn-1',
      'conn-2',
      'img-1',
    ]);
    expect((chatSelect.props('items') as any[]).map((item) => item.value)).toEqual([
      NO_CONNECTION_VALUE,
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

    await chatSelect.vm.$emit('update:modelValue', NO_CONNECTION_VALUE);
    await nextTick();
    const none = { ...values, 'image.text_connection_id': '' };
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(4, none));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenLastCalledWith(
      { 'image.text_connection_id': '' },
      { clear: [], expectedRevision: 3 },
    );
  });

  it('compares what the chat holds with the current defaults and takes them one by one or all at once', async () => {
    resetMocks({
      settingsValues: {
        'scroll.lore.percent': 15,
        'scroll.recall.max_tokens': 2000,
        'expressions.mode': 'off',
        'image.style': 'ink',
        'history.main_turns': 5,
      },
    });
    mocks.settings.effectiveValues = {
      expressions: { mode: 'keywords' },
      scroll: { lore: { percent: 15 }, recall: { max_tokens: 0 } },
    };
    const wrapper = mountDialog();
    await flushPromises();
    const useDefault = (key: string) => wrapper.find(`[data-setting-default="${key}"]`);
    expect(useDefault('scroll.lore.percent').exists()).toBe(false);
    expect(useDefault('scroll.recall.max_tokens').text()).toBe('Default: 0');
    expect(useDefault('expressions.mode').text()).toBe('Default: Keywords only');
    expect(wrapper.find('[data-setting-clear="expressions.mode"]').exists()).toBe(false);
    expect(wrapper.find('[data-setting-clear="history.main_turns"]').exists()).toBe(true);
    const bar = wrapper.find('[data-chat-settings-defaults]');
    expect(bar.text()).toContain('2 settings differ');

    await settingInput(wrapper, 'scroll.lore.percent').setValue('90');
    expect(setting(wrapper, 'scroll.lore.percent').text()).toContain('must be at most 80');
    await settingInput(wrapper, 'scroll.lore.percent').setValue('15');

    await bar.find('button').trigger('click');
    expect(wrapper.find('[data-chat-settings-defaults]').exists()).toBe(false);
    mocks.chat.updateSettings.mockResolvedValueOnce(makeSettings(3, {}));
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      {},
      { clear: ['scroll.recall.max_tokens', 'expressions.mode'], expectedRevision: 2 },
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

  it('says in an empty field what the chat gets without it, and from where', async () => {
    resetMocks({
      connections: [{ ...DEFAULT_CONNECTIONS[0], context_size: 65536, scroll: {} }],
      roleDefault: 'conn-1',
    });
    mocks.settings.effectiveValues = {
      expressions: { mode: 'keywords' },
      history: { main_turns: 12 },
      scroll: { connection: { budget: { mode: 'advanced', rebuild_turns: 9 } } },
    };
    const wrapper = mountDialog();
    await flushPromises();
    const placeholder = (key: string) => settingInput(wrapper, key).attributes('placeholder');
    expect(wrapper.find('[data-connection-picker]').exists()).toBe(true);
    expect(wrapper.find('[data-connection-facts]').text()).toBe('model-a, 65,536 tokens of context');
    expect(placeholder('context.settings.max_tokens')).toBe('65,536 (from the connection)');
    expect(placeholder('context.settings.rebuild_turns')).toBe('9 (from Settings)');
    expect(setting(wrapper, 'expressions.mode').text()).toContain('Keywords only (default)');
    expect(setting(wrapper, 'actions.toggles.db').text()).toContain('On (default)');
    await selectTab(wrapper, 'History');
    expect(placeholder('history.main_turns')).toBe('12 (from Settings)');
    expect(placeholder('history.older_turns')).toBe('From Settings');

    // Unless the budget is set by hand, the context size decides, the chat's own first.
    mocks.settings.effectiveValues = {};
    await settingInput(wrapper, 'context.settings.max_tokens').setValue('8192');
    expect(placeholder('context.settings.rebuild_turns')).toBe('4 (from the context size)');
  });

  it('asks before unsaved changes are left', async () => {
    resetMocks();
    const drafts = useDraftsStore();
    const wrapper = mountDialog();
    await flushPromises();
    expect(drafts.hasDirty).toBe(false);
    await nameInput(wrapper).setValue('New name');
    expect(drafts.dirtyKeys).toEqual(['chat-settings:c1']);

    // Saving from the question saves the form; a failure keeps the question open.
    const leave = drafts.requestLeave();
    mocks.chats.error = { message: 'No room', code: 'internal' };
    await drafts.guardSave();
    expect(drafts.pendingGuard?.error?.message).toBe('No room');
    mocks.chats.update.mockResolvedValue(makeChatDoc({ name: 'New name', revision: 8 }));
    await drafts.guardSave();
    expect(await leave).toBe(true);
    expect(drafts.hasDirty).toBe(false);
    wrapper.unmount();
    expect(drafts.drafts).toEqual({});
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

    const alert = wrapper.find('[data-footer-error]');
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Chat rename failed');
    expect(alert.text()).toContain('Request ID: req-500');
    expect(wrapper.find('[data-chat-settings-reload]').exists()).toBe(false);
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

    const alert = wrapper.find('[data-footer-error]');
    expect(alert.text()).toContain('Chat changed elsewhere');
    expect(alert.text()).toContain('Request ID: req-409');
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();
    const reload = wrapper.find('[data-chat-settings-reload]');
    expect(reload.exists()).toBe(true);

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
      mocks.chat.settings = makeSettings(5, { 'history.main_turns': 3 });
      return true;
    });
    await reload.trigger('click');
    await flushPromises();

    expect(mocks.chats.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect((nameInput(wrapper).element as HTMLInputElement).value).toBe('Server name');
    expect((settingInput(wrapper, 'history.main_turns').element as HTMLInputElement).value).toBe(
      '3',
    );
    expect(wrapper.find('[data-footer-error]').exists()).toBe(false);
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
