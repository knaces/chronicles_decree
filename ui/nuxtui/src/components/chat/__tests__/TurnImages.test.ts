// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { DOMWrapper } from '@vue/test-utils';
import type { ImageRow } from '@/stores';

const mocks = vi.hoisted(() => ({ chat: null as any, media: null as any, jobs: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    activeChatId: 'c1' as string | null,
    imageError: null as { message: string } | null,
    imageUrl: (image: { id: string }, chatId?: string | null) =>
      `/chats/${chatId ?? chat.activeChatId}/images/${image.id}/bytes`,
    regenerateImage: vi.fn(async () => ({ ok: true, value: 'mk' })),
    deleteImage: vi.fn(async () => true),
    deleteImageGroup: vi.fn(async () => ['i-root', 'i-var']),
  });
  const media = reactive({
    lightbox: null as { chatId: string; imageId: string } | null,
    inspector: null as { chatId: string; imageId: string } | null,
    collapsedGroups: {} as Record<string, true>,
    openLightbox: vi.fn((chatId: string, imageId: string) => {
      media.lightbox = { chatId, imageId };
    }),
    closeLightbox: vi.fn(),
    openInspector: vi.fn((chatId: string, imageId: string) => {
      media.inspector = { chatId, imageId };
    }),
    closeInspector: vi.fn(),
    isGroupCollapsed: vi.fn(() => false),
    toggleGroup: vi.fn(),
  });
  mocks.chat = chat;
  mocks.jobs = { jobs: [], cancelJob: vi.fn(async () => ({ ok: true })) };
  mocks.media = media;
  return { useJobsStore: () => mocks.jobs, useChatStore: () => chat, useMediaStore: () => media };
});

import TurnImages from '../TurnImages.vue';
import { mountInApp } from '@/components/container/__tests__/mount';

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

async function mountImages(images: ImageRow[]) {
  const child = mountInApp(TurnImages, { props: { images } });
  await flushPromises();
  await nextTick();
  return child;
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

async function openMenu(article: DOMWrapper<Element>): Promise<HTMLElement[]> {
  const trigger = article.find<HTMLButtonElement>('button[aria-label="Image actions"]');
  expect(trigger.exists()).toBe(true);
  await trigger.trigger('click');
  await flush();
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function menuItem(items: HTMLElement[], label: string): HTMLElement {
  const found = items.find((item) => (item.textContent ?? '').trim() === label);
  expect(found, `menu item ${label}`).toBeDefined();
  return found as HTMLElement;
}

function menuItemDisabled(item: HTMLElement): boolean {
  return item.getAttribute('aria-disabled') === 'true' || item.hasAttribute('data-disabled');
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chat.activeChatId = 'c1';
  mocks.chat.imageError = null;
  mocks.chat.regenerateImage = vi.fn(async () => ({ ok: true, value: 'mk' }));
  mocks.chat.deleteImage = vi.fn(async () => true);
  mocks.chat.deleteImageGroup = vi.fn(async () => ['i-root', 'i-var']);
  mocks.media.lightbox = null;
  mocks.media.inspector = null;
  mocks.media.openLightbox = vi.fn((chatId: string, imageId: string) => {
    mocks.media.lightbox = { chatId, imageId };
  });
  mocks.media.openInspector = vi.fn((chatId: string, imageId: string) => {
    mocks.media.inspector = { chatId, imageId };
  });
});

describe('TurnImages card structure and grouping', () => {
  it('renders a collapsible card with root-count label, grouped variant cards, and read-only prompt captions', async () => {
    const images = [
      makeImage({ id: 'i-other', position: 2, prompt: 'Other prompt' }),
      makeImage({ id: 'i-root', position: 1, prompt: 'Root prompt' }),
      makeImage({ id: 'i-var', position: 3, prompt: 'Variant prompt', variant_of: 'i-root' }),
      makeImage({ id: 'i-queued-var', position: 4, status: 'queued', prompt: 'Queued variant', variant_of: 'i-root' }),
    ];
    const wrapper = await mountImages(images);

    expect(wrapper.find('[data-turn-images]').exists()).toBe(true);
    const expand = wrapper.find('[data-turn-images-toggle]');
    expect(expand.exists()).toBe(true);
    expect(expand.text()).toContain('Images (4)');
    expect(expand.attributes('aria-expanded')).toBe('false');
    expect(expand.attributes('aria-label')).toContain('Images (4)');
    expect(expand.attributes('aria-label')).toContain('Expand');
    // Collapsed preview strip: one preview per variant group.
    expect(wrapper.findAll('[role="list"][aria-label="Image previews"] [role="listitem"]')).toHaveLength(2);

    await expand.trigger('click');
    await flush();

    const collapse = wrapper.find('[data-turn-images-toggle]');
    expect(collapse.exists()).toBe(true);
    expect(collapse.text()).toContain('Images (4)');
    expect(collapse.attributes('aria-expanded')).toBe('true');
    expect(collapse.attributes('aria-label')).toContain('Images (4)');
    expect(collapse.attributes('aria-label')).toContain('Collapse');
    expect(wrapper.findAll('[role="list"][aria-label="Image previews"]')).toHaveLength(0);

    const articles = wrapper.findAll('article[data-image-id]');
    expect(articles.map((node) => node.attributes('data-image-id'))).toEqual(['i-root', 'i-other']);
    expect(articles[0]!.attributes('data-turn-image-group')).toBe('i-root');
    expect(articles[0]!.text()).toContain('Ready');
    expect(articles[0]!.text()).toContain('scene');
    expect(articles[0]!.text()).toContain('Root prompt');
    expect(articles[0]!.find('[data-turn-image-count]').text()).toContain('1/3');
    expect(articles[0]!.find<HTMLImageElement>('img').attributes('src')).toBe(
      '/chats/c1/images/i-root/bytes',
    );
    expect(articles[1]!.find('[data-turn-image-count]').exists()).toBe(false);
    expect(articles[1]!.text()).toContain('Other prompt');

    // Prompt is metadata caption only: no editable fields anywhere in the card.
    expect(wrapper.findAll('input')).toHaveLength(0);
    expect(wrapper.findAll('textarea')).toHaveLength(0);

    await collapse.trigger('click');
    await flush();
    const collapsedAgain = wrapper.find('[data-turn-images-toggle]');
    expect(collapsedAgain.exists()).toBe(true);
    expect(collapsedAgain.attributes('aria-expanded')).toBe('false');
    expect(collapsedAgain.attributes('aria-label')).toContain('Images (4)');
    expect(wrapper.findAll('[role="list"][aria-label="Image previews"] [role="listitem"]')).toHaveLength(2);
  });

  it('opens the lightbox when an interactive ready tile is clicked', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Root prompt' }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    const article = wrapper.find('article[data-image-id="i-ready"]');
    const openButton = article.find<HTMLButtonElement>('button[aria-label*="lightbox"]');
    expect(openButton.exists()).toBe(true);
    expect(openButton.attributes('aria-label')).toContain('Ready');
    expect(openButton.attributes('aria-label')).toContain('Root prompt');
    await openButton.trigger('click');
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenCalledWith('c1', 'i-ready');
  });

  it('steps variants with prev/next arrows, wraps, and updates the active tile and counter', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-root', position: 1, prompt: 'Root prompt' }),
      makeImage({ id: 'i-var1', position: 2, prompt: 'Variant one', variant_of: 'i-root' }),
      makeImage({ id: 'i-var2', position: 3, prompt: 'Variant two', variant_of: 'i-root' }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    const activeArticle = () => wrapper.find('article[data-image-id]');
    expect(activeArticle().attributes('data-image-id')).toBe('i-root');
    expect(activeArticle().find('[data-turn-image-count]').text()).toContain('1/3');

    await wrapper.find('button[aria-label="Next variant"]').trigger('click');
    await flush();
    expect(activeArticle().attributes('data-image-id')).toBe('i-var1');
    expect(activeArticle().find('[data-turn-image-count]').text()).toContain('2/3');
    expect(activeArticle().find<HTMLImageElement>('[data-swipe-page="shown"] img').attributes('src')).toBe(
      '/chats/c1/images/i-var1/bytes',
    );

    await wrapper.find('button[aria-label="Next variant"]').trigger('click');
    await flush();
    expect(activeArticle().attributes('data-image-id')).toBe('i-var2');
    expect(activeArticle().find('[data-turn-image-count]').text()).toContain('3/3');

    await wrapper.find('button[aria-label="Next variant"]').trigger('click');
    await flush();
    expect(activeArticle().attributes('data-image-id')).toBe('i-root');
    expect(activeArticle().find('[data-turn-image-count]').text()).toContain('1/3');

    await wrapper.find('button[aria-label="Previous variant"]').trigger('click');
    await flush();
    expect(activeArticle().attributes('data-image-id')).toBe('i-var2');
    expect(activeArticle().find('[data-turn-image-count]').text()).toContain('3/3');
  });
});

describe('TurnImages statuses and missing retry', () => {
  it('shows how far a picture is and cancels it where it is made', async () => {
    const job = { id: 'j1', kind: 'image', state: 'running', image_id: 'i-gen', image_percent: 40 };
    mocks.jobs.jobs = [job];
    const wrapper = await mountImages([makeImage({ id: 'i-gen', position: 1, status: 'generating' })]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();
    expect(wrapper.find('[data-image-progress]').text()).toBe('40% done');
    await wrapper.find('[data-image-cancel]').trigger('click');
    expect(mocks.jobs.cancelJob).toHaveBeenCalledWith(job);
    mocks.jobs.jobs = [];
  });

  it('renders state placeholders, error message, and retries missing bytes with a nonce', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Ready prompt' }),
      makeImage({ id: 'i-queued', position: 2, status: 'queued' }),
      makeImage({ id: 'i-gen', position: 3, status: 'generating' }),
      makeImage({ id: 'i-error', position: 4, status: 'error', error: 'Provider failed' }),
      makeImage({ id: 'i-cancel', position: 5, status: 'cancelled' }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    const ready = wrapper.find('article[data-image-id="i-ready"]');
    expect(ready.find<HTMLImageElement>('img').attributes('src')).toBe(
      '/chats/c1/images/i-ready/bytes',
    );
    await ready.find('img').trigger('error');
    await flush();
    expect(ready.text()).toContain('Image unavailable');
    const retry = ready.find<HTMLButtonElement>('[data-image-retry]');
    expect(retry.exists()).toBe(true);
    await retry.trigger('click');
    await flush();
    expect(wrapper.find('article[data-image-id="i-ready"] img').attributes('src')).toBe(
      '/chats/c1/images/i-ready/bytes?retry=1',
    );

    const queued = wrapper.find('article[data-image-id="i-queued"]');
    expect(queued.text()).toContain('Queued');
    expect(queued.find('[role="status"]').exists()).toBe(true);
    const generating = wrapper.find('article[data-image-id="i-gen"]');
    expect(generating.text()).toContain('Generating');

    const errored = wrapper.find('article[data-image-id="i-error"]');
    expect(errored.find('[role="alert"]').text()).toContain('Provider failed');

    expect(wrapper.find('article[data-image-id="i-cancel"]').text()).toContain(
      'Image was cancelled.',
    );
  });
});

describe('TurnImages action menu', () => {
  it('regenerates with the image id, opens the inspector, and deletes single images after confirm', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Ready prompt' }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    const article = () => wrapper.find('article[data-image-id="i-ready"]');

    let items = await openMenu(article());
    menuItem(items, 'Regenerate').click();
    await flush();
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-ready');
    expect(wrapper.find('[data-turn-images-action-error]').exists()).toBe(false);

    items = await openMenu(article());
    menuItem(items, 'Edit generation').click();
    await flush();
    expect(mocks.media.openInspector).toHaveBeenCalledWith('c1', 'i-ready');

    items = await openMenu(article());
    menuItem(items, 'Delete').click();
    await flush();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      'Delete image i-ready? This cannot be undone.',
    );
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.chat.deleteImage).toHaveBeenCalledWith('i-ready', 1);
    expect(mocks.chat.deleteImageGroup).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('replaces a picture in place only after the loss is confirmed', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Ready prompt' }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    const items = await openMenu(wrapper.find('article[data-image-id="i-ready"]'));
    menuItem(items, 'Replace picture').click();
    await flush();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      'The old picture is lost',
    );
    expect(mocks.chat.regenerateImage).not.toHaveBeenCalled();
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-ready', {}, true);
  });

  it('confirms variant group delete with a live count and calls deleteImageGroup', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-root', position: 1, prompt: 'Root prompt' }),
      makeImage({ id: 'i-var', position: 2, prompt: 'Variant prompt', variant_of: 'i-root' }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    const items = await openMenu(wrapper.find('article[data-image-id="i-root"]'));
    menuItem(items, 'Delete').click();
    await flush();
    const dialogText = document.body.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(dialogText).toContain(
      'Delete 2 images in variant group i-root? This cannot be undone.',
    );
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.chat.deleteImageGroup).toHaveBeenCalledWith('i-root', 1);
    expect(mocks.chat.deleteImage).not.toHaveBeenCalled();
  });

  it('keeps the timeline delete confirm open with an inline error on failure', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Ready prompt' }),
      makeImage({ id: 'i-root', position: 2, prompt: 'Root prompt' }),
      makeImage({ id: 'i-var', position: 3, prompt: 'Variant prompt', variant_of: 'i-root' }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    const readyMenu = await openMenu(wrapper.find('article[data-image-id="i-ready"]'));
    menuItem(readyMenu, 'Delete').click();
    await flush();
    mocks.chat.deleteImage.mockResolvedValueOnce(false);
    mocks.chat.imageError = { message: 'image delete blocked' };
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent,
    ).toContain('image delete blocked');
    expect(mocks.chat.deleteImage).toHaveBeenCalledWith('i-ready', 1);
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();

    mocks.chat.imageError = null;
    const rootMenu = await openMenu(wrapper.find('article[data-image-id="i-root"]'));
    menuItem(rootMenu, 'Delete').click();
    await flush();
    mocks.chat.deleteImageGroup.mockResolvedValueOnce(null);
    mocks.chat.imageError = { message: 'group delete blocked' };
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent,
    ).toContain('group delete blocked');
    expect(mocks.chat.deleteImageGroup).toHaveBeenCalledWith('i-root', 1);
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('disables regenerate and delete for active rows with a hint while allowing Edit generation', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-queued', position: 1, status: 'queued' }),
      makeImage({ id: 'i-gen', position: 2, status: 'generating' }),
      makeImage({ id: 'i-error', position: 3, status: 'error', error: 'Provider failed' }),
      makeImage({ id: 'i-ready', position: 4 }),
    ]);
    await wrapper.find('[data-turn-images-toggle]').trigger('click');
    await flush();

    for (const id of ['i-queued', 'i-gen']) {
      const article = wrapper.find(`article[data-image-id="${id}"]`);
      const hint = article.find('[data-turn-image-active-hint]');
      expect(hint.exists()).toBe(true);
      expect(hint.text()).toContain('Image is still generating');
      const trigger = article.find('button[aria-label="Image actions"]');
      expect(trigger.attributes('aria-describedby')).toBe(hint.attributes('id'));

      const items = await openMenu(article);
      expect(menuItemDisabled(menuItem(items, 'Regenerate'))).toBe(true);
      expect(menuItemDisabled(menuItem(items, 'Delete'))).toBe(true);
      expect(menuItemDisabled(menuItem(items, 'Edit generation'))).toBe(false);
      menuItem(items, 'Edit generation').click();
      await flush();
      expect(mocks.media.openInspector).toHaveBeenLastCalledWith('c1', id);
    }
    expect(mocks.chat.regenerateImage).not.toHaveBeenCalled();
    expect(mocks.chat.deleteImage).not.toHaveBeenCalled();

    // Error rows allow all actions (mutations are not blocked while not active).
    const errorItems = await openMenu(wrapper.find('article[data-image-id="i-error"]'));
    expect(menuItemDisabled(menuItem(errorItems, 'Regenerate'))).toBe(false);
    expect(menuItemDisabled(menuItem(errorItems, 'Delete'))).toBe(false);
    menuItem(errorItems, 'Regenerate').click();
    await flush();
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-error');

    // Ready rows regenerate immediately.
    const readyItems = await openMenu(wrapper.find('article[data-image-id="i-ready"]'));
    const readyRegenerate = menuItem(readyItems, 'Regenerate');
    expect(menuItemDisabled(readyRegenerate)).toBe(false);
    readyRegenerate.click();
    await flush();
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-ready');
  });
});
