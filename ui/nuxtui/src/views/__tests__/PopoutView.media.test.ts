// @vitest-environment happy-dom
// Integration coverage for window-hosted media surfaces: their viewer body
// uses the ordinary page frame, and injected window chrome provides Dock/Close.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h as createVNode, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const h = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  recordWindowOpen: null as any,
  recordWindowClosed: null as any,
  chat: null as any,
  chats: null as any,
  media: null as any,
  drafts: null as any,
}));

vi.mock('@/components/media/SaveToGalleryButton.vue', () => ({ default: { render: () => null } }));
vi.mock('@/stores/publicLinks', () => ({
  usePublicLinksStore: () => ({ allowed: false, links: [], error: null, load: async () => {} }),
}));
vi.mock('vue-router', async () => {
  const route = reactive({
    name: 'popout',
    path: '/popout/media.lightbox',
    params: { surface: 'media.lightbox' } as Record<string, unknown>,
    query: { chat: 'c1', image: 'i1' } as Record<string, unknown>,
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
  useUiStateStore: () => ({
    recordWindowOpen: h.recordWindowOpen,
    recordWindowClosed: h.recordWindowClosed,
    openWindows: [],
  }),
  useChatStore: () => h.chat,
  useChatsStore: () => h.chats,
  useMediaStore: () => h.media,
  useDraftsStore: () => h.drafts,
}));

import PopoutView from '../PopoutView.vue';

enableAutoUnmount(afterEach);

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeImage(overrides: Record<string, unknown> = {}) {
  return {
    position: 1,
    anchor_turn_id: null,
    cfg: 0,
    created_at: TIMESTAMP,
    error: '',
    focus: 'face',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: 'blurry',
    origin: 'scene',
    prompt: 'Sunset over water',
    provider: '',
    revision: 1,
    seed: 0,
    status: 'ready',
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    short_id: 'picture-1',
    tags: [],
    width: 800,
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await flushPromises();
  await flushPromises();
}

function mountPopout() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => createVNode(PopoutView) },
    attachTo: document.body,
  });
}

function openSurface(surface: string, query: Record<string, unknown> = { chat: 'c1', image: 'i1' }): void {
  h.route.name = 'popout';
  h.route.path = `/popout/${surface}`;
  h.route.params = { surface };
  h.route.query = query;
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  h.recordWindowOpen = vi.fn(async () => true);
  h.recordWindowClosed = vi.fn(async () => true);
  h.chats = reactive({ chats: [], init: vi.fn(), lastDeletion: null as { chatId: string; seq: number } | null });
  h.chat = reactive({
    activeChatId: null as string | null,
    images: [makeImage({ id: 'i1' })],
    turns: [],
    imageError: null,
    resyncing: false,
    imageUrl: (image: { id: string }, chatId?: string | null) =>
      `/chats/${chatId ?? h.chat.activeChatId}/images/${image.id}/bytes`,
    openChat: vi.fn(async (chatId: string) => {
      h.chat.activeChatId = chatId;
      return true;
    }),
    closeChat: vi.fn(() => {
      h.chat.activeChatId = null;
    }),
    updateImage: vi.fn(async () => null),
    reanchorImage: vi.fn(async () => null),
    moveImage: vi.fn(async () => null),
    deleteImage: vi.fn(async () => false),
    deleteImageGroup: vi.fn(async () => null),
    regenerateImage: vi.fn(async () => ({ ok: true, value: 'mk' })),
    resyncChat: vi.fn(async () => null),
    clearImageError: vi.fn(),
  });
  h.media = reactive({
    lightbox: null as { chatId: string; imageId: string } | null,
    inspector: null as { chatId: string; imageId: string } | null,
    collapsedGroups: {},
    openLightbox: vi.fn(),
    closeLightbox: vi.fn(),
    openInspector: vi.fn(),
    closeInspector: vi.fn(),
    isGroupCollapsed: vi.fn(() => false),
    toggleGroup: vi.fn(),
  });
  h.drafts = {
    dirtyKeys: [] as string[],
    requestLeave: vi.fn(async () => true),
  };
  openSurface('media.lightbox');
  vi.spyOn(window, 'close').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PopoutView self-dialog media hosts', () => {
  it('renders media.lightbox as an ordinary page with Dock and no nested AppContainer', async () => {
    const wrapper = mountPopout();
    await vi.waitFor(
      () => {
        expect(document.body.querySelector('[data-media-lightbox]')).not.toBeNull();
      },
      { timeout: 5000 },
    );
    await settle();

    const root = document.body.querySelector<HTMLElement>('[data-view="popout"]');
    expect(root).not.toBeNull();
    expect(root!.classList.contains('h-dvh')).toBe(true);
    expect(root!.tagName).toBe('MAIN');
    expect(document.body.querySelectorAll('[data-app-container]')).toHaveLength(0);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(document.body.querySelectorAll('[data-window-page] h1')).toHaveLength(1);
    expect(
      document.body.querySelectorAll('[data-window-chrome-close]'),
    ).toHaveLength(1);

    expect(h.recordWindowOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'media.lightbox',
        instanceKey: 'chat:c1:image:i1',
        host: 'window',
      }),
    );

    const dock = document.body.querySelector<HTMLButtonElement>('[data-window-dock]');
    expect(dock).not.toBeNull();
    expect(dock!.getAttribute('aria-label')).toBe('Dock Lightbox back into the app');
    dock!.click();
    await settle();

    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith(
      'media.lightbox',
      'chat:c1:image:i1',
      'dock',
    );
    expect(h.push).not.toHaveBeenCalled();
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(h.media.closeLightbox).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('closes a popout lightbox through the injected window Close once', async () => {
    const wrapper = mountPopout();
    await vi.waitFor(
      () => {
        expect(document.body.querySelector('[data-media-lightbox]')).not.toBeNull();
      },
      { timeout: 5000 },
    );
    await settle();

    document.body
      .querySelector<HTMLButtonElement>(
        '[data-window-chrome-close]',
      )!
      .click();
    await settle();

    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith(
      'media.lightbox',
      'chat:c1:image:i1',
      'close',
    );
    expect(h.push).not.toHaveBeenCalled();
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(h.media.closeLightbox).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });

  it('keeps page keyboard controls and permits retry after a refused Close', async () => {
    h.drafts.dirtyKeys = ['media:i1'];
    h.drafts.requestLeave.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const wrapper = mountPopout();
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-media-lightbox]')).not.toBeNull();
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    await settle();
    expect(document.body.querySelector('[data-lightbox-zoom-level]')?.textContent).toContain('125%');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(h.recordWindowClosed).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-media-lightbox]')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(h.drafts.requestLeave).toHaveBeenCalledTimes(2);
    expect(h.recordWindowClosed).toHaveBeenCalledWith('media.lightbox', 'chat:c1:image:i1', 'close');
    expect(window.close).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('renders media.inspector as an ordinary page with Dock and closes via injected chrome', async () => {
    openSurface('media.inspector');
    const wrapper = mountPopout();
    await vi.waitFor(
      () => {
        expect(document.body.querySelector('[data-media-inspector]')).not.toBeNull();
      },
      { timeout: 5000 },
    );
    await settle();
    expect(h.recordWindowOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'media.inspector',
        instanceKey: 'chat:c1:image:i1',
        host: 'window',
      }),
    );

    const root = document.body.querySelector<HTMLElement>('[data-view="popout"]');
    expect(root).not.toBeNull();
    expect(root!.classList.contains('h-dvh')).toBe(true);
    expect(root!.tagName).toBe('MAIN');
    expect(document.body.querySelectorAll('[data-app-container]')).toHaveLength(0);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(document.body.querySelectorAll('[data-window-page] h1')).toHaveLength(1);
    expect(
      document.body.querySelectorAll('[data-window-chrome-close]'),
    ).toHaveLength(1);
    const dock = document.body.querySelector<HTMLButtonElement>('[data-window-dock]');
    expect(dock).not.toBeNull();
    expect(dock!.getAttribute('aria-label')).toBe('Dock Image inspector back into the app');

    document.body
      .querySelector<HTMLButtonElement>(
        '[data-window-chrome-close]',
      )!
      .click();
    await settle();

    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.recordWindowClosed).toHaveBeenCalledWith(
      'media.inspector',
      'chat:c1:image:i1',
      'close',
    );
    expect(h.push).not.toHaveBeenCalled();
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(h.media.closeInspector).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(h.recordWindowClosed).toHaveBeenCalledTimes(1);
  });
});
