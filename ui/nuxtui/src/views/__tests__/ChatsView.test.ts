// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import LibraryCreateDialog from '@/components/library/LibraryCreateDialog.vue';
import type { Chat } from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  chats: null as any,
  session: null as any,
  settings: null as any,
  collections: null as any,
  connections: null as any,
  push: vi.fn(async () => undefined),
  narrow: false,
  health: null as any,
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/', query: {}, params: {} }),
  useRouter: () => ({ currentRoute: { value: { path: '/', query: {}, params: {} } }, push: mocks.push, replace: vi.fn(async () => undefined) }),
}));

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { ref } = await import('vue');
  return { ...actual, useMediaQuery: () => ref(mocks.narrow) };
});

vi.mock('@/components/library/LibraryCreateDialog.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'LibraryCreateDialog',
      props: { kind: String, open: Boolean },
      setup: () => () => h('div'),
    }),
  };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const { resolveWorkerBootError } = await import('@/stores/helpers');
  const listCore = await import('@/stores/chat-list-core');
  const chats = reactive({
    chats: [] as Chat[],
    loading: false,
    initialized: true,
    error: null as any,
    lastChatId: '',
    pinned: new Set<string>(),
    get listItems(): ReturnType<typeof listCore.chatListItem>[] {
      return chats.chats.map((entry) => listCore.chatListItem(entry, new Map(), chats.pinned));
    },
    setPinned: vi.fn(async () => true),
    recordLastChat: vi.fn(),
    remove: vi.fn(async () => true),
    refresh: vi.fn(async () => undefined),
    clearError: vi.fn(),
    exportArchive: vi.fn(),
    init: vi.fn(),
  });
  const session = reactive({
    state: 'authenticated',
    statusError: null as any,
    error: null as any,
    bootFailure: null as any,
    workerError: null as any,
  });
  mocks.chats = chats;
  mocks.session = session;
  mocks.settings = reactive({ chatConnections: [] as unknown[], ensureLoaded: vi.fn() });
  mocks.collections = reactive({ universes: [] as unknown[], ensureLoaded: vi.fn() });
  mocks.connections = reactive({ selection: null as unknown, selectCreated: vi.fn() });
  mocks.health = reactive({ connection: 'ok' });
  return {
    useHealthStore: () => mocks.health,
    useAvatarsStore: () => ({ urlFor: () => undefined }),
    useChatsStore: () => chats,
    useSessionStore: () => session,
    useSettingsStore: () => mocks.settings,
    useCollectionsStore: () => mocks.collections,
    useConnectionsStore: () => mocks.connections,
    useStarterStore: () => ({ start: vi.fn() }),
    resolveWorkerBootError,
    ...listCore,
  };
});

import ChatsView from '@/views/ChatsView.vue';
import { closeOverlay, overlayState } from '@/surfaces/overlay';

enableAutoUnmount(afterEach);

const UPDATED_AT = 1_700_000_000_000;

function chat(id: string, name: string, updatedAt = UPDATED_AT): Chat {
  return {
    id,
    name,
    created_at: updatedAt - 1000,
    updated_at: updatedAt,
    revision: 1, active_at: updatedAt, preview: {},
  };
}

function mountView() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ChatsView) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '';
  closeOverlay();
  mocks.narrow = false;
  mocks.push.mockReset();
  mocks.push.mockResolvedValue(undefined);
  mocks.chats.chats = [chat('c1', 'Alpha Story'), chat('c2', 'Beta Story', UPDATED_AT + 1000)];
  mocks.chats.loading = false;
  mocks.chats.initialized = true;
  mocks.chats.error = null;
  mocks.chats.recordLastChat.mockReset();
  mocks.chats.init.mockReset();
  mocks.chats.refresh.mockReset();
  mocks.session.state = 'authenticated';
  mocks.session.statusError = null;
  mocks.session.error = null;
  mocks.session.bootFailure = null;
  mocks.session.workerError = null;
});

afterEach(() => {
  closeOverlay();
  vi.restoreAllMocks();
});

describe('ChatsView actions', () => {
  it('opens the new chat dialog through the shared openNewChat opener', async () => {
    const app = mountView();
    await settle();
    expect(app.findAll('h1').map((heading) => heading.text())).toEqual(['Chats']);
    expect(app.text()).toContain('2 chats');
    const buttons = app.findAll('button').filter((entry) => entry.text().includes('New chat'));
    expect(buttons).toHaveLength(1);
    expect(app.find('[data-chats-body]').findAll('button').some((entry) => entry.text().includes('New chat'))).toBe(false);
    await buttons[0]!.trigger('click');
    await settle();
    expect(overlayState.value).toEqual({
      surfaceId: 'chats.new',
      context: { surfaceId: 'chats.new' },
    });
    app.unmount();
  });
});

describe('ChatsView with a chat the server cannot open', () => {
  it('marks it, keeps Delete, and offers another chat to resume', async () => {
    mocks.chats.chats = [chat('c1', 'Alpha Story'), { ...chat('c2', 'Beta Story', UPDATED_AT + 1000), unreadable: 'older' }];
    const app = mountView();
    await settle();
    expect(app.find('[data-chat-resume]').attributes('data-chat-id')).toBe('c1');
    const marks = app.findAll('[data-chat-unreadable]');
    expect(marks.map((mark) => mark.text())).toEqual(['Made with an older version, cannot be opened']);
    await app.find('[data-chats-list] [aria-label="Actions for Beta Story"]').trigger('click');
    await settle();
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim());
    expect(items).toEqual(['Rename', 'Delete']);
    app.unmount();
  });
});

describe('ChatsView first run', () => {
  it('guides setup step by step and enables Start chat once both parts exist', async () => {
    mocks.chats.chats = [];
    const app = mountView();
    await settle();
    const start = () => app.find('[data-first-run-chat]');
    expect(start().attributes('disabled')).toBeDefined();

    await app.find('[data-first-run-connection]').trigger('click');
    await settle();
    expect(mocks.push).toHaveBeenCalledWith('/connections/connections');
    expect(mocks.connections.selectCreated).toHaveBeenCalledWith('connection');
    await app.find('[data-first-run-import]').trigger('click');
    expect(overlayState.value?.surfaceId).toBe('library.import');
    closeOverlay();
    for (const flow of ['sillytavern', 'templates'] as const) {
      await app.find(`[data-first-run-${flow}]`).trigger('click');
      expect(overlayState.value?.context?.extra?.flow).toBe(flow);
      closeOverlay();
    }
    await app.find('[data-first-run-universe]').trigger('click');
    await settle();
    expect(app.findComponent(LibraryCreateDialog).props()).toMatchObject({
      kind: 'universes',
      open: true,
    });

    mocks.settings.chatConnections = [{ id: 'conn1' }];
    mocks.collections.universes = [{ id: 'u1' }];
    await settle();
    expect(app.findAll('[data-first-run-step][data-done="true"]')).toHaveLength(2);
    await start().trigger('click');
    expect(overlayState.value?.surfaceId).toBe('chats.new');
  });
});

describe('ChatsView row menu', () => {
  async function pick(app: ReturnType<typeof mountView>, label: string): Promise<void> {
    await app.find('[aria-label="Actions for Alpha Story"]').trigger('click');
    await settle();
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (node) => node.textContent?.includes(label),
    );
    item!.click();
    await settle();
  }

  it('renames a chat from its current name', async () => {
    const app = mountView();
    await settle();
    await pick(app, 'Rename');
    expect(document.body.querySelector<HTMLInputElement>('[data-chat-rename-input]')?.value).toBe(
      'Alpha Story',
    );
  });

  it('says why an export failed', async () => {
    mocks.chats.exportArchive.mockImplementation(async () => {
      mocks.chats.error = { message: 'disk full' };
      return null;
    });
    mocks.chats.clearError.mockImplementation(() => (mocks.chats.error = null));
    const app = mountView();
    await settle();
    await pick(app, 'Export');
    document.body.querySelector<HTMLElement>('[data-chat-export-music]')!.click();
    await nextTick();
    document.body.querySelector<HTMLElement>('[data-confirm-dialog-confirm]')!.click();
    await settle();
    expect(mocks.chats.exportArchive).toHaveBeenCalledWith('c1', { pictures: true, music: false });
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('disk full');
    expect(app.find('[data-chats-error]').exists()).toBe(false);
  });
});

describe('ChatsView cards', () => {
  it('shows one card per chat, opens it from the card, and never shows record ids', async () => {
    const app = mountView();
    await settle();

    expect(app.find('[data-view="chats"]').exists()).toBe(true);
    const search = app.find('[data-chats-toolbar] input[aria-label="Search chats"]');
    expect(search.classes()).toContain('touch-target');
    expect(app.find('[data-chats-toolbar] [aria-label="Sort chats"]').exists()).toBe(true);

    const card = app.find('[data-chat-card][data-chat-id="c1"]:not([data-chat-resume])');
    expect(card.text()).toContain('Alpha Story');
    expect(card.find('time').text()).not.toBe('');
    expect(card.text()).not.toContain('c1');
    expect(card.find('button[aria-label="Actions for Alpha Story"]').classes()).toContain(
      'touch-target',
    );

    await app.find('[data-chat-card][data-chat-id="c2"] h3 button').trigger('click');
    await settle();
    expect(mocks.chats.recordLastChat).toHaveBeenCalledWith('c2');
    expect(mocks.push).toHaveBeenCalledWith('/chat/c2');
  });

  it('pins a chat from its card', async () => {
    const app = mountView();
    await settle();
    await app.find('[data-chat-pin][aria-label="Pin Alpha Story"]').trigger('click');
    expect(mocks.chats.setPinned).toHaveBeenCalledWith('c1', true);
    const menuOf = (card: string) =>
      app.find(card).findComponent({ name: 'DropdownMenu' }).props('items').map((entry: { label?: string }) => entry.label);
    expect(menuOf('[data-chat-card]:not([data-chat-resume])')).toEqual(['Rename', 'Export', undefined, 'Delete']);
    expect(menuOf('[data-chat-resume]')).toContain('Pin to the top');
  });

  it('renders responsive skeleton hooks for loading state', async () => {
    mocks.narrow = true;
    mocks.chats.chats = [];
    mocks.chats.loading = true;
    const app = mountView();
    await settle();

    const loading = app.find('[data-chats-loading]');
    expect(loading.exists()).toBe(true);
    expect(loading.attributes('role')).toBe('status');
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(loading.attributes('aria-live')).toBe('polite');
    expect(loading.attributes('aria-label')).toBe('Loading chats');
    expect(loading.text()).toContain('Loading chats...');
    const rows = loading.findAll(':scope > div');
    expect(rows).toHaveLength(4);
    expect(rows[0]!.classes()).toContain('min-w-0');
    expect(rows[0]!.find('[class*="flex-1"]').classes()).toContain('min-w-0');
    expect(rows[0]!.find('[class*="w-11"]').classes()).toContain('shrink-0');
    const skeletonUpdated = app.find('[data-chats-skeleton-updated]');
    expect(skeletonUpdated.classes()).toContain('hidden');
    expect(skeletonUpdated.classes()).toContain('md:block');
  });

  it('leaves a lost connection to the bar above the page while chats are listed', async () => {
    mocks.chats.chats = [{ id: 'c1', title: 'Alpha', universe_name: 'World' }];
    mocks.chats.error = { message: 'Network error', code: 'network' };
    mocks.health.connection = 'lost';
    const app = mountView();
    await settle();
    expect(app.find('[data-chats-error]').exists()).toBe(false);
    mocks.health.connection = 'ok';
    await settle();
    expect(app.find('[data-chats-error]').exists()).toBe(true);
    mocks.chats.error = null;
  });

  it('turns a worker/boot error into an inline error with Retry instead of an infinite loading skeleton', async () => {
    mocks.chats.chats = [];
    mocks.chats.loading = true;
    mocks.chats.initialized = false;
    mocks.session.state = 'error';
    mocks.session.statusError = {
      message: 'Sync worker boot timed out',
      code: 'boot_timeout',
    };
    const app = mountView();
    await settle();

    expect(app.find('[data-chats-loading]').exists()).toBe(false);
    const alert = app.find('[data-chats-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Sync worker boot timed out');
    expect(alert.text()).toContain('Code: boot_timeout');
    const retry = alert.findAll('button').find((button) => button.text().includes('Retry'));
    expect(retry).toBeDefined();
    await retry!.trigger('click');
    await settle();
    expect(mocks.chats.refresh).toHaveBeenCalledTimes(1);
  });

  it('surfaces a client worker_unavailable status even when chats are still loading and uninitialized', async () => {
    mocks.chats.chats = [];
    mocks.chats.loading = true;
    mocks.chats.initialized = false;
    mocks.session.state = 'error';
    mocks.session.statusError = {
      message: 'Sync worker is not responding. Retry to reconnect.',
      code: 'worker_unavailable',
    };
    const app = mountView();
    await settle();
    expect(app.find('[data-chats-loading]').exists()).toBe(false);
    expect(app.find('[data-chats-error]').text()).toContain('worker_unavailable');
  });
});
