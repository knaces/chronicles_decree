// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import type { ImageRow } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const mocks = vi.hoisted(() => ({ chat: null as any, media: null as any }));

vi.mock('@/stores/publicLinks', () => ({
  usePublicLinksStore: () => ({ allowed: false, links: [], error: null, load: async () => {} }),
}));
vi.mock('../SaveToGalleryButton.vue', () => ({ default: { render: () => null } }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    activeChatId: 'c1' as string | null,
    images: [] as ImageRow[],
    imageUrl: (image: { id: string }, chatId?: string | null) =>
      `/chats/${chatId ?? chat.activeChatId}/images/${image.id}/bytes`,
  });
  const media = reactive({
    lightbox: null as { chatId: string; imageId: string } | null,
    inspector: null as { chatId: string; imageId: string } | null,
    collapsedGroups: {} as Record<string, true>,
    openLightbox: vi.fn((chatId: string, imageId: string) => {
      media.lightbox = { chatId, imageId };
    }),
    closeLightbox: vi.fn(() => {
      media.lightbox = null;
    }),
    openInspector: vi.fn((chatId: string, imageId: string) => {
      media.inspector = { chatId, imageId };
    }),
    closeInspector: vi.fn(() => {
      media.inspector = null;
    }),
    isGroupCollapsed: vi.fn(() => false),
    toggleGroup: vi.fn(),
  });
  mocks.chat = chat;
  mocks.media = media;
  return { useChatStore: () => chat, useJobsStore: () => ({ jobs: [] }), useMediaStore: () => media };
});

import MediaLightbox from '../MediaLightbox.vue';

enableAutoUnmount(afterEach);

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeImage(overrides: Partial<ImageRow> & { id: string }): ImageRow {
  return {
    position: 0,
    anchor_turn_id: null,
    cfg: 0,
    created_at: TIMESTAMP,
    error: '',
    focus: '',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: '',
    origin: 'scene',
    prompt: `Prompt ${overrides.id}`,
    provider: '',
    revision: 1,
    seed: 0,
    status: 'ready',
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    short_id: 'picture-1',
    tags: [],
    width: 512,
    ...overrides,
  } as ImageRow;
}

function mountLightbox(
  context: SurfaceContext = {
    surfaceId: 'media.lightbox',
    chatId: 'c1',
    extra: { image: 'i1' },
  },
) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(MediaLightbox, { context }) },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function q<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

function headerClose(): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(
    '[role="dialog"] [data-slot="close"]',
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chat.activeChatId = 'c1';
  mocks.chat.images = [];
  mocks.media.lightbox = null;
  mocks.media.inspector = null;
  mocks.media.collapsedGroups = {};
});

describe('MediaLightbox viewer', () => {
  it('renders a fullscreen dialog with the ready image, caption, and zoom controls', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i1', position: 1, prompt: 'Sunset over water', width: 800, height: 600 }),
    ];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    mountLightbox();
    await flush();

    const dialog = q('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.className).toContain('inset-0');
    expect(q('[role="dialog"] [data-slot="title"]')?.textContent).toContain('Image');
    expect(q('[data-media-lightbox]')?.textContent).toContain('Ready');
    expect(q('[data-lightbox-prompt]')?.textContent).toContain('Sunset over water');
    expect(q('[data-lightbox-caption]')?.textContent).toContain('800 x 600');
    expect(q('[data-lightbox-id]')?.textContent).toBe('picture-1');

    const img = q<HTMLImageElement>('[data-lightbox-img]');
    expect(img?.getAttribute('src')).toBe('/chats/c1/images/i1/bytes');
    expect(img?.getAttribute('alt')).toBe('Image Ready: Sunset over water');
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');
    expect(q<HTMLButtonElement>('[data-lightbox-zoom-out]')?.disabled).toBe(true);

    q<HTMLButtonElement>('[data-lightbox-zoom-in]')!.click();
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('125%');
    expect(q<HTMLElement>('[data-zoom-layer]')?.style.transform).toContain('scale(1.25)');
    expect(q<HTMLButtonElement>('[data-lightbox-zoom-out]')?.disabled).toBe(false);

    q<HTMLButtonElement>('[data-lightbox-zoom-reset]')!.click();
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');
    expect(q<HTMLElement>('[data-zoom-layer]')?.style.transform).toContain('scale(1)');
  });

  it('supports keyboard zoom and pan clamping while zoomed', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 1 })];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    const app = mountLightbox();
    await flush();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('125%');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '-' }));
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }));
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');

    app.unmount();
    await flush();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    await flush();
    // Listener was removed on unmount (no mounted lightbox to update).
    expect(q('[data-lightbox-zoom-level]')).toBeNull();
  });

  it('ignores IME composition keys and keys from editable targets or nested editable children', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 1 })];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    mountLightbox();
    await flush();

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '+', isComposing: true, bubbles: true, cancelable: true }),
    );
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');

    const legacy = new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    window.dispatchEvent(legacy);
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');

    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'plaintext-only');
    const child = document.createElement('span');
    editable.appendChild(child);
    document.body.appendChild(editable);
    child.dispatchEvent(
      new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }),
    );
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');
    editable.remove();
  });

  it('steps variants with wrap-around via buttons and arrows (store-managed follows the store)', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-root', position: 1, prompt: 'Root prompt' }),
      makeImage({ id: 'i-var', position: 2, prompt: 'Variant prompt', variant_of: 'i-root' }),
    ];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i-root' };
    mountLightbox();
    await flush();

    expect(q('[data-lightbox-count]')?.textContent).toContain('1 of 2');
    expect(q<HTMLImageElement>('[data-lightbox-img]')?.getAttribute('src')).toBe(
      '/chats/c1/images/i-root/bytes',
    );

    q<HTMLButtonElement>('[data-lightbox-stage] button[aria-label^="Next"]')!.click();
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenCalledWith('c1', 'i-var');
    expect(q('[data-lightbox-count]')?.textContent).toContain('2 of 2');
    expect(q<HTMLImageElement>('[data-lightbox-img]')?.getAttribute('src')).toBe(
      '/chats/c1/images/i-var/bytes',
    );
    expect(q('[data-lightbox-prompt]')?.textContent).toContain('Variant prompt');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenLastCalledWith('c1', 'i-root');
    expect(q('[data-lightbox-count]')?.textContent).toContain('1 of 2');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenLastCalledWith('c1', 'i-var');
    expect(q('[data-lightbox-count]')?.textContent).toContain('2 of 2');
  });

  it('keeps local variant navigation in a popout window without touching the store dialog', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-root', position: 1, prompt: 'Root prompt' }),
      makeImage({ id: 'i-var', position: 2, prompt: 'Variant prompt', variant_of: 'i-root' }),
    ];
    mocks.media.lightbox = null;
    mountLightbox({ surfaceId: 'media.lightbox', chatId: 'c1', extra: { image: 'i-root' } });
    await flush();

    expect(q('[data-lightbox-count]')?.textContent).toContain('1 of 2');
    q<HTMLButtonElement>('[data-lightbox-stage] button[aria-label^="Next"]')!.click();
    await flush();
    expect(mocks.media.openLightbox).not.toHaveBeenCalled();
    expect(q('[data-lightbox-count]')?.textContent).toContain('2 of 2');
    expect(q<HTMLImageElement>('[data-lightbox-img]')?.getAttribute('src')).toBe(
      '/chats/c1/images/i-var/bytes',
    );
  });

  it('follows a store lightbox target change while mounted and opens the inspector', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i1', position: 1 }),
      makeImage({ id: 'i2', position: 2 }),
    ];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    mountLightbox();
    await flush();
    expect(q<HTMLImageElement>('[data-lightbox-img]')?.getAttribute('src')).toBe(
      '/chats/c1/images/i1/bytes',
    );

    mocks.media.lightbox = { chatId: 'c1', imageId: 'i2' };
    await flush();
    expect(q<HTMLImageElement>('[data-lightbox-img]')?.getAttribute('src')).toBe(
      '/chats/c1/images/i2/bytes',
    );

    q<HTMLButtonElement>('[data-lightbox-inspect]')!.click();
    await flush();
    expect(mocks.media.openInspector).toHaveBeenCalledWith('c1', 'i2');
    // Inspector opened over the lightbox: lightbox keyboard shortcuts pause.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    await flush();
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');
  });

  it('closes via the DialogContainer header Close using the store dialog', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 1 })];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    mountLightbox();
    await flush();

    expect(q('[data-lightbox-close]')).toBeNull();
    headerClose()!.click();
    await flush();
    expect(mocks.media.closeLightbox).toHaveBeenCalledTimes(1);
  });

  it('closes a popout lightbox without clearing the store dialog', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 1 })];
    mocks.media.lightbox = null;
    mountLightbox({ surfaceId: 'media.lightbox', chatId: 'c1', extra: { image: 'i1' } });
    await flush();

    headerClose()!.click();
    await flush();
    expect(mocks.media.closeLightbox).not.toHaveBeenCalled();
  });

  it('shows the missing placeholder with Retry and retries with a query nonce', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 1 })];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    mountLightbox();
    await flush();

    const img = q<HTMLImageElement>('[data-lightbox-img]');
    expect(img?.getAttribute('src')).toBe('/chats/c1/images/i1/bytes');
    img!.dispatchEvent(new Event('error'));
    await flush();

    expect(q('[data-lightbox-img]')).toBeNull();
    expect(q('[data-lightbox-missing]')?.textContent).toContain('Image unavailable');
    q<HTMLButtonElement>('[data-lightbox-retry]')!.click();
    await flush();
    expect(q<HTMLImageElement>('[data-lightbox-img]')?.getAttribute('src')).toBe(
      '/chats/c1/images/i1/bytes?retry=1',
    );
  });

  it('renders pending, error, cancelled, and missing-image states', async () => {
    mocks.media.lightbox = { chatId: 'c1', imageId: 'missing' };
    const missing = mountLightbox();
    await flush();
    expect(q('[data-lightbox-missing]')?.textContent).toContain('Image unavailable');
    expect(q('[data-lightbox-missing-close]')).toBeNull();
    expect(headerClose()).not.toBeNull();
    missing.unmount();
    await flush();

    mocks.chat.images = [
      makeImage({ id: 'i-queued', position: 1, status: 'queued' }),
      makeImage({ id: 'i-gen', position: 2, status: 'generating' }),
      makeImage({ id: 'i-error', position: 3, status: 'error', error: 'Provider failed' }),
      makeImage({ id: 'i-cancel', position: 4, status: 'cancelled' }),
    ];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i-queued' };
    const queued = mountLightbox();
    await flush();
    expect(q('[data-swipe-page="shown"] [data-lightbox-status]')?.textContent).toContain('Queued');
    queued.unmount();
    await flush();

    mocks.media.lightbox = { chatId: 'c1', imageId: 'i-gen' };
    const generating = mountLightbox();
    await flush();
    expect(q('[data-swipe-page="shown"] [data-lightbox-status]')?.textContent).toContain('Generating');
    generating.unmount();
    await flush();

    mocks.media.lightbox = { chatId: 'c1', imageId: 'i-error' };
    const errored = mountLightbox();
    await flush();
    expect(q('[data-swipe-page="shown"] [data-lightbox-error]')?.textContent).toContain('Provider failed');
    errored.unmount();
    await flush();

    mocks.media.lightbox = { chatId: 'c1', imageId: 'i-cancel' };
    const cancelled = mountLightbox();
    await flush();
    expect(q('[data-swipe-page="shown"] [data-lightbox-cancelled]')?.textContent).toContain('Image was cancelled.');
    cancelled.unmount();
    await flush();
  });

  it('ignores keys while another visible dialog sits above it and resumes when topmost', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-var', position: 2, variant_of: 'i-root' }),
    ];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i-root' };
    mountLightbox();
    await flush();

    const above = document.createElement('div');
    above.setAttribute('role', 'dialog');
    above.setAttribute('data-state', 'open');
    document.body.appendChild(above);
    try {
      const plus = new KeyboardEvent('keydown', {
        key: '+',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(plus);
      await flush();
      expect(plus.defaultPrevented).toBe(false);
      expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');

      const arrow = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(arrow);
      await flush();
      expect(arrow.defaultPrevented).toBe(false);
      expect(mocks.media.openLightbox).not.toHaveBeenCalled();
    } finally {
      above.remove();
    }

    const plus = new KeyboardEvent('keydown', {
      key: '+',
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(plus);
    await flush();
    expect(plus.defaultPrevented).toBe(true);
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('125%');

    const arrow = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(arrow);
    await flush();
    expect(arrow.defaultPrevented).toBe(true);
    expect(mocks.media.openLightbox).toHaveBeenCalledWith('c1', 'i-var');
  });

  it('ignores modified and IME keys, shields vendor Escape, and closes on exact Escape', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-var', position: 2, variant_of: 'i-root' }),
    ];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i-root' };
    mountLightbox();
    await flush();

    for (const init of [
      { key: '+', ctrlKey: true },
      { key: '+', metaKey: true },
      { key: '+', altKey: true },
      { key: '+', shiftKey: true },
      { key: 'ArrowRight', ctrlKey: true },
      { key: 'ArrowRight', metaKey: true },
      { key: 'ArrowRight', altKey: true },
    ]) {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      window.dispatchEvent(event);
      await flush();
      expect(event.defaultPrevented).toBe(false);
    }
    expect(q('[data-lightbox-zoom-level]')?.textContent).toContain('100%');
    expect(mocks.media.openLightbox).not.toHaveBeenCalled();

    for (const init of [
      { key: 'Escape', ctrlKey: true },
      { key: 'Escape', metaKey: true },
      { key: 'Escape', altKey: true },
      { key: 'Escape', shiftKey: true },
      { key: 'Escape', isComposing: true },
    ]) {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      window.dispatchEvent(event);
      await flush();
      expect(event.defaultPrevented).toBe(false);
      expect(mocks.media.closeLightbox).not.toHaveBeenCalled();
      expect(q('[role="dialog"]')).not.toBeNull();
    }

    const legacyEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacyEscape, 'keyCode', { value: 229 });
    window.dispatchEvent(legacyEscape);
    await flush();
    expect(legacyEscape.defaultPrevented).toBe(false);
    expect(mocks.media.closeLightbox).not.toHaveBeenCalled();

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(escape);
    await flush();
    expect(escape.defaultPrevented).toBe(true);
    expect(mocks.media.closeLightbox).toHaveBeenCalledTimes(1);
  });
});

describe('MediaLightbox turns', () => {
  const turn = (ordinal: number, rowId: string) => ({
    key: `t${ordinal}`,
    turnOrdinal: ordinal,
    boundary: { id: rowId },
    rows: [],
  });

  beforeEach(() => {
    mocks.chat.turns = [turn(1, 'r1'), turn(2, 'r2')];
    mocks.chat.images = [
      makeImage({ id: 'i1', position: 1, anchor_turn_id: 'r1' }),
      makeImage({ id: 'i2', position: 2, anchor_turn_id: 'r2' }),
      makeImage({ id: 'i3', position: 3, anchor_turn_id: 'r2' }),
    ];
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
  });

  it('steps between turns with pictures and lists the pictures of a turn', async () => {
    mountLightbox();
    await flush();
    expect(q('[data-lightbox-turn]')?.textContent?.trim()).toBe('Turn 1');
    expect(q<HTMLButtonElement>('[data-lightbox-turn-prev]')?.disabled).toBe(true);
    expect(q('[data-lightbox-strip]')).toBeNull();

    q<HTMLButtonElement>('[data-lightbox-turn-next]')?.click();
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenLastCalledWith('c1', 'i2');
    expect(q('[data-lightbox-turn]')?.textContent?.trim()).toBe('Turn 2');
    expect(q('[data-lightbox-strip]')?.querySelectorAll('li')).toHaveLength(2);
    expect(q<HTMLButtonElement>('[data-lightbox-turn-next]')?.disabled).toBe(true);
  });

  it('offers a jump to the turn', async () => {
    mountLightbox();
    await flush();
    expect(q('[data-lightbox-goto-turn]')).not.toBeNull();
  });
});
