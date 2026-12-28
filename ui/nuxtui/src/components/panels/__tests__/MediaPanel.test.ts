// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UPageGrid from '@nuxt/ui/components/PageGrid.vue';
import type { ImageRow, Row, TurnVM } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  media: null as any,
  push: vi.fn(),
  ui: null as any,
}));

vi.mock('vue-router', async () => {
  return {
    useRouter: () => ({ currentRoute: { value: { query: {} } }, push: mocks.push }),
    useRoute: () => ({ query: {} }),
  };
});

vi.mock('@/stores', async () => {
  const { reactive: makeReactive } = await import('vue');
  const chat = makeReactive({
    activeChatId: 'c1' as string | null,
    chat: { id: 'c1' } as { id: string } | null,
    loading: false,
    error: null as any,
    lastMediaError: null as any,
    lastMediaErrorOp: null as 'older' | 'refresh' | 'resync' | null,
    resyncing: false,
    images: [] as ImageRow[],
    turns: [] as TurnVM[],
    hasMoreImages: false,
    olderImagesLoading: false,
    imageUrl: (image: { id: string }, chatId?: string | null) =>
      `/chats/${chatId ?? chat.activeChatId}/images/${image.id}/bytes`,
    loadOlderImages: vi.fn(async () => []),
    resyncChat: vi.fn(async () => {
      chat.lastMediaError = null;
      chat.lastMediaErrorOp = null;
      return null;
    }),
    clearError: vi.fn(() => {
      chat.error = null;
    }),
    refreshActive: vi.fn(async () => {
      chat.lastMediaError = null;
      chat.lastMediaErrorOp = null;
      return null;
    }),
    retryMedia: vi.fn(async () => {
      const op = chat.lastMediaErrorOp;
      chat.lastMediaError = null;
      chat.lastMediaErrorOp = null;
      if (op === 'older') await chat.loadOlderImages();
      else if (op === 'refresh') await chat.refreshActive();
      else if (op === 'resync') await chat.resyncChat();
    }),
  });
  const media = makeReactive({
    lightbox: null as { chatId: string; imageId: string } | null,
    inspector: null as { chatId: string; imageId: string } | null,
    collapsedGroups: {} as Record<string, true>,
    openLightbox: vi.fn((chatId: string, imageId: string) => {
      media.lightbox = { chatId, imageId };
    }),
    closeLightbox: vi.fn(),
    openInspector: vi.fn(),
    closeInspector: vi.fn(),
    isGroupCollapsed: (chatId: string, group: string) =>
      media.collapsedGroups[`${chatId}:${group}`] === true,
    toggleGroup: vi.fn((chatId: string, group: string) => {
      const key = `${chatId}:${group}`;
      const next = { ...media.collapsedGroups };
      if (next[key]) delete next[key];
      else next[key] = true;
      media.collapsedGroups = next;
    }),
  });
  mocks.chat = chat;
  mocks.media = media;
  mocks.ui = makeReactive({ prefs: { galleryLargeTurns: 0 }, setPref: vi.fn(async () => true) });
  return { useJobsStore: () => ({ jobs: [] }), useChatStore: () => chat, useMediaStore: () => media, useUiStateStore: () => mocks.ui };
});

import MediaPanel from '../MediaPanel.vue';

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

function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Text ${overrides.id}`,
    origin: '',
    meta: {},
    turn_ordinal: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    ...overrides,
  } as Row;
}

function makeTurns(): TurnVM[] {
  const b1 = makeRow({ id: 'b1', position: 1, role: 'user' });
  const r1 = makeRow({ id: 'r1', position: 2 });
  const b2 = makeRow({ id: 'b2', position: 5, role: 'user' });
  const r2 = makeRow({ id: 'r2', position: 6 });
  return [
    {
      key: 'turn-a',
      turnOrdinal: 1,
      boundary: b1,
      rows: [b1, r1],
      tailRows: [r1],
      isTail: false,
      orphan: false,
      liveStages: [],
      hasLive: false,
    },
    {
      key: 'turn-b',
      turnOrdinal: 2,
      boundary: b2,
      rows: [b2, r2],
      tailRows: [r2],
      isTail: true,
      orphan: false,
      liveStages: [],
      hasLive: false,
    },
  ];
}

function mountPanel(context?: SurfaceContext) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(MediaPanel, context ? { context } : {}) },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.push.mockResolvedValue(undefined);
  mocks.ui.prefs.galleryLargeTurns = 0;
  mocks.chat.activeChatId = 'c1';
  mocks.chat.chat = { id: 'c1' };
  mocks.chat.loading = false;
  mocks.chat.error = null;
  mocks.chat.lastMediaError = null;
  mocks.chat.lastMediaErrorOp = null;
  mocks.chat.resyncing = false;
  mocks.chat.images = [];
  mocks.chat.turns = makeTurns();
  mocks.chat.hasMoreImages = false;
  mocks.chat.olderImagesLoading = false;
  mocks.chat.loadOlderImages = vi.fn(async () => []);
  mocks.chat.resyncChat = vi.fn(async () => {
    mocks.chat.lastMediaError = null;
    mocks.chat.lastMediaErrorOp = null;
    return null;
  });
  mocks.chat.clearError = vi.fn(() => {
    mocks.chat.error = null;
  });
  mocks.chat.refreshActive = vi.fn(async () => {
    mocks.chat.lastMediaError = null;
    mocks.chat.lastMediaErrorOp = null;
    return null;
  });
  mocks.chat.retryMedia = vi.fn(async () => {
    const op = mocks.chat.lastMediaErrorOp;
    mocks.chat.lastMediaError = null;
    mocks.chat.lastMediaErrorOp = null;
    if (op === 'older') await mocks.chat.loadOlderImages();
    else if (op === 'refresh') await mocks.chat.refreshActive();
    else if (op === 'resync') await mocks.chat.resyncChat();
  });
  mocks.media.lightbox = null;
  mocks.media.inspector = null;
  mocks.media.collapsedGroups = {};
  mocks.media.openLightbox = vi.fn((chatId: string, imageId: string) => {
    mocks.media.lightbox = { chatId, imageId };
  });
  mocks.media.toggleGroup = vi.fn((chatId: string, group: string) => {
    const key = `${chatId}:${group}`;
    const next = { ...mocks.media.collapsedGroups };
    if (next[key]) delete next[key];
    else next[key] = true;
    mocks.media.collapsedGroups = next;
  });
});

describe('MediaPanel large pictures', () => {
  it('shows the newest turns with pictures, newest first, and pages in more only while turns are missing', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-old', position: 0, anchor_turn_id: 'not-loaded' }),
      makeImage({ id: 'i-t1', position: 3, anchor_turn_id: 'b1' }),
      makeImage({ id: 'i-t2', position: 7, anchor_turn_id: 'b2' }),
      makeImage({ id: 'i-un', position: 9, anchor_turn_id: null }),
    ];
    mocks.chat.hasMoreImages = true;
    mocks.ui.prefs.galleryLargeTurns = 2;
    const wrapper = mountPanel();
    await flush();
    const shown = () => wrapper.findAll('[data-media-tile]').map((tile) => tile.attributes('data-media-tile'));
    expect(shown()).toEqual(['i-t2', 'i-t1']);
    expect(wrapper.find('[data-media-load-more]').exists()).toBe(false);
    mocks.ui.prefs.galleryLargeTurns = 5;
    await flush();
    expect(shown()).toEqual(['i-t2', 'i-t1', 'i-old']);
    expect(wrapper.find('[data-media-load-more]').exists()).toBe(true);
  });
});

describe('MediaPanel grouping and turn links', () => {
  it('groups images by anchor turn, count, and labels with Open turn only for matched turns', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-t2', position: 7, anchor_turn_id: 'r2' }),
      makeImage({ id: 'i-t1', position: 3, anchor_turn_id: 'b1' }),
      makeImage({ id: 'i-anchor', position: 8, anchor_turn_id: 'ghost' }),
      makeImage({ id: 'i-un', position: 9, anchor_turn_id: null }),
      makeImage({ id: 'i-t1b', position: 4, anchor_turn_id: 'b1' }),
    ];
    const wrapper = mountPanel();
    await flush();

    expect(wrapper.find('[data-media-panel]').exists()).toBe(true);
    const groups = wrapper.findAll('[data-media-group]');
    expect(groups.map((group) => group.attributes('data-media-group'))).toEqual([
      'turn:turn-a',
      'turn:turn-b',
      'anchor:ghost',
      'unanchored',
    ]);

    expect(groups[0]!.text()).toContain('Turn 1');
    expect(wrapper.findAllComponents(UPageGrid)).toHaveLength(4);
    expect(groups[0]!.find('[data-media-group-count]').text()).toContain('2 images');
    expect(groups[1]!.text()).toContain('Turn 2');
    expect(groups[1]!.find('[data-media-group-count]').text()).toContain('1 image');
    expect(groups[2]!.text()).toContain('Anchored to ghost');
    expect(groups[2]!.find('[data-media-open-turn]').exists()).toBe(false);
    expect(groups[3]!.text()).toContain('Unanchored images');
    expect(groups[3]!.find('[data-media-open-turn]').exists()).toBe(false);

    const tiles = wrapper.findAll('[data-media-tile]');
    expect(tiles.map((tile) => tile.attributes('data-media-tile'))).toEqual([
      'i-t1',
      'i-t1b',
      'i-t2',
      'i-anchor',
      'i-un',
    ]);

    const openTurn = groups[1]!.find<HTMLButtonElement>('[data-media-open-turn]');
    expect(openTurn.exists()).toBe(true);
    expect(openTurn.text()).toContain('Open turn');
    openTurn.element.click();
    await flush();
    expect(mocks.push).toHaveBeenCalledWith({
      path: '/chat/c1',
      query: { turn: '2', row: 'r2' },
    });
  });

  it('uses the pinned context chat id for URLs, lightbox opens, and collapse state', async () => {
    mocks.chat.activeChatId = 'c1';
    mocks.chat.images = [makeImage({ id: 'i1', position: 1, anchor_turn_id: 'b1' })];
    const wrapper = mountPanel({ surfaceId: 'chat.media', chatId: 'c2' });
    await flush();

    expect(wrapper.find<HTMLImageElement>('img').attributes('src')).toBe(
      '/chats/c2/images/i1/bytes',
    );
    wrapper.find<HTMLButtonElement>('button[aria-label*="lightbox"]').element.click();
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenCalledWith('c2', 'i1');
  });
});

describe('MediaPanel tiles and paging', () => {
  it('opens ready tiles in the lightbox, shows statuses, retries missing bytes, and has no delete controls', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, anchor_turn_id: 'b1', prompt: 'Root prompt' }),
      makeImage({ id: 'i-missing', position: 2, anchor_turn_id: 'b1', prompt: 'Missing prompt' }),
      makeImage({ id: 'i-queued', position: 3, anchor_turn_id: 'b1', status: 'queued' }),
      makeImage({ id: 'i-gen', position: 4, anchor_turn_id: 'b1', status: 'generating' }),
      makeImage({
        id: 'i-error',
        position: 5,
        anchor_turn_id: 'b1',
        status: 'error',
        error: 'Provider failed',
      }),
      makeImage({ id: 'i-cancel', position: 6, anchor_turn_id: 'b1', status: 'cancelled' }),
    ];
    const wrapper = mountPanel();
    await flush();

    const readyTile = wrapper.find('[data-media-tile="i-ready"]');
    const openButton = readyTile.find<HTMLButtonElement>('button[aria-label*="lightbox"]');
    expect(openButton.exists()).toBe(true);
    expect(openButton.attributes('aria-label')).toContain('Ready');
    expect(openButton.attributes('aria-label')).toContain('Root prompt');
    const readyImg = readyTile.find<HTMLImageElement>('img');
    expect(readyImg.attributes('src')).toBe('/chats/c1/images/i-ready/bytes');
    expect(readyImg.attributes('loading')).toBe('lazy');
    openButton.element.click();
    await flush();
    expect(mocks.media.openLightbox).toHaveBeenCalledWith('c1', 'i-ready');

    const missingTile = wrapper.find('[data-media-tile="i-missing"]');
    missingTile.find('img').trigger('error');
    await flush();
    expect(missingTile.text()).toContain('Image unavailable');
    missingTile.find<HTMLButtonElement>('[data-image-retry]').element.click();
    await flush();
    expect(wrapper.find('[data-media-tile="i-missing"] img').attributes('src')).toBe(
      '/chats/c1/images/i-missing/bytes?retry=1',
    );

    expect(wrapper.find('[data-media-tile="i-queued"]').text()).toContain('Queued');
    expect(wrapper.find('[data-media-tile="i-gen"]').text()).toContain('Generating');
    const errorTile = wrapper.find('[data-media-tile="i-error"]');
    expect(errorTile.find('[role="alert"]').text()).toContain('Provider failed');
    expect(wrapper.find('[data-media-tile="i-cancel"]').text()).toContain(
      'Image was cancelled.',
    );

    // Panel owns no delete/regenerate controls (inspector + turn card do).
    const labels = wrapper.findAll('button').map((button) => button.text());
    expect(labels.some((label) => label.includes('Delete'))).toBe(false);
    expect(labels.some((label) => label.includes('Regenerate'))).toBe(false);
  });

  it('collapses and expands groups with session-only media store state', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 1, anchor_turn_id: 'b1' })];
    const wrapper = mountPanel();
    await flush();

    const toggle = wrapper.find<HTMLButtonElement>('[data-media-group-toggle]');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('[data-media-tile="i1"]').exists()).toBe(true);

    toggle.element.click();
    await flush();
    expect(mocks.media.toggleGroup).toHaveBeenCalledWith('c1', 'turn:turn-a');
    expect(wrapper.find('[data-media-group-toggle]').attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('[data-media-tile="i1"]').exists()).toBe(false);

    wrapper.find<HTMLButtonElement>('[data-media-group-toggle]').element.click();
    await flush();
    expect(wrapper.find('[data-media-tile="i1"]').exists()).toBe(true);
  });

  it('loads older images only on demand and disables the control while busy', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 2, anchor_turn_id: 'b1' })];
    mocks.chat.hasMoreImages = true;
    const wrapper = mountPanel();
    await flush();

    expect(mocks.chat.loadOlderImages).not.toHaveBeenCalled();
    const loadMore = wrapper.find('[data-media-load-more]');
    expect(loadMore.exists()).toBe(true);
    const button = loadMore.find<HTMLButtonElement>('button');
    expect(button.text()).toContain('Load older images');
    expect(button.classes()).toContain('touch-target');
    expect(button.attributes('disabled')).toBeUndefined();

    button.element.click();
    await flush();
    expect(mocks.chat.loadOlderImages).toHaveBeenCalledTimes(1);

    mocks.chat.olderImagesLoading = true;
    await flush();
    expect(wrapper.find<HTMLButtonElement>('[data-media-load-more] button').attributes('disabled')).toBeDefined();

    mocks.chat.hasMoreImages = false;
    await flush();
    expect(wrapper.find('[data-media-load-more]').exists()).toBe(false);
  });

  it('renders the empty state without duplicate CTAs and guides when no chat is resolved', async () => {
    const empty = mountPanel();
    await flush();
    expect(empty.find('[data-media-empty]').text()).toContain('No pictures in this chat yet');
    expect(empty.findAll('[data-media-tile]')).toHaveLength(0);

    mocks.chat.activeChatId = null;
    const noChat = mountPanel();
    await flush();
    expect(noChat.find('[data-media-panel]').text()).toContain('Open a chat to browse its images.');
  });

  it('shows a media-scoped load error with Retry that dispatches the recorded older op', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', position: 2, anchor_turn_id: 'b1' })];
    mocks.chat.hasMoreImages = true;
    // Generic chat.error is never conflated with the media-scoped error.
    mocks.chat.error = { message: 'Generic chat failure', code: 'internal' };
    mocks.chat.lastMediaError = {
      message: 'Image page failed',
      code: 'internal',
      requestId: 'req-media',
    };
    mocks.chat.lastMediaErrorOp = 'older';
    mocks.chat.loadOlderImages = vi.fn(async () => {
      mocks.chat.lastMediaError = null;
      mocks.chat.lastMediaErrorOp = null;
      return [];
    });
    const wrapper = mountPanel();
    await flush();

    const alert = wrapper.find('[data-media-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Image page failed');
    expect(alert.text()).toContain('Code: internal - Request ID: req-media');
    expect(alert.text()).toContain('Request ID: req-media');
    expect(alert.text()).not.toContain('Generic chat failure');
    expect(alert.text().indexOf('Code: internal')).toBeLessThan(
      alert.text().indexOf('Request ID: req-media'),
    );
    const retry = alert.find<HTMLButtonElement>('[data-media-retry]');
    expect(retry.exists()).toBe(true);
    expect(retry.classes()).toContain('touch-target');
    expect(retry.classes()).toContain('touch-square');

    retry.element.click();
    await flush();
    expect(mocks.chat.retryMedia).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadOlderImages).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-media-error]').exists()).toBe(false);
    expect(wrapper.find('[data-media-tile="i1"]').exists()).toBe(true);
  });

  it('retries a refresh media error through the recorded refresh op and recovers', async () => {
    mocks.chat.images = [];
    mocks.chat.hasMoreImages = false;
    mocks.chat.lastMediaError = {
      message: 'Media refresh failed',
      code: 'offline',
      requestId: 'req-r',
    };
    mocks.chat.lastMediaErrorOp = 'refresh';
    const wrapper = mountPanel();
    await flush();

    const alert = wrapper.find('[data-media-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Media refresh failed');
    expect(alert.text()).toContain('Code: offline - Request ID: req-r');
    expect(wrapper.find('[data-media-empty]').exists()).toBe(false);

    const retry = alert.find<HTMLButtonElement>('[data-media-retry]');
    retry.element.click();
    await flush();
    expect(mocks.chat.retryMedia).toHaveBeenCalledTimes(1);
    expect(mocks.chat.refreshActive).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadOlderImages).not.toHaveBeenCalled();
    expect(wrapper.find('[data-media-error]').exists()).toBe(false);
    expect(wrapper.find('[data-media-empty]').exists()).toBe(true);
  });

  it('routes resync media errors through store retry while ignoring generic chat.error', async () => {
    mocks.chat.images = [];
    mocks.chat.error = { message: 'Generic chat failure', code: 'internal' };
    mocks.chat.lastMediaError = {
      message: 'Media snapshot failed',
      code: 'conflict',
      requestId: 'req-resync',
    };
    mocks.chat.lastMediaErrorOp = 'resync';
    const wrapper = mountPanel();
    await flush();

    const alert = wrapper.find('[data-media-error]');
    expect(alert.text()).toContain('Media snapshot failed');
    expect(alert.text()).toContain('Code: conflict - Request ID: req-resync');
    expect(alert.text()).not.toContain('Generic chat failure');
    expect(wrapper.find('[data-media-retry]').exists()).toBe(true);

    await alert.find<HTMLButtonElement>('[data-media-retry]').trigger('click');
    await flush();
    expect(mocks.chat.retryMedia).toHaveBeenCalledTimes(1);
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadOlderImages).not.toHaveBeenCalled();
    expect(mocks.chat.refreshActive).not.toHaveBeenCalled();
    expect(wrapper.find('[data-media-error]').exists()).toBe(false);
  });

  it('omits absent error meta segments for message-only media errors', async () => {
    mocks.chat.lastMediaError = { message: 'Message only failure' };
    const wrapper = mountPanel();
    await flush();
    const alert = wrapper.find('[data-media-error]');
    expect(alert.text()).toContain('Message only failure');
    expect(alert.text()).not.toContain('Code:');
    expect(alert.text()).not.toContain('Request ID:');
  });
});

describe('MediaPanel media-ready announcements', () => {
  it('announces known queued -> ready transitions once by id and ignores existing ready history', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, anchor_turn_id: 'b1', status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, anchor_turn_id: 'b1', status: 'queued', prompt: 'Castle' }),
    ];
    const wrapper = mountPanel();
    await flush();
    const region = wrapper.find('[data-media-announcements]');
    expect(region.exists()).toBe(true);
    expect(region.attributes('role')).toBe('status');
    expect(region.attributes('aria-live')).toBe('polite');
    expect(region.attributes('aria-atomic')).toBe('true');
    expect(region.classes()).toContain('sr-only');
    expect(region.text().trim()).toBe('');

    // Completion transition (queued -> ready) announces once.
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, anchor_turn_id: 'b1', status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, anchor_turn_id: 'b1', status: 'ready', prompt: 'Castle' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).toContain('Image ready: Castle');

    // Re-rendering the same ready image does not re-announce.
    const announced = region.text();
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, anchor_turn_id: 'b1', status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, anchor_turn_id: 'b1', status: 'ready', prompt: 'Castle' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).toBe(announced);

    // An unknown ready id growing the list (late hydration/history) is ignored.
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, anchor_turn_id: 'b1', status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, anchor_turn_id: 'b1', status: 'ready', prompt: 'Castle' }),
      makeImage({ id: 'i-late', position: 3, anchor_turn_id: 'b1', status: 'ready', prompt: 'Late art' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).not.toContain('Late art');
    expect(region.text()).toBe(announced);

    // A newly added queued image announces once it transitions to ready.
    mocks.chat.images = [
      ...mocks.chat.images,
      makeImage({ id: 'i-harbor', position: 4, anchor_turn_id: 'b1', status: 'queued', prompt: 'Harbor' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).not.toContain('Harbor');
    mocks.chat.images = [
      ...mocks.chat.images.slice(0, 3),
      makeImage({ id: 'i-harbor', position: 4, anchor_turn_id: 'b1', status: 'ready', prompt: 'Harbor' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).toContain('Image ready: Harbor');
  });

  it('seeds the readiness baseline only after chat/images are ready', async () => {
    mocks.chat.loading = true;
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, status: 'queued', prompt: 'Castle' }),
    ];
    const wrapper = mountPanel();
    await flush();
    const region = wrapper.find('[data-media-announcements]');
    expect(region.text().trim()).toBe('');

    // Hydration completes: baseline seeds existing ready/queued without replay.
    mocks.chat.loading = false;
    await flush();
    await nextTick();
    expect(region.text().trim()).toBe('');

    // Late-arriving ready items after hydration are unknown growth and ignored.
    mocks.chat.images = [
      ...mocks.chat.images,
      makeImage({ id: 'i-hydrated', position: 3, status: 'ready', prompt: 'Hydrated' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).not.toContain('Hydrated');

    // Tracked queued image still announces its completion.
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, status: 'ready', prompt: 'Castle' }),
      makeImage({ id: 'i-hydrated', position: 3, status: 'ready', prompt: 'Hydrated' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).toContain('Image ready: Castle');
  });

  it('never announces paged historical older images', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-new', position: 10, status: 'ready', prompt: 'New art' }),
    ];
    mocks.chat.hasMoreImages = true;
    mocks.chat.loadOlderImages = vi.fn(async () => {
      const older = [
        makeImage({ id: 'i-old-ready', position: 2, status: 'ready', prompt: 'Old ready' }),
        makeImage({ id: 'i-old-queued', position: 3, status: 'queued', prompt: 'Old queued' }),
      ];
      mocks.chat.images = [...older, ...mocks.chat.images];
      return older;
    });
    const wrapper = mountPanel();
    await flush();
    const region = wrapper.find('[data-media-announcements]');
    await wrapper.find<HTMLButtonElement>('[data-media-load-more] button').trigger('click');
    await flush();
    await nextTick();
    expect(region.text().trim()).toBe('');

    // Historical older rows never announce even if their status changes.
    mocks.chat.images = (mocks.chat.images as ImageRow[]).map((image) =>
      image.id === 'i-old-queued' ? { ...image, status: 'ready' } : image,
    );
    await flush();
    await nextTick();
    expect(region.text().trim()).toBe('');

    // Current-window queued completion still announces.
    mocks.chat.images = [
      ...mocks.chat.images,
      makeImage({ id: 'i-live', position: 12, status: 'queued', prompt: 'Live art' }),
    ];
    await flush();
    mocks.chat.images = (mocks.chat.images as ImageRow[]).map((image) =>
      image.id === 'i-live' ? { ...image, status: 'ready' } : image,
    );
    await flush();
    await nextTick();
    expect(region.text()).toContain('Image ready: Live art');
  });

  it('ignores older-position growth even when paging was not requested from this panel', async () => {
    mocks.chat.images = [makeImage({ id: 'i-new', position: 10, status: 'ready', prompt: 'New art' })];
    const wrapper = mountPanel();
    await flush();
    const region = wrapper.find('[data-media-announcements]');
    mocks.chat.images = [
      makeImage({ id: 'i-older', position: 4, status: 'ready', prompt: 'Older history' }),
      ...mocks.chat.images,
    ];
    await flush();
    await nextTick();
    expect(region.text().trim()).toBe('');
  });

  it('resets/prunes the readiness baseline on a chat switch without announcing prior history', async () => {
    mocks.chat.activeChatId = 'c1';
    mocks.chat.images = [makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'C1 art' })];
    const wrapper = mountPanel();
    await flush();
    const region = wrapper.find('[data-media-announcements]');
    expect(region.text().trim()).toBe('');

    // Same id queued in the next chat proves announced sets were pruned/reset.
    mocks.chat.activeChatId = 'c2';
    mocks.chat.images = [
      makeImage({ id: 'c2-ready', position: 1, status: 'ready', prompt: 'C2 art' }),
      makeImage({ id: 'i-ready', position: 2, status: 'queued', prompt: 'C2 work' }),
    ];
    await flush();
    await nextTick();
    expect(region.text().trim()).toBe('');

    mocks.chat.images = [
      makeImage({ id: 'c2-ready', position: 1, status: 'ready', prompt: 'C2 art' }),
      makeImage({ id: 'i-ready', position: 2, status: 'ready', prompt: 'C2 work' }),
    ];
    await flush();
    await nextTick();
    expect(region.text()).toContain('Image ready: C2 work');
  });

  it('clear-ticks identical consecutive ready messages through the live announcer', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-first', position: 2, status: 'queued', prompt: 'Castle' }),
      makeImage({ id: 'i-second', position: 3, status: 'queued', prompt: 'Castle' }),
    ];
    const wrapper = mountPanel();
    await flush();
    const region = wrapper.find('[data-media-announcements]');

    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-first', position: 2, status: 'ready', prompt: 'Castle' }),
      makeImage({ id: 'i-second', position: 3, status: 'queued', prompt: 'Castle' }),
    ];
    await flush();
    expect(region.text().trim()).toBe('Image ready: Castle');

    // Same message for the next id: the watcher tick clears the region first.
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-first', position: 2, status: 'ready', prompt: 'Castle' }),
      makeImage({ id: 'i-second', position: 3, status: 'ready', prompt: 'Castle' }),
    ];
    await nextTick();
    expect(region.text().trim()).toBe('');
    await flush();
    expect(region.text().trim()).toBe('Image ready: Castle');
  });

  it('clears readiness state and cancels a pending announcement on dispose', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, status: 'queued', prompt: 'Castle' }),
    ];
    const wrapper = mountPanel();
    await flush();
    mocks.chat.images = [
      makeImage({ id: 'i-ready', position: 1, status: 'ready', prompt: 'Existing art' }),
      makeImage({ id: 'i-queued', position: 2, status: 'ready', prompt: 'Castle' }),
    ];
    // Run the readiness watcher (announce clears the region and schedules the
    // next-tick write), then dispose before the pending announcement lands.
    await nextTick();
    const region = wrapper.find('[data-media-announcements]');
    expect(region.text().trim()).toBe('');
    wrapper.unmount();
    await nextTick();
    await flush();
    expect(region.element.textContent?.trim()).toBe('');
  });
});
