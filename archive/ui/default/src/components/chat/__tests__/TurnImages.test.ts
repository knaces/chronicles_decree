// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { openVueTestPlugin } from './a11y-fixtures';
import type { ImageRow } from '@/stores';

const h = vi.hoisted(() => ({ media: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const media = reactive({
    imageUrl: (image: { id: string }, _chatId?: string | null) =>
      `/chats/c1/images/${image.id}/bytes`,
    openLightbox: vi.fn(),
  });
  const chat = reactive({
    activeChatId: 'c1',
    rowErrors: {} as Record<string, string>,
    regenerateImage: vi.fn(async () => ({ ok: true, value: 'mk' })),
  });
  h.media = media;
  return { useChatStore: () => chat, useMediaStore: () => media };
});

import TurnImages from '../TurnImages.vue';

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
    prompt: 'prompt',
    provider: '',
    revision: 1,
    seed: 0,
    status: 'ready',
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    width: 512,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('TurnImages lightbox variant grouping', () => {
  it('opens the lightbox with the variant group across statuses and the image index in it', async () => {
    const images = [
      makeImage({ id: 'i-root', position: 1, prompt: 'Root prompt' }),
      makeImage({ id: 'i-other', position: 2, prompt: 'Other prompt' }),
      makeImage({
        id: 'i-var1',
        position: 3,
        status: 'queued',
        prompt: 'Queued variant',
        variant_of: 'i-root',
      }),
      makeImage({ id: 'i-var2', position: 4, prompt: 'Variant prompt', variant_of: 'i-root' }),
    ];
    const wrapper = mount(TurnImages, {
      props: { images },
      global: { plugins: [openVueTestPlugin] },
    });

    const variantThumb = wrapper
      .findAll('.turn-images__thumb-img')
      .find((node) => node.attributes('alt') === 'Variant prompt');
    expect(variantThumb).toBeDefined();
    await variantThumb!.trigger('click');

    expect(h.media.openLightbox).toHaveBeenCalledTimes(1);
    const call = h.media.openLightbox.mock.calls[0] as [ImageRow[], number];
    expect(call[0].map((image) => image.id)).toEqual(['i-root', 'i-var1', 'i-var2']);
    expect(call[1]).toBe(2);

    // Root selection stays inside the variant group (unrelated image excluded).
    const rootThumb = wrapper
      .findAll('.turn-images__thumb-img')
      .find((node) => node.attributes('alt') === 'Root prompt');
    expect(rootThumb).toBeDefined();
    await rootThumb!.trigger('click');
    const rootCall = h.media.openLightbox.mock.calls[1] as [ImageRow[], number];
    expect(rootCall[0].map((image) => image.id)).toEqual(['i-root', 'i-var1', 'i-var2']);
    expect(rootCall[1]).toBe(0);
  });
});
