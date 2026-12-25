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
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/', query: {}, params: {} }),
  useRouter: () => ({ push: mocks.push, replace: vi.fn(async () => undefined) }),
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
  const chats = reactive({
    chats: [] as Chat[],
    loading: false,
    initialized: true,
    error: null as any,
    filterChats(term: string) {
      const needle = term.trim().toLowerCase();
      if (!needle) return [...chats.chats];
      return chats.chats.filter(
        (chat) =>
          chat.name.toLowerCase().includes(needle) ||
          `#${chat.id}`.includes(needle) ||
          chat.id.toLowerCase().includes(needle),
      );
    },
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
  return {
    useChatsStore: () => chats,
    useSessionStore: () => session,
    useSettingsStore: () => mocks.settings,
    useCollectionsStore: () => mocks.collections,
    useConnectionsStore: () => mocks.connections,
    resolveWorkerBootError,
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

function headerLabels(app: ReturnType<typeof mountView>): string[] {
  return app
    .findAll('thead th')
    .map((th) => th.text().trim())
    .filter((label) => label.length > 0);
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
    expect(app.find('[data-chats-export-error]').text()).toContain('disk full');
    expect(app.find('[data-chats-error]').exists()).toBe(false);
  });
});

describe('ChatsView responsive table', () => {
  it('drops ID and Updated columns below md while keeping updated on the row and opening chats from the row', async () => {
    mocks.narrow = true;
    const app = mountView();
    await settle();

    expect(app.find('[data-view="chats"]').exists()).toBe(true);
    expect(headerLabels(app)).toEqual(['Name']);
    expect(app.find('thead').text()).not.toContain('Updated');
    expect(app.find('thead').text()).not.toContain('ID');

    const updated = app.find('[data-chats-row-updated]');
    expect(updated.exists()).toBe(true);
    expect(updated.text()).not.toBe('');
    const searchInput = app.find('[data-chats-toolbar] input[aria-label="Search chats"]');
    expect(searchInput.exists()).toBe(true);
    expect(searchInput.classes()).toContain('touch-target');
    expect(app.find('[data-chats-toolbar] [aria-label="Sort chats"]').exists()).toBe(true);
    expect(app.find('tbody tr').exists()).toBe(true);

    await app.find('tbody tr').trigger('click');
    await settle();
    expect(mocks.chats.recordLastChat).toHaveBeenCalledWith('c2');
    expect(mocks.push).toHaveBeenCalledWith('/chat/c2');
  });

  it('shows Name and Updated on wide viewports without record ids', async () => {
    mocks.narrow = false;
    const app = mountView();
    await settle();

    expect(headerLabels(app)).toEqual(['Name', 'Updated']);
    expect(app.findAll('tbody tr')).toHaveLength(2);
    expect(app.find('[data-chats-row-updated]').exists()).toBe(false);
    expect(app.find('tbody').text()).not.toContain('#c1');
    expect(app.find('tbody').text()).toContain('Beta Story');
    const action = app.find('button[aria-label="Actions for Alpha Story"]');
    expect(action.exists()).toBe(true);
    expect(action.classes()).toContain('min-h-11');
    expect(action.classes()).toContain('min-w-11');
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
