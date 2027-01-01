// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h as createVNode, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const h = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  recordWindowOpen: null as any,
  recordWindowClosed: null as any,
  uiState: null as any,
  chat: null as any,
  chats: null as any,
  drafts: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'popout',
    path: '/popout/chat.party',
    params: { surface: 'chat.party' } as Record<string, unknown>,
    query: { chat: 'c1' } as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  h.route = route;
  h.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ currentRoute: { value: route }, push, replace: vi.fn(async () => undefined) }),
  };
});

vi.mock('@/stores', () => ({
  useUiStateStore: () => h.uiState,
  useChatStore: () => h.chat,
  useChatsStore: () => h.chats,
  useDraftsStore: () => h.drafts,
}));

// The surface bodies behind chat.party have their own tests; this suite covers
// the popout window lifecycle, so replace the lazy body with a stub.
vi.mock('@/surfaces/SurfaceHost.vue', async () => {
  const { defineComponent, h: createElement, inject } = await import('vue');
  const { WINDOW_CHROME_KEY } = await import('@/components/container/window-chrome');
  return {
    default: defineComponent({
      name: 'SurfaceHostStub',
      props: { surfaceId: { type: String, default: '' }, context: { type: Object, default: undefined } },
      setup(props) {
        const chrome = inject(WINDOW_CHROME_KEY, null) as {
          close?: () => void;
          dock?: { label: string; ariaLabel: string; onClick: () => void } | null;
        } | null;
        return () => {
          const ctx = (props.context ?? {}) as {
            chatId?: string;
            tab?: string;
            turn?: number;
            entityKind?: string;
            entityId?: string;
            extra?: Record<string, string>;
          };
          const children: ReturnType<typeof createElement>[] = [];
          if (chrome?.dock) {
            children.push(
              createElement(
                'button',
                {
                  type: 'button',
                  'data-window-chrome-dock': '',
                  'aria-label': chrome.dock.ariaLabel,
                  onClick: chrome.dock.onClick,
                },
                chrome.dock.label,
              ),
            );
          }
          if (chrome?.close) {
            children.push(
              createElement(
                'button',
                {
                  type: 'button',
                  'data-window-chrome-close': '',
                  onClick: chrome.close,
                },
                'Close',
              ),
            );
          }
          return createElement(
            'div',
            {
              'data-surface-stub': props.surfaceId,
              'data-surface-chat': ctx.chatId ?? '',
              'data-surface-tab': ctx.tab ?? '',
              'data-surface-turn': ctx.turn === undefined ? '' : String(ctx.turn),
              'data-surface-entity-kind': ctx.entityKind ?? '',
              'data-surface-entity-id': ctx.entityId ?? '',
              'data-surface-extra': JSON.stringify(ctx.extra ?? {}),
            },
            children,
          );
        };
      },
    }),
  };
});

import PopoutView from '../PopoutView.vue';

enableAutoUnmount(afterEach);

function dispatchPage(type: 'pagehide' | 'pageshow', persisted: boolean): void {
  const event = new Event(type);
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.recordWindowOpen = vi.fn(async () => true);
  h.recordWindowClosed = vi.fn(async () => true);
  h.uiState = {
    recordWindowOpen: h.recordWindowOpen,
    recordWindowClosed: h.recordWindowClosed,
    openWindows: [],
  };
  h.chat = {
    activeChatId: null as string | null,
    openChat: vi.fn(async (chatId: string) => {
      h.chat.activeChatId = chatId;
      return true;
    }),
    closeChat: vi.fn(() => {
      h.chat.activeChatId = null;
    }),
  };
  h.chats = reactive({ chats: [], init: vi.fn(), lastDeletion: null as { chatId: string; seq: number } | null });
  h.drafts = {
    dirtyKeys: [] as string[],
    requestLeave: vi.fn(async () => true),
  };
  h.route.name = 'popout';
  h.route.path = '/popout/chat.party';
  h.route.params = { surface: 'chat.party' };
  h.route.query = { chat: 'c1' };
  vi.spyOn(window, 'close').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function mountPopout() {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => createVNode(PopoutView),
    },
    attachTo: document.body,
  });
  return app;
}

describe('PopoutView window lifecycle', () => {
  it('self-registers on mount, renders the window container placeholder, and closes once', async () => {
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();

    expect(wrapper.find('[data-view="popout"]').exists()).toBe(true);
    expect(wrapper.find('[data-view="popout"]').classes()).toContain('h-dvh');
    expect(wrapper.find('[data-popout-chrome="page"] h1').text()).toBe('Party');

    expect(h.recordWindowOpen).toHaveBeenCalledTimes(1);
    expect(h.recordWindowOpen).toHaveBeenCalledWith({
      surface: 'chat.party',
      instanceKey: 'chat:c1',
      host: 'window',
      context: { chat: 'c1' },
    });

    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'close');

    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);

    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);

    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(1);
    expect(h.push).not.toHaveBeenCalled();
  });

  it('keeps the record on persisted pagehide and re-registers on persisted pageshow', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(1);

    dispatchPage('pagehide', true);
    expect(h.recordWindowClosed).not.toHaveBeenCalled();

    dispatchPage('pageshow', true);
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(2);

    dispatchPage('pageshow', false);
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(2);

    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'close');
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('docks by writing a single dock-intent tombstone, closing the window, and never self-navigating', async () => {
    const wrapper = mountPopout();
    await flushPromises();

    const dock = wrapper.find('button[aria-label="Dock Party back into the app"]');
    expect(dock.exists()).toBe(true);
    await dock.trigger('click');
    await flushPromises();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'dock');
    expect(window.close).toHaveBeenCalledTimes(1);
    // The main window owns routing/selection/tab activation for dock intent.
    expect(h.push).not.toHaveBeenCalled();

    dispatchPage('pagehide', false);
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('stays usable when Dock could not be saved, and says so when the browser keeps the window', async () => {
    vi.useFakeTimers();
    try {
      const wrapper = mountPopout();
      await flushPromises();
      const dock = wrapper.find('button[aria-label="Dock Party back into the app"]');
      const notice = () => wrapper.find('[data-popout-stayed-open]');

      for (const fail of [async () => false, async () => Promise.reject(new Error('full'))]) {
        h.recordWindowClosed.mockImplementationOnce(fail);
        await dock.trigger('click');
        await flushPromises();
        expect(window.close).not.toHaveBeenCalled();
        expect(notice().text()).toContain('Dock did not work');
      }

      await dock.trigger('click');
      await flushPromises();
      expect(h.recordWindowClosed).toHaveBeenCalledTimes(3);
      expect(window.close).toHaveBeenCalledTimes(1);
      expect(notice().exists()).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(notice().text()).toContain('button of the window itself');
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not register or close when the surface is not window-hosted', async () => {
    h.route.path = '/popout/guided.dialog';
    h.route.params = { surface: 'guided.dialog' };
    h.route.query = {};
    const wrapper = mountPopout();
    await flushPromises();
    expect(wrapper.text()).toContain('not present in the surface registry');
    dispatchPage('pagehide', false);
    wrapper.unmount();
    expect(h.recordWindowOpen).not.toHaveBeenCalled();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
  });
});

describe('PopoutView close/dock drafts guard and single-flight', () => {
  it('blocks Close tombstone/OS-close when the drafts guard is cancelled and allows a later retry', async () => {
    h.drafts.dirtyKeys = ['universe:u1'];
    let resolveGuard!: (value: boolean) => void;
    h.drafts.requestLeave = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveGuard = resolve;
    }));
    const wrapper = mountPopout();
    await flushPromises();

    const close = wrapper.find('[data-window-chrome-close]');
    await close.trigger('click');
    await flushPromises();
    expect(h.drafts.requestLeave).toHaveBeenCalledWith(['universe:u1']);
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();

    resolveGuard(false);
    await flushPromises();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);

    // After Stay the popup is still usable: a later Close with a passing guard proceeds.
    h.drafts.requestLeave = vi.fn(async () => true);
    await close.trigger('click');
    await flushPromises();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'close');
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(h.push).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('blocks Dock tombstone/OS-close/route when the drafts guard is cancelled', async () => {
    h.drafts.dirtyKeys = ['chat:draft'];
    let resolveGuard!: (value: boolean) => void;
    h.drafts.requestLeave = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveGuard = resolve;
    }));
    const wrapper = mountPopout();
    await flushPromises();

    await wrapper.find('button[aria-label="Dock Party back into the app"]').trigger('click');
    await flushPromises();
    expect(h.drafts.requestLeave).toHaveBeenCalledWith(['chat:draft']);
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();

    resolveGuard(false);
    await flushPromises();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('is single-flight while the guard is pending and writes exactly one tombstone', async () => {
    h.drafts.dirtyKeys = ['universe:u1'];
    let resolveGuard!: (value: boolean) => void;
    h.drafts.requestLeave = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveGuard = resolve;
    }));
    const wrapper = mountPopout();
    await flushPromises();

    const dock = wrapper.find('button[aria-label="Dock Party back into the app"]');
    await dock.trigger('click');
    await dock.trigger('click');
    const close = wrapper.find('[data-window-chrome-close]');
    await close.trigger('click');
    await flushPromises();
    expect(h.drafts.requestLeave).toHaveBeenCalledTimes(1);

    resolveGuard(true);
    await flushPromises();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'dock');
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(h.push).not.toHaveBeenCalled();

    dispatchPage('pagehide', false);
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('pagehide and unmount share one close-intent tombstone after the guard passes', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    const dock = wrapper.find('button[aria-label="Dock Party back into the app"]');
    h.drafts.requestLeave = vi.fn(async () => false);
    // Cancelled dock writes nothing; a later OS pagehide tombstones once.
    await dock.trigger('click');
    await flushPromises();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    dispatchPage('pagehide', false);
    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'close');
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.push).not.toHaveBeenCalled();
  });

  it('closes without a second tombstone when another actor already closed the window record', async () => {
    h.uiState = reactive({
      recordWindowOpen: h.recordWindowOpen,
      recordWindowClosed: h.recordWindowClosed,
      openWindows: [],
      windows: [
        { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: true },
      ] as Array<Record<string, unknown>>,
    });
    const wrapper = mountPopout();
    await flushPromises();
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(1);

    // Main window's panel Dock writes the tombstone; the popup observes it and
    // closes itself without writing a second close tombstone.
    h.uiState.windows = [
      {
        surface: 'chat.party',
        instanceKey: 'chat:c1',
        host: 'window',
        open: false,
        closeIntent: 'dock',
      },
    ];
    await flushPromises();
    expect(window.close).toHaveBeenCalled();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();

    dispatchPage('pagehide', false);
    wrapper.unmount();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe('PopoutView chat context binding', () => {
  it('opens the pinned chat on mount and closes that chat on unmount', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    await vi.waitFor(() => {
      expect(h.chat.openChat).toHaveBeenCalledWith('c1');
    });
    expect(h.chat.activeChatId).toBe('c1');

    wrapper.unmount();
    expect(h.chat.closeChat).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('does not close a chat that was not the one this popout opened', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    await vi.waitFor(() => {
      expect(h.chat.openChat).toHaveBeenCalledWith('c1');
    });
    // A newer chat became active before this popout unmounts.
    h.chat.activeChatId = 'c2';
    wrapper.unmount();
    expect(h.chat.closeChat).not.toHaveBeenCalled();
  });

  it('does not bind chat when the surface has no chat context', async () => {
    h.route.path = '/popout/chat.party';
    h.route.params = { surface: 'chat.party' };
    h.route.query = {};
    const wrapper = mountPopout();
    await flushPromises();
    expect(h.chat.openChat).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(h.chat.closeChat).not.toHaveBeenCalled();
  });

  it('does not bind chat for an unknown surface even when a chat query is present', async () => {
    h.route.path = '/popout/unknown.surface';
    h.route.params = { surface: 'unknown.surface' };
    h.route.query = { chat: 'c1' };
    const wrapper = mountPopout();
    await flushPromises();
    expect(wrapper.text()).toContain('not present in the surface registry');
    const back = wrapper.findAll('button').find((button) => button.text().includes('Back to app'));
    expect(back?.classes()).toContain('touch-target');
    expect(h.chat.openChat).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(h.chat.closeChat).not.toHaveBeenCalled();
  });

  it('closes the chat when openChat resolves after the popout unmounted', async () => {
    let resolveOpen!: () => void;
    h.chat.openChat = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveOpen = () => {
            h.chat.activeChatId = 'c1';
            resolve(true);
          };
        }),
    );
    const wrapper = mountPopout();
    await flushPromises();
    expect(h.chat.openChat).toHaveBeenCalledWith('c1');

    wrapper.unmount();
    expect(h.chat.closeChat).not.toHaveBeenCalled();

    resolveOpen();
    await flushPromises();
    expect(h.chat.closeChat).toHaveBeenCalledTimes(1);
    expect(h.chat.activeChatId).toBeNull();
  });

  it('resets to a chat-deleted notice, unbinds the chat, and tombstones the window on deletion', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    await vi.waitFor(() => expect(h.chat.activeChatId).toBe('c1'));
    expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);

    h.chats.lastDeletion = { chatId: 'c1', seq: 1 };
    await flushPromises();

    const deleted = wrapper.find('[data-popout-chat-deleted]');
    expect(deleted.exists()).toBe(true);
    expect(deleted.text()).toContain('Chat deleted');
    expect(deleted.text()).toContain('#c1');
    expect(wrapper.find('[data-surface-stub]').exists()).toBe(false);
    expect(h.chat.closeChat).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'close');

    await wrapper.find('[data-popout-chat-deleted] button').trigger('click');
    await flushPromises();
    expect(window.close).toHaveBeenCalledTimes(1);
    // Closing again via pagehide/unmount never writes a second tombstone.
    dispatchPage('pagehide', false);
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('ignores deletion signals for other chats', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    await vi.waitFor(() => expect(h.chat.activeChatId).toBe('c1'));

    h.chats.lastDeletion = { chatId: 'c2', seq: 1 };
    await flushPromises();

    expect(wrapper.find('[data-popout-chat-deleted]').exists()).toBe(false);
    expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    expect(h.chat.closeChat).not.toHaveBeenCalled();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('shows the deleted notice when opening the pinned chat returns not found', async () => {
    h.chat.openChat = vi.fn(async () => false);
    h.chat.error = { message: 'Chat not found', code: 'not_found', status: 404 };
    const wrapper = mountPopout();
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.find('[data-popout-chat-deleted]').exists()).toBe(true));
    expect(wrapper.find('[data-surface-stub]').exists()).toBe(false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});

describe('PopoutView connection editor context', () => {
  it('pins entity_kind/entity_id into connection.editor with single surface-owned window chrome', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/connection.editor';
    h.route.params = { surface: 'connection.editor' };
    h.route.query = { entity_kind: 'connection', entity_id: 'conn1' };
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();
    const stub = wrapper.find('[data-surface-stub]');
    expect(stub.attributes('data-surface-stub')).toBe('connection.editor');
    expect(stub.attributes('data-surface-entity-kind')).toBe('connection');
    expect(stub.attributes('data-surface-entity-id')).toBe('conn1');
    expect(wrapper.find('[data-popout-chrome="surface"]').exists()).toBe(true);
    expect(wrapper.find('[data-view="popout"]').classes()).toContain('h-dvh');
    expect(wrapper.findAll('[data-app-container]')).toHaveLength(0);
    expect(h.recordWindowOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'connection.editor',
        instanceKey: 'entity:connection:conn1',
        host: 'window',
      }),
    );
    expect(h.chat.openChat).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe('PopoutView self-dialog window hosts', () => {
  it.each(['media.lightbox', 'media.inspector'] as const)(
    '%s renders owner chrome directly (no outer AppContainer) with full viewport height and injected close/dock',
    async (surface) => {
      h.route.name = 'popout';
      h.route.path = `/popout/${surface}`;
      h.route.params = { surface };
      h.route.query = { chat: 'c1', image: 'i1' };
      const wrapper = mountPopout();
      await vi.waitFor(() => {
        expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
      });
      await flushPromises();

      expect(wrapper.find('[data-popout-chrome="surface"]').exists()).toBe(true);
      expect(wrapper.find('[data-view="popout"]').classes()).toContain('h-dvh');
      expect(wrapper.findAll('[data-app-container]')).toHaveLength(0);
      expect(wrapper.find('[data-window-chrome-dock]').exists()).toBe(true);
      expect(wrapper.find('[data-window-chrome-close]').exists()).toBe(true);

      await wrapper.find('[data-window-chrome-close]').trigger('click');
      await flushPromises();
      expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
      expect(h.recordWindowClosed).toHaveBeenCalledWith(
        surface,
        'chat:c1:image:i1',
        'close',
      );
      expect(h.push).not.toHaveBeenCalled();
      wrapper.unmount();
      expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    },
  );
});

describe('PopoutView pinned context parsing', () => {
  it('decodes canonical fields and flat extras from the initial route query', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/chat.context';
    h.route.params = { surface: 'chat.context' };
    h.route.query = {
      chat: ['', 'c2', 'c9'],
      tab: ['', 'general', 'history'],
      turn: ['', '4', '9'],
      entity_kind: 'lorebook',
      entity_id: 'b1',
      mode: ['', 'grid', 'list'],
      insight: 'dense',
      empty: '',
      skip: null,
    };
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();

    const stub = wrapper.find('[data-surface-stub]');
    expect(stub.attributes('data-surface-chat')).toBe('c2');
    expect(stub.attributes('data-surface-tab')).toBe('general');
    expect(stub.attributes('data-surface-turn')).toBe('4');
    expect(stub.attributes('data-surface-entity-kind')).toBe('lorebook');
    expect(stub.attributes('data-surface-entity-id')).toBe('b1');
    expect(JSON.parse(stub.attributes('data-surface-extra') ?? '{}')).toEqual({
      mode: 'grid',
      insight: 'dense',
    });
    expect(h.recordWindowOpen).toHaveBeenCalledWith({
      surface: 'chat.context',
      instanceKey: 'chat:c2:turn:4',
      host: 'window',
      context: {
        chat: 'c2',
        tab: 'general',
        turn: 4,
        entity_kind: 'lorebook',
        entity_id: 'b1',
        extra: { mode: 'grid', insight: 'dense' },
      },
    });
    expect(h.chat.openChat).toHaveBeenCalledWith('c2');
    wrapper.unmount();
  });

  it('ignores a non-finite turn and empty entity fields', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/chat.context';
    h.route.params = { surface: 'chat.context' };
    h.route.query = {
      chat: 'c2',
      turn: ['', 'Infinity'],
      entity_kind: '',
      entity_id: '',
      empty: '',
    };
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();

    const stub = wrapper.find('[data-surface-stub]');
    expect(stub.attributes('data-surface-turn')).toBe('');
    expect(stub.attributes('data-surface-entity-kind')).toBe('');
    expect(stub.attributes('data-surface-entity-id')).toBe('');
    expect(JSON.parse(stub.attributes('data-surface-extra') ?? '{}')).toEqual({});
    expect(h.recordWindowOpen).toHaveBeenCalledWith({
      surface: 'chat.context',
      instanceKey: 'chat:c2',
      host: 'window',
      context: { chat: 'c2' },
    });
    wrapper.unmount();
  });

  it('keeps the definition and context pinned when the route changes after mount', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/chat.context';
    h.route.params = { surface: 'chat.context' };
    h.route.query = { chat: 'c1', tab: 'general', mode: 'grid' };
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();
    expect(wrapper.find('[data-popout-chrome="page"] h1').text()).toBe('Context');

    h.route.path = '/popout/chat.party';
    h.route.params = { surface: 'chat.party' };
    h.route.query = { chat: 'c9', tab: 'other', mode: 'list' };
    await flushPromises();

    const stub = wrapper.find('[data-surface-stub]');
    expect(stub.attributes('data-surface-stub')).toBe('chat.context');
    expect(stub.attributes('data-surface-chat')).toBe('c1');
    expect(stub.attributes('data-surface-tab')).toBe('general');
    expect(JSON.parse(stub.attributes('data-surface-extra') ?? '{}')).toEqual({ mode: 'grid' });
    expect(wrapper.find('[data-popout-chrome="page"] h1').text()).toBe('Context');
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(1);
    expect(h.chat.openChat).toHaveBeenCalledTimes(1);
    expect(h.chat.openChat).toHaveBeenCalledWith('c1');
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.context', 'chat:c1', 'close');
  });
});

describe('PopoutView close and dock intents', () => {
  it('closes from the popout Close action once with a close tombstone and no self-navigation', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    const close = wrapper.find('[data-window-chrome-close]');
    expect(close.exists()).toBe(true);
    await close.trigger('click');
    await flushPromises();

    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'close');
    expect(h.push).not.toHaveBeenCalled();
    expect(window.close).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('docks library.editor entity contexts with a dock tombstone and no popup navigation', async () => {
    const cases: Array<[string, string]> = [
      ['universe', 'u1'],
      ['character', 'ch 1'],
      ['lorebook', 'b1'],
      ['promptbook', 'p1'],
      ['quick_reply', 'q1'],
    ];
    for (const [entityKind, entityId] of cases) {
      vi.clearAllMocks();
      h.route.name = 'popout';
      h.route.path = '/popout/library.editor';
      h.route.params = { surface: 'library.editor' };
      h.route.query = { entity_kind: entityKind, entity_id: entityId };
      const wrapper = mountPopout();
      await vi.waitFor(() => {
        expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
      });
      await flushPromises();

      const dock = wrapper.find('[data-window-chrome-dock]');
      expect(dock.exists()).toBe(true);
      await dock.trigger('click');
      await flushPromises();

      expect(h.push).not.toHaveBeenCalled();
      expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
      expect(h.recordWindowClosed).toHaveBeenCalledWith(
        'library.editor',
        `entity:${entityKind}:${entityId}`,
        'dock',
      );
      expect(window.close).toHaveBeenCalledTimes(1);
      wrapper.unmount();
      expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    }
  });

  it('tombstones library.editor with invalid or missing entity context without popping navigation', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/library.editor';
    h.route.params = { surface: 'library.editor' };
    h.route.query = { chat: 'c7', entity_kind: 'bogus', entity_id: '' };
    let wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();
    await wrapper.find('[data-window-chrome-dock]').trigger('click');
    await flushPromises();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.recordWindowClosed).toHaveBeenCalledWith('library.editor', 'chat:c7', 'dock');
    wrapper.unmount();

    vi.clearAllMocks();
    h.route.query = {};
    wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();
    await wrapper.find('[data-window-chrome-dock]').trigger('click');
    await flushPromises();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.recordWindowClosed).toHaveBeenCalledWith('library.editor', 'profile', 'dock');
    wrapper.unmount();
  });

  it('closes library.editor through the injected window chrome once without navigation', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/library.editor';
    h.route.params = { surface: 'library.editor' };
    h.route.query = { entity_kind: 'universe', entity_id: 'u1' };
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();
    const close = wrapper.find('[data-window-chrome-close]');
    expect(close.exists()).toBe(true);
    await close.trigger('click');
    await flushPromises();

    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith(
      'library.editor',
      'entity:universe:u1',
      'close',
    );
    expect(h.push).not.toHaveBeenCalled();
    expect(window.close).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('docks connection.editor with a dock tombstone and no popup navigation', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/connection.editor';
    h.route.params = { surface: 'connection.editor' };
    h.route.query = { entity_kind: 'connection', entity_id: 'conn1' };
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();
    const dock = wrapper.find('[data-window-chrome-dock]');
    expect(dock.exists()).toBe(true);
    await dock.trigger('click');
    await flushPromises();

    expect(h.push).not.toHaveBeenCalled();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith(
      'connection.editor',
      'entity:connection:conn1',
      'dock',
    );
    expect(window.close).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });
});

describe('PopoutView library editor context', () => {
  it('pins entity_kind/entity_id query params into the library.editor surface context', async () => {
    h.route.name = 'popout';
    h.route.path = '/popout/library.editor';
    h.route.params = { surface: 'library.editor' };
    h.route.query = { entity_kind: 'lorebook', entity_id: 'b1' };
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-surface-stub]').exists()).toBe(true);
    });
    await flushPromises();
    const stub = wrapper.find('[data-surface-stub]');
    expect(stub.attributes('data-surface-stub')).toBe('library.editor');
    expect(stub.attributes('data-surface-entity-kind')).toBe('lorebook');
    expect(stub.attributes('data-surface-entity-id')).toBe('b1');
    // Window-hosted editor content receives window chrome from PopoutView.
    expect(wrapper.find('[data-popout-chrome="surface"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-app-container]')).toHaveLength(0);
    expect(h.recordWindowOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'library.editor',
        instanceKey: 'entity:lorebook:b1',
        host: 'window',
      }),
    );
    expect(h.chat.openChat).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
