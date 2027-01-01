// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TagFilter from '@/components/library/TagFilter.vue';
import { defineComponent, h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({
  closeOverlay: vi.fn(),
  settings: null as any,
  collections: null as any,
  chats: null as any,
  uiState: null as any,
  library: null as any,
}));

vi.mock('@/surfaces/overlay', () => ({
  closeOverlay: mocks.closeOverlay,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.settings = reactive({
    loaded: true,
    loading: false,
    error: null,
    chatConnections: [
      { id: 'chat-1', name: 'Chatty', model: 'gpt-x', type: 'chat' },
      { id: 'chat-2', name: 'Other', model: '', type: 'chat' },
    ],
    defaultConnectionForRole: (): string => '',
    // The store's rule: the chat default, else the only connection.
    chatConnectionFor: (role: string): string =>
      mocks.settings.defaultConnectionForRole(role) ||
      (mocks.settings.chatConnections.length === 1 ? mocks.settings.chatConnections[0].id : ''),
    effectiveValues: {},
    connectionById: () => null,
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
  });
  mocks.collections = reactive({
    universes: [
      {
        id: 'u1',
        display_name: 'Ember Tavern',
        name: 'ember',
        data: {
          scenarios: [
            {
              name: 'night',
              greetings: ['A quiet evening.', 'A loud evening.'],
            },
            { name: 'night' },
            { name: '' },
          ],
        },
      },
    ],
    promptbookEntries: [{ id: 'pb1', name: 'Core director', display_name: 'Core director' }],
    lorebooks: [{ id: 'lb1', name: 'ember-lore', display_name: 'Ember Lore' }],
    characters: [{ id: 'ch1', name: 'zel', display_name: 'Zel' }],
    loaded: { universes: true, promptbook: true, lorebooks: true, quickReplies: false, characters: true },
    loading: { universes: false, promptbook: false, lorebooks: false, quickReplies: false },
    errors: { universes: null, promptbook: null, lorebooks: null, quickReplies: null },
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    loadUniverse: vi.fn(async () => null),
    favoriteIds: () => new Set(['u2']),
    setFavorite: vi.fn(async () => undefined),
  });
  mocks.chats = reactive({
    error: null,
    create: vi.fn(async () => null),
    clearError: vi.fn(),
  });
  mocks.uiState = reactive({
    hydrated: true,
    prefs: { lastPersonaId: null, tagMenu: { shown: [], hidden: [], hideNew: false, groups: [] } },
    setPref: vi.fn(async () => true),
  });
  mocks.library = reactive({
    error: null,
    conflict: null,
    createCharacter: vi.fn(),
    clearError: vi.fn(),
  });
  return {
    CHAT_CONNECTION_ROLE: 'chat.connection_id',
    useSettingsStore: () => mocks.settings,
    useAvatarsStore: () => ({ urlFor: () => '', coverFor: (id: string, scenario: string) => (scenario === 'night' ? `cover/${id}/night` : '') }),
    useCollectionsStore: () => mocks.collections,
    useChatsStore: () => mocks.chats,
    useUiStateStore: () => mocks.uiState,
    useLibraryStore: () => mocks.library,
    useRetiredTagGroups: () => {},
  };
});

import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import NewChatDialog from '../NewChatDialog.vue';
import { NO_SCENARIO_VALUE } from '../new-chat-helpers';

enableAutoUnmount(afterEach);

// The dialog teleports its action bar into the overlay host footer target;
// this harness provides the controller and a sibling target div inside the
// mounted wrapper so teleported buttons stay queryable through the wrapper.
const DialogHarness = defineComponent({
  name: 'NewChatDialogHarness',
  props: { context: { type: Object, default: undefined } },
  setup(props) {
    const footer = provideOverlayDialogFooter(() => mocks.closeOverlay());
    return () =>
      h('div', [
        h(NewChatDialog, { context: props.context as never }),
        h('div', {
          'data-test-footer-target': '',
          ref: (el: unknown) => {
            footer.target.value = el instanceof HTMLElement ? el : null;
          },
        }),
      ]);
  },
});

function mountDialog(context?: Record<string, string>) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/chat/:id', component: { template: '<div />' } },
    ],
  });
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [router] },
    slots: { default: () => h(DialogHarness, { context }) },
    attachTo: document.body,
  });
  return { app, router };
}

function dialogState(app: ReturnType<typeof mountDialog>['app']): any {
  return (app.findComponent(NewChatDialog).vm as any).$.setupState;
}

describe('NewChatDialog', () => {
  beforeEach(() => {
    mocks.closeOverlay.mockReset();
    mocks.chats.create.mockReset();
    mocks.chats.create.mockResolvedValue(null);
    mocks.chats.clearError.mockClear();
  });

  it('renders fields in spec order, shows the missing role warning, and cancels to close', async () => {
    const { app } = mountDialog();
    await flushPromises();

    // Nothing but the browser until a universe is picked.
    expect(app.findAll('label')).toEqual([]);
    await app.find('[data-universe-card="u1"] button').trigger('click');
    await flushPromises();
    expect(app.find('[data-universe-browser]').exists()).toBe(false);
    const labels = app.findAll('label').map((label) => label.text().replace(/(The universe|No narrator).*/s, ''));
    expect(labels).toEqual([
      'Narrative',
      'Free-form party',
      'Scenario',
      'Your persona',
      'Name',
      'Connection',
      'Promptbook entries',
      'Lorebooks',
      'Your characters',
    ]);

    expect(app.find('[data-new-chat-no-default]').text()).toContain('No default is set.');
    const roleLink = app.find('a[href="/connections/defaults"]');
    expect(roleLink.exists()).toBe(true);
    expect(roleLink.text()).toContain('Choose one');

    const createButton = app.findAll('button').find((button) =>
      button.text().includes('Create chat'),
    );
    expect(createButton?.attributes('disabled')).toBeDefined();
    expect(createButton?.classes()).toContain('touch-target');
    expect(createButton?.attributes('form')).toBe('new-chat-form');
    expect(app.find('form#new-chat-form[data-new-chat-form]').exists()).toBe(true);
    expect(app.find('[data-new-chat-footer]').exists()).toBe(true);

    const cancelButton = app.findAll('button').find((button) => button.text() === 'Cancel');
    expect(cancelButton).toBeDefined();
    expect(cancelButton?.classes()).toContain('touch-target');
    await cancelButton!.trigger('click');
    expect(mocks.closeOverlay).toHaveBeenCalledTimes(1);
  });

  it('warns when no chat connection exists and links to configure connections', async () => {
    const original = [...mocks.settings.chatConnections];
    const previousDefault = mocks.settings.defaultConnectionForRole;
    mocks.settings.chatConnections = [];
    mocks.settings.defaultConnectionForRole = () => '';
    try {
      const { app } = mountDialog();
      await flushPromises();
      expect(app.text()).toContain('Pick a universe to start.');
      dialogState(app).pickUniverse('u1');
      await flushPromises();

      expect(app.text()).toContain('No chat connection is configured.');
      const link = app.find('a[href="/connections/connections"]');
      expect(link.exists()).toBe(true);
      expect(link.text()).toContain('Configure connections');
    } finally {
      mocks.settings.chatConnections = [...original];
      mocks.settings.defaultConnectionForRole = previousDefault;
    }
  });

  it('navigates before closing the overlay on create success', async () => {
    const { app, router } = mountDialog();
    await flushPromises();
    const state = dialogState(app);
    state.selectedUniverseId = 'u1';
    state.selectedConnectionId = 'chat-1';
    await nextTick();
    mocks.chats.create.mockResolvedValueOnce({ id: 'new-1', name: 'Untitled chat' });

    let resolvePush!: () => void;
    const pushSpy = vi.spyOn(router, 'push').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePush = () => resolve();
        }),
    );

    const submitPromise = state.submit();
    await Promise.resolve();
    await Promise.resolve();
    await nextTick();
    expect(pushSpy).toHaveBeenCalledWith('/chat/new-1');
    expect(mocks.closeOverlay).not.toHaveBeenCalled();

    resolvePush();
    await submitPromise;
    expect(mocks.closeOverlay).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open with an inline error when navigation fails', async () => {
    const { app, router } = mountDialog();
    await flushPromises();
    const state = dialogState(app);
    state.selectedUniverseId = 'u1';
    state.selectedConnectionId = 'chat-1';
    await nextTick();
    mocks.chats.create.mockResolvedValueOnce({ id: 'new-2', name: 'Untitled chat' });
    vi.spyOn(router, 'push').mockRejectedValueOnce(new Error('navigation failed'));

    await state.submit();
    await flushPromises();
    expect(mocks.closeOverlay).not.toHaveBeenCalled();
    expect(state.createError).toBe('Chat created, but opening it failed.');
    expect(state.creating).toBe(false);
    expect(app.text()).toContain('Chat created, but opening it failed.');
  });

  it('starts with the universe it was opened for', async () => {
    const { app } = mountDialog({ surfaceId: 'chats.new', entityKind: 'universe', entityId: 'u1' });
    await flushPromises();
    expect(app.find('[data-new-chat-universe]').text()).toContain('Ember Tavern');
    expect(app.find('[data-universe-browser]').exists()).toBe(false);
  });

  it('preselects the first scenario, shows its note and full greeting, and keeps an explicit none', async () => {
    const long = `${'A long opening line. '.repeat(10)}The very end.`;
    const card = mocks.collections.universes[0];
    const original = card.data;
    card.data = {
      scenarios: [{ name: 'night', note: 'Set after dark.', greetings: [long, 'Short.'] }],
    };
    try {
      const { app } = mountDialog();
      await flushPromises();
      const state = dialogState(app);
      state.selectedUniverseId = 'u1';
      await flushPromises();
      expect(state.scenarioValue).toBe('night');
      expect(app.find('[data-new-chat-scenario-note]').text()).toBe('Set after dark.');
      expect(app.find('[data-scenario-cover] img').attributes('src')).toBe('cover/u1/night');
      expect(app.find('[data-greeting-text] [data-markdown-prose]').text()).toBe(long);
      await app.find('[data-greeting-line="1"]').trigger('click');
      await flushPromises();
      expect(app.find('[data-greeting-text] [data-markdown-prose]').text()).toBe('Short.');

      state.pickScenario(NO_SCENARIO_VALUE);
      await nextTick();
      expect(app.find('[data-scenario-cover]').exists()).toBe(false);
      card.data = { scenarios: [...card.data.scenarios, { name: 'day' }] };
      await flushPromises();
      expect(state.scenarioValue).toBe(NO_SCENARIO_VALUE);
      expect(app.find('[data-new-chat-greeting]').exists()).toBe(false);
    } finally {
      card.data = original;
    }
  });

  it('preselects once card data that loads after the selection arrives', async () => {
    const card = mocks.collections.universes[0];
    const original = card.data;
    card.data = null;
    try {
      const { app } = mountDialog();
      await flushPromises();
      const state = dialogState(app);
      state.selectedUniverseId = 'u1';
      await flushPromises();
      expect(state.scenarioValue).toBe(NO_SCENARIO_VALUE);
      card.data = original;
      await flushPromises();
      expect(state.scenarioValue).toBe('night');
    } finally {
      card.data = original;
    }
  });

  it('offers the lorebook and characters of the universe, off or on as the card says', async () => {
    const card = mocks.collections.universes[0];
    const original = card.data;
    const person = (key: string, name: string) => ({
      key,
      name,
      data: { description: { description: `About ${name}` } },
    });
    card.data = {
      lorebook: [{ key: 'inn', position: 0, spec: {} }],
      characters: [person('mara', 'Mara'), person('dorn', 'Dorn')],
    };
    try {
      const { app } = mountDialog();
      await flushPromises();
      expect(app.find('[data-new-chat-universe-parts]').exists()).toBe(false);
      const state = dialogState(app);
      state.selectedUniverseId = 'u1';
      state.selectedConnectionId = 'chat-1';
      state.selectedCharacterIds = ['ch1'];
      await flushPromises();
      const count = () => app.find('[data-new-chat-universe-characters-toggle]').text();
      expect(count()).toBe('Choose characters: 0 of 2 picked');
      expect(state.universeLorebook).toBe(true);

      await app.find('[data-new-chat-universe-characters-all]').trigger('click');
      expect(count()).toBe('Choose characters: 2 of 2 picked');
      await app.find('[data-new-chat-universe-character="mara"]').trigger('click');
      expect(count()).toBe('Choose characters: 1 of 2 picked');
      await app.find('[data-new-chat-universe-lorebook]').trigger('click');
      await state.submit();
      expect(mocks.chats.create).toHaveBeenCalledWith(
        expect.objectContaining({
          party_character_ids: ['ch1'],
          universe_characters: ['dorn'],
          universe_lorebook: false,
        }),
      );

      card.data = { ...card.data, lorebook_default_off: true, characters_default_on: true };
      await flushPromises();
      expect(state.universeLorebook).toBe(false);
      expect(count()).toBe('Choose characters: 2 of 2 picked');
    } finally {
      card.data = original;
    }
  });

  it('sends the switches of entries and optional instructions that differ from the cards', async () => {
    const card = mocks.collections.universes[0];
    const original = card.data;
    const set = (name: string, more = {}) => ({ name, instructions: `About ${name}`, ...more });
    card.data = {
      lorebook: [{ key: 'inn', position: 0, spec: { description: 'An inn.' } }],
      instructions: [set('rules', { required: true, default_toggle: true }), set('weather'), set('style', { default_toggle: true })],
      characters: [{ key: 'mara', name: 'Mara', data: { instructions: [set('speech', { default_toggle: true })] } }],
    };
    try {
      const { app } = mountDialog();
      await flushPromises();
      const state = dialogState(app);
      state.pickUniverse('u1');
      state.selectedConnectionId = 'chat-1';
      await flushPromises();
      const title = () => app.find('[data-instruction-switches-toggle]').text();
      expect(title()).toBe('Optional instructions: 1 of 2 on');
      state.universeCharacters = ['mara'];
      await flushPromises();
      expect(title()).toBe('Optional instructions: 2 of 3 on');
      await app.find('[data-instruction-switches-toggle]').trigger('click');
      const row = (name: string) => app.find(`[data-instruction-switch="${name}"]`);
      expect(row('rules').exists()).toBe(false);
      for (const name of ['weather', 'style', 'universe:mara/speech']) await row(name).find('[data-reading-switch]').trigger('click');
      expect(title()).toBe('Optional instructions: 1 of 3 on');

      state.entrySwitches = { universe: { 'card:inn': false }, lb1: { 'book:e1': false } };
      await state.submit();
      const sent = () => mocks.chats.create.mock.lastCall![0].settings;
      // The library lorebook is not part of this chat.
      expect(sent()).toEqual({
        'toggles.lore_entries': { 'card:inn': false },
        'toggles.instructions': { weather: true, style: false, 'universe:mara/speech': false },
      });
      state.selectedLorebookRefs = ['lb1'];
      state.universeCharacters = [];
      await flushPromises();
      await state.submit();
      expect(sent()).toEqual({
        'toggles.lore_entries': { 'card:inn': false, 'book:e1': false },
        'toggles.instructions': { weather: true, style: false },
      });
      state.selectedUniverseId = '';
      await flushPromises();
      expect(state.entrySwitches).toEqual({ lb1: { 'book:e1': false } });
      expect(state.instructionSwitches).toEqual({});
    } finally {
      card.data = original;
    }
  });

  it('leaves the turns of the world to the profile until they are changed, and only for a free-form party', async () => {
    mocks.chats.create.mockResolvedValue({ id: 'c1' });
    mocks.settings.effectiveValues = { party: { chat: { world: true, world_triggers: ['turn:party:2'] } } };
    try {
      const sent = async (type: string, change: boolean) => {
        const { app } = mountDialog();
        await flushPromises();
        const state = dialogState(app);
        state.pickUniverse('u1');
        state.selectedConnectionId = 'chat-1';
        state.chatType = type;
        await flushPromises();
        expect(app.find('[data-party-world]').exists()).toBe(type === 'party');
        if (change) await app.find('[data-party-world-on]').trigger('click');
        await state.submit();
        return mocks.chats.create.mock.lastCall![0].settings;
      };
      expect(await sent('story', false)).toBeUndefined();
      expect(await sent('party', false)).toBeUndefined();
      expect(await sent('party', true)).toEqual({ 'party.chat.world': false, 'party.chat.world_triggers': ['turn:party:2'] });
    } finally {
      mocks.settings.effectiveValues = {};
    }
  });

  it('starts with the profile persona, else the last one used, and sends what is shown', async () => {
    mocks.uiState.prefs.lastPersonaId = 'ch1';
    mocks.chats.create.mockResolvedValue({ id: 'c1' });
    try {
      const { app } = mountDialog();
      await flushPromises();
      const state = dialogState(app);
      expect(state.personaId).toBe('ch1');
      mocks.settings.effectiveValues = { party: { user_character_id: 'ch2' } };
      mocks.collections.characters = [{ id: 'ch1', name: 'zel' }, { id: 'ch2', name: 'Ann', persona: true }];
      await flushPromises();
      expect(state.personaId).toBe('ch2');
      expect(state.characterOptions.map((option: any) => option.value)).toEqual(['ch1']);

      state.pickUniverse('u1');
      state.pickedPersona = '';
      state.selectedConnectionId = 'chat-1';
      state.selectedCharacterIds = ['ch1'];
      await flushPromises();
      await state.submit();
      expect(mocks.chats.create).toHaveBeenCalledWith(
        expect.objectContaining({ user_character_id: '', party_character_ids: ['ch1'] }),
      );
      expect(mocks.uiState.setPref).toHaveBeenCalledWith('lastPersonaId', '');
    } finally {
      mocks.uiState.prefs.lastPersonaId = null;
      mocks.settings.effectiveValues = {};
      mocks.collections.characters = [{ id: 'ch1', name: 'zel', display_name: 'Zel' }];
    }
  });

  it('makes a persona on the spot and picks it', async () => {
    mocks.library.createCharacter.mockResolvedValue({ id: 'ch9', name: 'Ivy' });
    const { app } = mountDialog({ surfaceId: 'chats.new', entityKind: 'universe', entityId: 'u1' });
    await flushPromises();
    await app.find('[data-new-chat-persona-create]').trigger('click');
    await flushPromises();
    const field = (hook: string) => document.body.querySelector<HTMLInputElement>(`[${hook}]`)!;
    for (const [hook, text] of [
      ['data-library-create-name', 'Ivy'],
      ['data-library-create-description', 'A sailor.'],
    ] as const) {
      field(hook).value = text;
      field(hook).dispatchEvent(new Event('input', { bubbles: true }));
    }
    field('data-library-create-submit').click();
    await flushPromises();
    expect(mocks.library.createCharacter).toHaveBeenCalledWith({
      name: 'Ivy',
      persona: true,
      data: { description: { description: 'A sailor.' } },
    });
    expect(dialogState(app).personaId).toBe('ch9');
  });

  it('finds a universe by tags, favorites and keyboard, and keeps the form when changing it', async () => {
    const original = mocks.collections.universes;
    const card = (id: string, name: string, tags: string[]) => ({ id, name, display_name: name, tags, data: { scenarios: [] } });
    mocks.collections.universes = [
      card('u1', 'Ash', ['dark', 'city']),
      card('u2', 'Birch', ['dark']),
      card('u3', 'Cedar', ['calm']),
    ];
    try {
      const { app } = mountDialog();
      await flushPromises();
      const ids = () => app.findAll('[data-universe-card]').map((el) => el.attributes('data-universe-card'));
      expect(ids()).toEqual(['u2', 'u1', 'u3']); // u2 is a favorite
      const pick = async (tags: string[]) => {
        app.findComponent(TagFilter).vm.$emit('update:modelValue', tags);
        await nextTick();
      };
      await pick(['dark']);
      expect(ids()).toEqual(['u2', 'u1']);
      await pick(['dark', 'city']);
      expect(ids()).toEqual(['u1']);
      await pick(['dark']);
      const input = app.find('input[type="search"]');
      await input.trigger('keydown', { key: 'ArrowDown' });
      await input.trigger('keydown', { key: 'Enter' });
      await flushPromises();
      const state = dialogState(app);
      expect(state.selectedUniverseId).toBe('u1');

      state.chatName = 'Mine';
      state.selectedConnectionId = 'chat-1';
      await app.find('[data-new-chat-universe-change]').trigger('click');
      expect(state.canCreate).toBe(false);
      await app.find('[data-universe-card="u3"] button').trigger('click');
      await flushPromises();
      expect([state.selectedUniverseId, state.chatName, state.selectedConnectionId, state.canCreate]).toEqual(['u3', 'Mine', 'chat-1', true]);
    } finally {
      mocks.collections.universes = original;
    }
  });

  it('takes the style from the tags of the universe until one is picked by hand', async () => {
    const original = mocks.collections.universes;
    const card = (id: string, tags: string[]) => ({ id, name: id, display_name: id, tags, data: { scenarios: [] } });
    mocks.collections.universes = [
      card('party', ['free-form party']),
      card('story', ['narrative']),
      card('both', ['Narrative', 'Free-form party']),
      card('both-party', ['Free-form party', 'calm', 'Narrative']),
      card('none', ['calm']),
    ];
    try {
      const { app } = mountDialog();
      await flushPromises();
      expect(app.find('[data-new-chat-type]').exists()).toBe(false);
      const state = dialogState(app);
      const pick = async (id: string): Promise<[string, string]> => {
        const change = app.find('[data-new-chat-universe-change]');
        if (change.exists()) await change.trigger('click');
        await app.find(`[data-universe-card="${id}"] button`).trigger('click');
        await flushPromises();
        const note = app.find('[data-new-chat-style-note]');
        return [state.chatType, note.exists() ? note.text() : ''];
      };
      const tagged = 'Selected because this universe is tagged for it.';
      const both = (style: string) => `This universe suits both styles and leans to ${style}.`;
      expect(await pick('party')).toEqual(['party', tagged]);
      expect(await pick('none')).toEqual(['story', '']);
      expect(await pick('story')).toEqual(['story', tagged]);
      expect(await pick('both')).toEqual(['story', both('Narrative')]);
      expect(await pick('both-party')).toEqual(['party', both('Free-form party')]);

      mocks.settings.effectiveValues = { chat: { new_type: 'party' } };
      expect(await pick('story')).toEqual(['party', '']);
      mocks.settings.effectiveValues = { chat: { new_type: 'story' } };
      expect(await pick('party')).toEqual(['story', '']);
      expect(await pick('both-party')).toEqual(['story', both('Free-form party')]);

      // Pressing the style that is already on counts as picking it.
      mocks.settings.effectiveValues = { chat: { new_type: 'auto' } };
      await pick('none');
      await app.find('[data-new-chat-type] button[role="radio"]').trigger('click');
      expect(await pick('party')).toEqual(['story', '']);
    } finally {
      mocks.collections.universes = original;
      mocks.settings.effectiveValues = {};
    }
  });

  it('lists greetings by their opening words with the persona filled in, and names an empty one', async () => {
    const card = mocks.collections.universes[0];
    const original = card.data;
    card.data = { scenarios: [{ name: 'night', greetings: ['', '**Hello** {{user}}.\n\nMore text.'] }] };
    try {
      const { app } = mountDialog();
      await flushPromises();
      const state = dialogState(app);
      state.pickedPersona = 'ch1';
      state.pickUniverse('u1');
      await flushPromises();
      expect(app.findAll('[data-greeting-line]').map((line) => line.text())).toEqual(['Empty', 'Hello Zel.']);
      expect(app.find('[data-greeting-empty]').text()).toBe('This greeting is empty.');
      await app.find('[data-greeting-line="1"]').trigger('click');
      expect(state.greetingIndex).toBe(1);
    } finally {
      card.data = original;
    }
  });
});
