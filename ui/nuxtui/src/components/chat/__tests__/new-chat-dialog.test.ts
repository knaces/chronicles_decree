// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({
  closeOverlay: vi.fn(),
  settings: null as any,
  collections: null as any,
  chats: null as any,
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
  });
  mocks.chats = reactive({
    error: null,
    create: vi.fn(async () => null),
    clearError: vi.fn(),
  });
  return {
    CHAT_CONNECTION_ROLE: 'chat.connection_id',
    useSettingsStore: () => mocks.settings,
    useCollectionsStore: () => mocks.collections,
    useChatsStore: () => mocks.chats,
  };
});

import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import NewChatDialog from '../NewChatDialog.vue';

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

    const labels = app.findAll('label').map((label) => label.text());
    expect(labels).toEqual([
      'Universe',
      'Scenario',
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

      expect(app.text()).toContain('No chat connection is configured.');
      const link = app.find('a[href="/connections/connections"]');
      expect(link.exists()).toBe(true);
      expect(link.text()).toContain('Configure connections');
      expect(app.text()).toContain('Select a universe to start.');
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
    expect(app.text()).toContain('Ember Tavern');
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
      expect(app.find('[data-new-chat-greeting]').text()).toBe(long);
      await app.find('button[aria-label="Next greeting"]').trigger('click');
      await flushPromises();
      expect(app.find('[data-new-chat-greeting]').text()).toBe('Short.');

      state.pickScenario('__no_scenario__');
      await nextTick();
      card.data = { scenarios: [...card.data.scenarios, { name: 'day' }] };
      await flushPromises();
      expect(state.scenarioValue).toBe('__no_scenario__');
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
      expect(state.scenarioValue).toBe('__no_scenario__');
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
      data: { description: { description: `About ${name}` }, notes: { description: '' } },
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
});
