// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  recordWindowOpen: null as any,
  recordWindowClosed: null as any,
  dockSurfaceWindow: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'popout',
    path: '/popout/party',
    params: { surface: 'party' } as Record<string, unknown>,
    query: { chat: 'c1' } as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  h.route = route;
  h.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ push, replace: vi.fn(async () => undefined) }),
    RouterLink: {
      name: 'RouterLink',
      props: { to: { type: [String, Object], default: '' } },
      template: '<a><slot /></a>',
    },
  };
});

vi.mock('@/stores', () => ({
  useUiStateStore: () => ({
    recordWindowOpen: h.recordWindowOpen,
    recordWindowClosed: h.recordWindowClosed,
    markWindowOpen: vi.fn(async () => true),
  }),
}));

vi.mock('@/surfaces', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/surfaces')>();
  const partyDef = {
    id: 'party',
    title: () => 'Party',
    contexts: ['chat'],
    hosts: ['rail-left', 'window'],
    defaultHost: 'rail-left',
    instanceKey: (ctx?: { chatId?: string }) =>
      ctx?.chatId ? `chat:${ctx.chatId}` : 'profile',
    load: async () => ({
      default: { name: 'FakeSurface', template: '<div class="fake-surface">Party body</div>' },
    }),
  };
  return {
    ...actual,
    getSurface: (id: string | null | undefined) =>
      id === 'party' ? (partyDef as unknown as ReturnType<typeof actual.getSurface>) : actual.getSurface(id),
    dockSurfaceWindow: (...args: [string, string]) => h.dockSurfaceWindow(...args),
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
  h.dockSurfaceWindow = vi.fn(async () => true);
  h.route.name = 'popout';
  h.route.path = '/popout/party';
  h.route.params = { surface: 'party' };
  h.route.query = { chat: 'c1' };
  vi.spyOn(window, 'close').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function mountPopout() {
  return mount(PopoutView, { global: { plugins: [openVueTestPlugin] } });
}

describe('PopoutView window lifecycle', () => {
  it('self-registers on mount and closes the record once on pagehide and unmount', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    expect(wrapper.find('.fake-surface').exists()).toBe(true);
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(1);
    expect(h.recordWindowOpen).toHaveBeenCalledWith({
      surface: 'party',
      instanceKey: 'chat:c1',
      host: 'window',
      context: { chat: 'c1' },
    });

    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('party', 'chat:c1');

    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);

    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);

    // Listeners are removed on unmount.
    dispatchPage('pagehide', false);
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowOpen).toHaveBeenCalledTimes(1);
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
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('docks through the shared dock path without a duplicate close write', async () => {
    const wrapper = mountPopout();
    await flushPromises();
    const dock = wrapper.find('button[aria-label="Dock Party back into the app"]');
    expect(dock.exists()).toBe(true);
    await dock.trigger('click');
    expect(h.dockSurfaceWindow).toHaveBeenCalledWith('party', 'chat:c1');
    expect(h.push).toHaveBeenCalledWith('/chat/c1');
    expect(h.recordWindowClosed).not.toHaveBeenCalled();

    dispatchPage('pagehide', false);
    wrapper.unmount();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
  });

  it('does not register or close when the surface is not window-hosted', async () => {
    h.route.path = '/popout/lightbox';
    h.route.params = { surface: 'lightbox' };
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
