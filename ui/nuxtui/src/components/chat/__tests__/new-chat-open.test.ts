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
    useAvatarsStore: () => ({ urlFor: () => '', coverFor: () => '' }),
    useCollectionsStore: () => mocks.collections,
    useChatsStore: () => mocks.chats,
    useUiStateStore: () => mocks.uiState,
    useLibraryStore: () => mocks.library,
    useRetiredTagGroups: () => {},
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

describe('New chat: opening the created chat', () => {
  it('a second press while the page change is held does not create a second chat', async () => {
    mocks.chats.create.mockResolvedValue({ id: 'c9' });
    const { app, router } = mountDialog();
    await flushPromises();
    const release: Array<(ok: boolean) => void> = [];
    router.beforeEach((to) => (to.path.startsWith('/chat/') ? new Promise<boolean>((r) => release.push(r)) : true));
    const state = dialogState(app);
    state.selectedUniverseId = 'u1';
    state.selectedConnectionId = 'chat-1';
    await nextTick();
    void state.submit();
    await flushPromises();
    expect(release).toHaveLength(1);
    expect(mocks.closeOverlay).not.toHaveBeenCalled();
    void state.submit();
    await flushPromises();
    release.forEach((r) => r(true));
    await flushPromises();
    expect(mocks.chats.create).toHaveBeenCalledTimes(1);
  });

  it('says the chat was made when the page change is refused', async () => {
    mocks.chats.create.mockResolvedValue({ id: 'c9' });
    const { app, router } = mountDialog();
    await flushPromises();
    router.beforeEach((to) => !to.path.startsWith('/chat/'));
    const state = dialogState(app);
    state.selectedUniverseId = 'u1';
    state.selectedConnectionId = 'chat-1';
    await nextTick();
    mocks.closeOverlay.mockClear();
    mocks.chats.create.mockClear();
    await state.submit();
    expect(mocks.closeOverlay).not.toHaveBeenCalled();
    expect(state.createError).toBe('Chat created, but opening it failed.');
    // The next press opens that chat instead of making another.
    await state.submit();
    expect(mocks.chats.create).toHaveBeenCalledTimes(1);
  });
});
