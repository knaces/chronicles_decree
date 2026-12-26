// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { ActivityJobDoc } from '@/components/activity/activity-helpers';
import {
  resetChatPanelDrawer,
  useChatPanelDrawer,
} from '@/components/chat/chat-panel-drawer';
import { shouldToastTerminal as shouldToastTerminalPure } from '@/stores/jobs-core';
import { overlayState } from '@/surfaces/overlay';

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  jobs: null as any,
  chat: null as any,
  workspace: null as any,
  media: null as any,
  route: null as any,
  acked: new Set<string>(),
}));

vi.mock('@nuxt/ui/composables/useToast', () => ({
  useToast: () => ({ add: mocks.add }),
}));

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ currentRoute: { get value() { return mocks.route; } } }),
}));

vi.mock('@/stores', () => ({
  useJobsStore: () => mocks.jobs,
  useChatStore: () => mocks.chat,
  useChatWorkspaceStore: () => mocks.workspace,
  useMediaStore: () => mocks.media,
  useChatsStore: () => ({ get: () => ({ name: 'Harbor' }) }),
  useCollectionsStore: () => ({ universes: [], characters: [] }),
}));

import TerminalToasts from '../TerminalToasts.vue';

enableAutoUnmount(afterEach);

function makeJob(overrides: Partial<ActivityJobDoc> & { id: string }): ActivityJobDoc {
  const { id, ...rest } = overrides;
  const owner = rest.owner ?? { kind: 'chat', id: 'c1' };
  return {
    action_id: `act:${id}`,
    created_at: 1000,
    updated_at: 1000,
    owner,
    kind: 'reply',
    priority: 0,
    state: 'done',
    chat_id: 'c1',
    chatId: 'c1',
    localUpdatedAt: 1000,
    ...rest,
    id,
  };
}

function defaultPanels() {
  return {
    left: { tabs: ['chat.party'], active: 'chat.party', collapsed: false, width: 320 },
    right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
  };
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

function mountHost() {
  return mount(TerminalToasts);
}

const INITIAL_VIEWPORT_WIDTH = window.innerWidth;

function setViewportWidth(width: number): void {
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.add.mockReset();
  mocks.acked.clear();
  overlayState.value = null;
  resetChatPanelDrawer();
  setViewportWidth(1024);

  mocks.chat = reactive({ activeChatId: 'c1' as string | null });
  mocks.media = reactive({ lightbox: null as { chatId: string; imageId: string } | null });
  mocks.route = reactive({
    name: 'chats' as string | symbol | null,
    params: {} as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });

  const acked = mocks.acked;
  const jobs: any = reactive({
    recentTerminals: [] as ActivityJobDoc[],
    shouldToastTerminal: vi.fn((job: any, ctx: any) =>
      shouldToastTerminalPure(job, {
        activityVisible: ctx.activityVisible,
        mediaVisible: ctx.mediaVisible,
        chatVisibleIds: ctx.chatVisibleIds,
        acknowledged: acked.has(job.id),
      }),
    ),
    consumeTerminal: vi.fn((id: string) => {
      const fresh = !acked.has(id);
      if (fresh) acked.add(id);
      jobs.recentTerminals = jobs.recentTerminals.filter((entry: any) => entry.id !== id);
      return fresh;
    }),
    toastDurationMs: vi.fn((job: any) => (job.state === 'error' ? null : 5000)),
  });
  mocks.jobs = jobs;

  mocks.workspace = reactive({
    activeChatId: null as string | null,
    panelsFor: vi.fn(() => defaultPanels()),
  });
});

afterEach(() => {
  overlayState.value = null;
  resetChatPanelDrawer();
  setViewportWidth(INITIAL_VIEWPORT_WIDTH);
});

describe('TerminalToasts', () => {
  it('renders no visible DOM besides its hidden host marker', async () => {
    const wrapper = mountHost();
    await flush();
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
    expect(wrapper.find('[data-terminal-toasts]').attributes('hidden')).toBeDefined();
    expect(wrapper.text()).toBe('');
  });

  it('adds one toast per terminal outcome in order, maps color/duration, and acknowledges each', async () => {
    const wrapper = mountHost();
    await flush();

    const done = makeJob({ id: 'done-reply', state: 'done', kind: 'reply' });
    const cancelled = makeJob({
      id: 'cancel-image',
      state: 'cancelled',
      kind: 'image',
      chat_id: 'c1',
      chatId: 'c1',
    });
    const error = makeJob({
      id: 'error-guided',
      state: 'error',
      kind: 'guided',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
      error: 'Model failed',
      code: 'upstream',
    });

    mocks.jobs.recentTerminals = [done, cancelled, error];
    await flush();

    expect(mocks.add).toHaveBeenCalledTimes(3);
    expect(mocks.add).toHaveBeenNthCalledWith(1, {
      title: 'Reply completed',
      description: 'Finished - Harbor',
      color: 'success',
      duration: 5000,
    });
    expect(mocks.add).toHaveBeenNthCalledWith(2, {
      title: 'Image cancelled',
      description: 'Cancelled - Harbor',
      color: 'neutral',
      duration: 5000,
    });
    // Store returns null for persistent error toasts; Nuxt UI uses duration 0.
    expect(mocks.add).toHaveBeenNthCalledWith(3, {
      title: 'Guided failed',
      description: 'Model failed (upstream) - Guided add',
      color: 'error',
      duration: 0,
    });

    expect(mocks.jobs.consumeTerminal.mock.calls.map((call: any[]) => call[0])).toEqual([
      'done-reply',
      'cancel-image',
      'error-guided',
    ]);
    expect(mocks.jobs.recentTerminals).toEqual([]);
    // The queue drain re-triggers the watcher without producing more toasts.
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(3);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('suppresses text-job toasts while their chat timeline is visible', async () => {
    mocks.route.name = 'chat';
    mocks.chat.activeChatId = 'c1';
    const wrapper = mountHost();
    await flush();

    const visible = makeJob({ id: 'visible-reply', state: 'done', kind: 'reply', chat_id: 'c1', chatId: 'c1' });
    const other = makeJob({
      id: 'other-reply',
      state: 'done',
      kind: 'reply',
      chat_id: 'c2',
      chatId: 'c2',
      owner: { kind: 'chat', id: 'c2' },
    });
    mocks.jobs.recentTerminals = [visible, other];
    await flush();

    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reply completed' }));
    expect(mocks.jobs.shouldToastTerminal).toHaveBeenCalledTimes(2);
    expect(mocks.jobs.shouldToastTerminal.mock.calls[0]![1]).toEqual({
      activityVisible: false,
      mediaVisible: false,
      chatVisibleIds: ['c1'],
    });
    expect(mocks.jobs.consumeTerminal.mock.calls.map((call: any[]) => call[0])).toEqual([
      'visible-reply',
      'other-reply',
    ]);

    // Non-chat routes have no visible chat timeline, so the same chat toasts.
    mocks.route.name = 'chats';
    await flush();
    const offRoute = makeJob({ id: 'off-route-reply', state: 'done', kind: 'reply' });
    mocks.jobs.recentTerminals = [offRoute];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1]).toEqual({
      activityVisible: false,
      mediaVisible: false,
      chatVisibleIds: [],
    });
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('suppresses image toasts while the media lightbox or Media panel is visible', async () => {
    mocks.route.name = 'chat';
    mocks.chat.activeChatId = 'c1';
    const wrapper = mountHost();
    await flush();

    // Lightbox open.
    mocks.media.lightbox = { chatId: 'c1', imageId: 'img1' };
    mocks.jobs.recentTerminals = [makeJob({ id: 'img-lightbox', state: 'done', kind: 'image', image_id: 'img1' })];
    await flush();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(true);

    // Media panel active and expanded.
    mocks.media.lightbox = null;
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.media'], active: 'chat.media', collapsed: false, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    mocks.jobs.recentTerminals = [makeJob({ id: 'img-panel', state: 'done', kind: 'image', image_id: 'img2' })];
    await flush();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(true);

    // Collapsed Media panel does not suppress.
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.media'], active: 'chat.media', collapsed: true, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    mocks.jobs.recentTerminals = [makeJob({ id: 'img-collapsed', state: 'done', kind: 'image', image_id: 'img3' })];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(false);

    // Panel visibility only applies on the chat route.
    mocks.route.name = 'chats';
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.media'], active: 'chat.media', collapsed: false, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    mocks.jobs.recentTerminals = [makeJob({ id: 'img-off-route', state: 'done', kind: 'image', image_id: 'img4' })];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(false);

    // Every terminal was acknowledged even while suppressed.
    expect(mocks.jobs.consumeTerminal).toHaveBeenCalledTimes(4);
    expect(mocks.jobs.recentTerminals).toEqual([]);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('suppresses every terminal (including cancelled) while the Activity overlay or panel is visible', async () => {
    const wrapper = mountHost();
    await flush();

    // Activity overlay open: cancelled and done jobs are both suppressed.
    overlayState.value = { surfaceId: 'chat.activity' };
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'overlay-done', state: 'done', kind: 'reply' }),
      makeJob({ id: 'overlay-cancelled', state: 'cancelled', kind: 'reply' }),
      makeJob({ id: 'overlay-image', state: 'done', kind: 'image', image_id: 'img1' }),
    ];
    await flush();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.jobs.shouldToastTerminal.mock.calls.map((call: any[]) => call[1].activityVisible)).toEqual([
      true,
      true,
      true,
    ]);
    expect(mocks.jobs.consumeTerminal).toHaveBeenCalledTimes(3);

    // Activity panel expanded in the chat workspace.
    overlayState.value = null;
    mocks.route.name = 'chat';
    mocks.chat.activeChatId = 'c1';
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.activity'], active: 'chat.activity', collapsed: false, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    mocks.workspace.activeChatId = 'c1';
    mocks.jobs.recentTerminals = [makeJob({ id: 'panel-image', state: 'done', kind: 'image', image_id: 'img2' })];
    await flush();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].activityVisible).toBe(true);

    // The chat's panel does not list other work, so that still gets its toast.
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'elsewhere', kind: 'guided', owner: { kind: 'guided', id: '' }, chat_id: undefined, chatId: null }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    mocks.add.mockClear();

    // The Activity page lists everything.
    mocks.route.name = 'activity';
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'on-page', kind: 'guided', owner: { kind: 'guided', id: '' }, chat_id: undefined, chatId: null }),
    ];
    await flush();
    expect(mocks.add).not.toHaveBeenCalled();
    mocks.route.name = 'chat';

    // Collapsed Activity panel does not suppress.
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.activity'], active: 'chat.activity', collapsed: true, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    mocks.jobs.recentTerminals = [makeJob({ id: 'collapsed-image', state: 'done', kind: 'image', image_id: 'img3' })];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].activityVisible).toBe(false);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('uses the ephemeral narrow drawer state instead of persisted panel layout on chat routes', async () => {
    setViewportWidth(375);
    mocks.route.name = 'chat';
    mocks.chat.activeChatId = 'c1';
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.media'], active: 'chat.media', collapsed: false, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    const drawer = useChatPanelDrawer();
    const wrapper = mountHost();
    await flush();

    // Narrow with the drawer closed: persisted expanded media panel is not rendered.
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'narrow-closed-image', state: 'done', kind: 'image', image_id: 'i1' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1]).toMatchObject({
      mediaVisible: false,
      activityVisible: false,
    });

    // Drawer open on the left showing media: visible -> suppressed.
    drawer.openDrawer('left');
    await flush();
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'narrow-open-image', state: 'done', kind: 'image', image_id: 'i2' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(true);

    // Drawer open on the right showing context: left media not visible.
    drawer.openDrawer('right');
    await flush();
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'narrow-right-image', state: 'done', kind: 'image', image_id: 'i3' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(false);

    // Narrow ignores persisted collapsed=true when the drawer shows the surface.
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.media'], active: 'chat.media', collapsed: true, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    drawer.openDrawer('left');
    await flush();
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'narrow-collapsed-open', state: 'done', kind: 'image', image_id: 'i4' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(true);

    // Closing the drawer returns to not-visible and toasts again.
    drawer.closeDrawer();
    await flush();
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'narrow-closed-collapsed', state: 'done', kind: 'image', image_id: 'i5' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(3);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(false);

    // Activity surface in the open drawer suppresses every terminal outcome.
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.activity'], active: 'chat.activity', collapsed: true, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    drawer.openDrawer('left');
    await flush();
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'narrow-activity-done', state: 'done', kind: 'reply' }),
      makeJob({ id: 'narrow-activity-cancelled', state: 'cancelled', kind: 'reply' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(3);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].activityVisible).toBe(true);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('uses persisted panels on wide viewports even with stale ephemeral drawer side', async () => {
    setViewportWidth(1024);
    mocks.route.name = 'chat';
    mocks.chat.activeChatId = 'c1';
    const drawer = useChatPanelDrawer();
    drawer.openDrawer('left');
    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.media'], active: 'chat.media', collapsed: true, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    const wrapper = mountHost();
    await flush();

    mocks.jobs.recentTerminals = [
      makeJob({ id: 'wide-collapsed-image', state: 'done', kind: 'image', image_id: 'i1' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(false);

    mocks.workspace.panelsFor.mockReturnValue({
      left: { tabs: ['chat.media'], active: 'chat.media', collapsed: false, width: 320 },
      right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true, width: 320 },
    });
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'wide-expanded-image', state: 'done', kind: 'image', image_id: 'i2' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(true);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('treats popout host routes as visible owner surfaces for their pinned chat', async () => {
    const wrapper = mountHost();
    await flush();

    // /popout/chat.activity?chat=c1: Activity surface visible -> suppress all.
    mocks.route.name = 'popout';
    mocks.route.params = { surface: 'chat.activity' };
    mocks.route.query = { chat: 'c1' };
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'popout-activity-done', state: 'done', kind: 'reply' }),
      makeJob({ id: 'popout-activity-cancelled', state: 'cancelled', kind: 'image' }),
    ];
    await flush();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1]).toEqual({
      activityVisible: true,
      mediaVisible: false,
      chatVisibleIds: [],
    });

    // /popout/chat.media?chat=c1: Media surface visible -> suppress image jobs.
    mocks.route.params = { surface: 'chat.media' };
    mocks.route.query = { chat: 'c1' };
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'popout-media-image', state: 'done', kind: 'image', image_id: 'i1' }),
    ];
    await flush();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1]).toMatchObject({
      activityVisible: false,
      mediaVisible: true,
      chatVisibleIds: [],
    });

    // Chat text jobs keep their timeline ownership: media popout toasts them.
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'popout-media-reply', state: 'done', kind: 'reply', chat_id: 'c1', chatId: 'c1' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reply completed' }));

    // /popout/chat.context?chat=c2: pinned chat timeline ownership is visible.
    mocks.route.params = { surface: 'chat.context' };
    mocks.route.query = { chat: 'c2' };
    mocks.jobs.recentTerminals = [
      makeJob({
        id: 'popout-context-reply',
        state: 'done',
        kind: 'reply',
        chat_id: 'c2',
        chatId: 'c2',
        owner: { kind: 'chat', id: 'c2' },
      }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].chatVisibleIds).toEqual(['c2']);

    mocks.jobs.recentTerminals = [
      makeJob({ id: 'popout-context-other', state: 'done', kind: 'reply', chat_id: 'c1', chatId: 'c1' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(2);

    // /popout/media.lightbox?chat=c2: media popout owns image jobs.
    mocks.route.params = { surface: 'media.lightbox' };
    mocks.route.query = { chat: 'c2' };
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'popout-lightbox-image', state: 'done', kind: 'image', image_id: 'i2' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.jobs.shouldToastTerminal.mock.calls.at(-1)![1].mediaVisible).toBe(true);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('toasts cancelled outcomes only when the Activity surface is not visible', async () => {
    const wrapper = mountHost();
    await flush();

    const cancelled = makeJob({
      id: 'cancel-toast',
      state: 'cancelled',
      kind: 'reply',
      chat_id: 'c1',
      chatId: 'c1',
    });
    mocks.jobs.recentTerminals = [cancelled];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reply cancelled' }));

    overlayState.value = { surfaceId: 'chat.activity' };
    mocks.jobs.recentTerminals = [
      makeJob({ id: 'cancel-suppressed', state: 'cancelled', kind: 'reply', chat_id: 'c1', chatId: 'c1' }),
    ];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.consumeTerminal).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('ignores non-terminal entries, deduplicates repeated ids, and skips already-acknowledged jobs', async () => {
    const wrapper = mountHost();
    await flush();

    const running = makeJob({ id: 'live-job', state: 'running', kind: 'reply' });
    const done = makeJob({ id: 'done-once', state: 'done', kind: 'reply' });
    mocks.jobs.recentTerminals = [running, done, done];
    await flush();

    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reply completed' }));
    expect(mocks.jobs.consumeTerminal.mock.calls.map((call: any[]) => call[0])).toEqual(['done-once']);

    // Re-emitting the already-handled job id never re-toasts.
    mocks.jobs.recentTerminals = [done];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);

    // A job already acknowledged in the store is skipped (but stays acknowledged).
    mocks.acked.add('pre-acked');
    const preAcked = makeJob({ id: 'pre-acked', state: 'done', kind: 'reply' });
    mocks.jobs.recentTerminals = [preAcked];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.consumeTerminal.mock.calls.map((call: any[]) => call[0])).toContain('pre-acked');
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });

  it('dedupes per job across chats without cross-chat suppression or re-toasting queued duplicates', async () => {
    mocks.route.name = 'chat';
    mocks.chat.activeChatId = 'c1';
    const wrapper = mountHost();
    await flush();

    const visibleChat = makeJob({
      id: 'multi-c1',
      state: 'done',
      kind: 'reply',
      chat_id: 'c1',
      chatId: 'c1',
    });
    const otherChat = makeJob({
      id: 'multi-c2',
      state: 'done',
      kind: 'reply',
      chat_id: 'c2',
      chatId: 'c2',
      owner: { kind: 'chat', id: 'c2' },
    });
    mocks.jobs.recentTerminals = [visibleChat, otherChat, otherChat];
    await flush();

    // c1 is visible (suppressed but consumed); c2 is hidden and toasts once.
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.consumeTerminal.mock.calls.map((call: any[]) => call[0])).toEqual([
      'multi-c1',
      'multi-c2',
    ]);
    expect(mocks.acked.has('multi-c1')).toBe(true);
    expect(mocks.acked.has('multi-c2')).toBe(true);

    // Re-queuing the acknowledged c2 job never steals another toast.
    mocks.jobs.recentTerminals = [otherChat];
    await flush();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-terminal-toasts]').exists()).toBe(true);
  });
});
