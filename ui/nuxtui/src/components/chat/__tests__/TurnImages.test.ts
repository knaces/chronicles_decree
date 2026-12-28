// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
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
  return { useJobsStore: () => mocks.jobs, useChatStore: () => chat, useMediaStore: () => media, useUiStateStore: () => ({ prefs: { appearance: { pictureSide: 'under', pictureSize: 24 } } }) };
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

async function mountImages(images: ImageRow[], props: { images: ImageRow[] } = { images }) {
  const child = mountInApp(TurnImages, { props });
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

/** Turns to the next picture until this one shows. */
async function turnTo(wrapper: ReturnType<typeof mountInApp>, id: string): Promise<DOMWrapper<Element>> {
  const shown = () => wrapper.find('[data-swipe-page="shown"] article');
  for (let step = 0; step < 10 && shown().attributes('data-image-id') !== id; step += 1) {
    await wrapper.find('button[aria-label="Next picture"]').trigger('click');
    await flush();
  }
  expect(shown().attributes('data-image-id')).toBe(id);
  return shown();
}

describe('TurnImages pictures of a turn', () => {
  it('shows a single picture whole, without arrows, in a box known before it loads', async () => {
    const wrapper = await mountImages([makeImage({ id: 'i-one', width: 1200, height: 800 })]);
    expect(wrapper.findAll('article')).toHaveLength(1);
    expect(wrapper.find('button[aria-label="Next picture"]').exists()).toBe(false);
    expect(wrapper.find<HTMLElement>('[data-image-tile]').element.style.aspectRatio).toBe('1200 / 800');
    expect(wrapper.find('article').attributes('aria-label')).toBe('Image Ready: Prompt i-one');
    expect(wrapper.findAll('input, textarea')).toHaveLength(0);
  });

  it('puts the versions of a picture next to each other and gives all pages one height', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-other', position: 2, width: 1600, height: 800 }),
      makeImage({ id: 'i-root', position: 1, width: 800, height: 1000 }),
      makeImage({ id: 'i-var', position: 3, width: 800, height: 1000, variant_of: 'i-root' }),
    ]);
    const heights = wrapper.findAll<HTMLElement>('article').map(({ element }) => element.parentElement!.style.aspectRatio);
    expect(new Set(heights)).toEqual(new Set(['0.8 / 1']));
    expect((await turnTo(wrapper, 'i-var')).attributes('aria-label')).toBe('Image Ready: Prompt i-var, version 2 of 2');
    await turnTo(wrapper, 'i-other');
    await turnTo(wrapper, 'i-root');
  });

  it('turns to a picture that is started, not to an older one that arrives', async () => {
    const images = [makeImage({ id: 'i-a', position: 1 }), makeImage({ id: 'i-b', position: 2 })];
    const props = reactive({ images });
    const wrapper = await mountImages(images, props);
    const show = async (next: ImageRow[]) => {
      props.images = next;
      await flush();
      return wrapper.find('[data-swipe-page="shown"] article').attributes('data-image-id');
    };
    await turnTo(wrapper, 'i-b');
    expect(await show([makeImage({ id: 'i-0', position: 0 }), ...images])).toBe('i-b');
    expect(await show([...images, makeImage({ id: 'i-new', position: 3, status: 'queued' })])).toBe('i-new');
  });

  it('opens the lightbox when an interactive ready tile is clicked', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Root prompt' }),
    ]);
    const article = wrapper.find('article[data-image-id="i-ready"]');
    const openButton = article.find<HTMLButtonElement>('button[aria-label*="lightbox"]');
    expect(openButton.exists()).toBe(true);
    expect(openButton.attributes('aria-label')).toContain('Ready');
    expect(openButton.attributes('aria-label')).toContain('Root prompt');
    await openButton.trigger('click');
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenCalledWith('c1', 'i-ready');
  });
});

describe('TurnImages statuses and missing retry', () => {
  it('shows how far a picture is and cancels it where it is made', async () => {
    const job = { id: 'j1', kind: 'image', state: 'running', image_id: 'i-gen', image_percent: 40 };
    mocks.jobs.jobs = [job];
    const wrapper = await mountImages([makeImage({ id: 'i-gen', position: 1, status: 'generating' })]);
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

    const queued = await turnTo(wrapper, 'i-queued');
    expect(queued.text()).toContain('Queued');
    expect(queued.find('[role="status"]').exists()).toBe(true);
    const generating = await turnTo(wrapper, 'i-gen');
    expect(generating.text()).toContain('Generating');

    const errored = await turnTo(wrapper, 'i-error');
    expect(errored.find('[role="alert"]').text()).toContain('Provider failed');

    expect((await turnTo(wrapper, 'i-cancel')).text()).toContain(
      'Image was cancelled.',
    );
  });
});

describe('TurnImages action menu', () => {
  it('regenerates with the image id, opens the inspector, and deletes single images after confirm', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Ready prompt' }),
    ]);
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
    const items = await openMenu(wrapper.find('article[data-image-id="i-root"]'));
    expect(items.map((item) => item.textContent?.trim())).not.toContain('Delete this version');
    menuItem(items, 'Delete all versions').click();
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

  it('deletes one version of a picture and keeps the others', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-var', position: 2, variant_of: 'i-root' }),
    ]);
    menuItem(await openMenu(await turnTo(wrapper, 'i-var')), 'Delete this version').click();
    await flush();
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.chat.deleteImage).toHaveBeenCalledWith('i-var', 1);
    expect(mocks.chat.deleteImageGroup).not.toHaveBeenCalled();
  });

  it('keeps the timeline delete confirm open with an inline error on failure', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-ready', position: 1, prompt: 'Ready prompt' }),
      makeImage({ id: 'i-root', position: 2, prompt: 'Root prompt' }),
      makeImage({ id: 'i-var', position: 3, prompt: 'Variant prompt', variant_of: 'i-root' }),
    ]);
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
    const rootMenu = await openMenu(await turnTo(wrapper, 'i-root'));
    menuItem(rootMenu, 'Delete all versions').click();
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
    for (const id of ['i-queued', 'i-gen']) {
      const article = await turnTo(wrapper, id);
      expect(article.find('button[aria-label="Image actions"]').attributes('title')).toContain('still generating');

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
    const errorItems = await openMenu(await turnTo(wrapper, 'i-error'));
    expect(menuItemDisabled(menuItem(errorItems, 'Regenerate'))).toBe(false);
    expect(menuItemDisabled(menuItem(errorItems, 'Delete'))).toBe(false);
    menuItem(errorItems, 'Regenerate').click();
    await flush();
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-error');

    // Ready rows regenerate immediately.
    const readyItems = await openMenu(await turnTo(wrapper, 'i-ready'));
    const readyRegenerate = menuItem(readyItems, 'Regenerate');
    expect(menuItemDisabled(readyRegenerate)).toBe(false);
    readyRegenerate.click();
    await flush();
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-ready');
  });
});
