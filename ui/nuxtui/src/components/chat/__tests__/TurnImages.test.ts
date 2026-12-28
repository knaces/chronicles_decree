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

type Wrapper = ReturnType<typeof mountInApp>;
const action = (wrapper: Wrapper, name: string) =>
  shown(wrapper).find<HTMLButtonElement>(`[data-turn-image-actions] button[aria-label="${name}"]`);

async function press(wrapper: Wrapper, name: string): Promise<void> {
  await action(wrapper, name).trigger('click');
  await flush();
}

function menuItem(label: string): HTMLElement {
  const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const found = items.find((item) => (item.textContent ?? '').trim() === label);
  expect(found, `menu item ${label}`).toBeDefined();
  return found as HTMLElement;
}

async function confirm(): Promise<void> {
  document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
  await flush();
}
const dialog = () => document.body.querySelector('[role="dialog"]');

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

const shown = (wrapper: Wrapper): DOMWrapper<Element> => {
  const page = wrapper.find('[data-swipe-page="shown"] article');
  return page.exists() ? page : wrapper.find('article');
};
const shownId = (wrapper: Wrapper) => shown(wrapper).attributes('data-image-id');

/** Turns to a picture with its arrows. */
async function pick(wrapper: Wrapper, id: string): Promise<DOMWrapper<Element>> {
  for (const name of ['Previous picture', 'Next picture']) {
    for (let step = 0; step < 10 && shownId(wrapper) !== id; step += 1) {
      const arrow = wrapper.find<HTMLButtonElement>(`button[aria-label="${name}"]`);
      if (!arrow.exists() || arrow.element.disabled) break;
      await arrow.trigger('click');
      await flush();
    }
  }
  expect(shownId(wrapper)).toBe(id);
  return shown(wrapper);
}

describe('TurnImages pictures of a turn', () => {
  it('shows a single picture whole, in a box known before it loads', async () => {
    const wrapper = await mountImages([makeImage({ id: 'i-one', width: 1200, height: 800 })]);
    expect(wrapper.findAll('article')).toHaveLength(1);
    expect(wrapper.find('button[aria-label="Next picture"]').exists()).toBe(false);
    expect(wrapper.find<HTMLElement>('[data-image-tile]').element.style.aspectRatio).toBe('1200 / 800');
    expect(wrapper.find('article').attributes('aria-label')).toBe('Image Ready: Prompt i-one');
    expect(wrapper.findAll('input, textarea')).toHaveLength(0);
  });

  it('has all pictures in one row, the versions of one next to each other', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-other', position: 2 }),
      makeImage({ id: 'i-var', position: 3, variant_of: 'i-root' }),
      makeImage({ id: 'i-bad', position: 4, variant_of: 'i-root', status: 'error' }),
    ]);
    // The newest version that came out shows first.
    expect(shown(wrapper).attributes('aria-label')).toBe('Image Ready: Prompt i-var, version 2 of 3');
    await wrapper.get('button[aria-label="Previous picture"]').trigger('click');
    await flush();
    expect(shownId(wrapper)).toBe('i-root');
    // Only the arrow after the last of all makes a new one, of the picture shown.
    const more = () => wrapper.find('button[aria-label^="Make another version"]');
    expect(more().exists()).toBe(false);
    await pick(wrapper, 'i-other');
    await more().trigger('click', { detail: 1 });
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-other');
  });

  it('makes another version with the arrow after the last one, and only once', async () => {
    let answer = (_: unknown): void => undefined;
    mocks.chat.regenerateImage = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    const wrapper = await mountImages([makeImage({ id: 'i-one' })]);
    const arrow = () => wrapper.find('button[aria-label^="Make another version of this picture"]');
    await arrow().trigger('click', { detail: 1 });
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-one');
    expect(arrow().exists()).toBe(false);
    expect(action(wrapper, 'Regenerate picture').element.disabled).toBe(true);
    answer({ ok: false, reason: 'Provider busy' });
    await flush();
    expect(arrow().exists()).toBe(true);
    expect(wrapper.get('[data-turn-images-action-error]').text()).toContain('Provider busy');
  });

  it('turns to a picture that is started, not to an older one that arrives', async () => {
    const images = [makeImage({ id: 'i-a', position: 1 }), makeImage({ id: 'i-b', position: 2 })];
    const props = reactive({ images });
    const wrapper = await mountImages(images, props);
    const show = async (next: ImageRow[]) => {
      props.images = next;
      await flush();
      return shownId(wrapper);
    };
    await pick(wrapper, 'i-b');
    expect(await show([makeImage({ id: 'i-0', position: 0 }), ...images])).toBe('i-b');
    expect(await show([...images, makeImage({ id: 'i-new', position: 3, status: 'queued', variant_of: 'i-a' })])).toBe('i-new');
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
    const ready = await pick(wrapper, 'i-ready');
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

    const queued = await pick(wrapper, 'i-queued');
    expect(queued.text()).toContain('Queued');
    expect(queued.find('[role="status"]').exists()).toBe(true);
    const generating = await pick(wrapper, 'i-gen');
    expect(generating.text()).toContain('Generating');

    const errored = await pick(wrapper, 'i-error');
    expect(errored.find('[role="alert"]').text()).toContain('Provider failed');

    expect((await pick(wrapper, 'i-cancel')).text()).toContain(
      'Image was cancelled.',
    );
  });
});

describe('TurnImages actions', () => {
  it('regenerates, opens the prompt to change it, shows details and deletes after a question', async () => {
    const wrapper = await mountImages([makeImage({ id: 'i-ready' })]);
    await press(wrapper, 'Regenerate picture');
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-ready');
    expect(wrapper.find('[data-turn-images-action-error]').exists()).toBe(false);
    await press(wrapper, 'Regenerate with changes');
    expect(mocks.media.openInspector).toHaveBeenLastCalledWith('c1', 'i-ready', 'regenerate');
    await press(wrapper, 'Picture details');
    expect(mocks.media.openInspector).toHaveBeenLastCalledWith('c1', 'i-ready', undefined);
    await press(wrapper, 'Delete picture');
    expect(dialog()?.textContent).toContain('Delete image i-ready? This cannot be undone.');
    await confirm();
    expect(mocks.chat.deleteImage).toHaveBeenCalledWith('i-ready', 1);
    expect(mocks.chat.deleteImageGroup).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it('deletes one version or all of them; the first goes only with all', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-var', position: 2, variant_of: 'i-root' }),
    ]);
    await press(wrapper, 'Delete picture');
    menuItem('Delete this version').click();
    await flush();
    await confirm();
    expect(mocks.chat.deleteImage).toHaveBeenCalledWith('i-var', 1);

    await wrapper.get('button[aria-label="Previous picture"]').trigger('click');
    await flush();
    await press(wrapper, 'Delete picture');
    expect(document.body.textContent).not.toContain('Delete this version');
    menuItem('Delete all versions').click();
    await flush();
    expect(dialog()?.textContent).toContain('Delete 2 images in variant group i-root? This cannot be undone.');
    mocks.chat.deleteImageGroup.mockResolvedValueOnce(null);
    mocks.chat.imageError = { message: 'group delete blocked' };
    await confirm();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('group delete blocked');
    await confirm();
    expect(mocks.chat.deleteImageGroup).toHaveBeenLastCalledWith('i-root', 1);
  });

  it('keeps the question open with the reason when a delete fails', async () => {
    const wrapper = await mountImages([makeImage({ id: 'i-ready' })]);
    await press(wrapper, 'Delete picture');
    mocks.chat.deleteImage.mockResolvedValueOnce(false);
    mocks.chat.imageError = { message: 'image delete blocked' };
    await confirm();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('image delete blocked');
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(dialog()).toBeNull();
  });

  it('lets a picture being made only show its details, and one that failed be made again', async () => {
    const wrapper = await mountImages([
      makeImage({ id: 'i-queued', position: 1, status: 'queued' }),
      makeImage({ id: 'i-error', position: 2, status: 'error', error: 'Provider failed' }),
    ]);
    for (const name of ['Regenerate picture', 'Regenerate with changes', 'Delete picture']) {
      expect(action(wrapper, name).element.disabled).toBe(true);
      expect(action(wrapper, name).attributes('title')).toContain('still generating');
    }
    expect(action(wrapper, 'Picture details').element.disabled).toBe(false);
    await pick(wrapper, 'i-error');
    await press(wrapper, 'Regenerate picture');
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i-error');
  });
});
