// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import UCard from '@nuxt/ui/components/Card.vue';
import { mountInApp } from '@/components/container/__tests__/mount';
import type { ActionOwner, ActionResponse } from '@/contracts/wire.generated';
import { ACTIVITY_FILTER_TABS } from '@/components/activity/activity-helpers';
import type { ActivityJobDoc } from '@/components/activity/activity-helpers';
import { selectActiveActivity, toQueuedActionRow } from '@/stores/jobs-core';
import { closeOverlay, openOverlay, overlayState } from '@/surfaces/overlay';

const mocks = vi.hoisted(() => ({
  jobs: null as any,
  chat: null as any,
  media: null as any,
  guided: null as any,
  route: null as any,
  push: vi.fn(),
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const jobs = reactive({
    activeItems: [] as unknown[],
    completedJobs: [] as ActivityJobDoc[],
    completedIn: (chatId: string | null): ActivityJobDoc[] =>
      jobs.completedJobs.filter((job) => chatId === null || job.chatId === chatId),
    lastError: null as any,
    cancelActivityItem: vi.fn(),
    clearCompleted: vi.fn(),
  });
  const chat = reactive({
    activeChatId: 'c1' as string | null,
    images: [] as any[],
    liveDocs: [] as unknown[],
    isGenerating: false,
    party: null,
    imageUrl: vi.fn(
      (image: { id: string }, chatId?: string | null) =>
        `/chats/${chatId ?? chat.activeChatId}/images/${image.id}/bytes`,
    ),
  });
  const media = reactive({ lightbox: null as { chatId: string; imageId: string } | null });
  const guided = reactive({
    openGuidedJob: vi.fn(async (_jobId: string) => ({ ok: true })),
    recordPathOf: vi.fn((_jobId: string): string | null => null),
  });
  mocks.jobs = jobs;
  mocks.chat = chat;
  mocks.media = media;
  mocks.guided = guided;
  return {
    useJobsStore: () => jobs,
    useChatStore: () => chat,
    useMediaStore: () => media,
    useGuidedStore: () => guided,
    useChatsStore: () => ({ chats: [{}], get: (id: string) => (id === 'c1' ? { name: 'Harbor' } : undefined) }),
    useCollectionsStore: () => ({ universes: [{ id: 'u1', name: 'Tidewater' }], characters: [], ensureLoaded: vi.fn() }),
  };
});

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({ name: 'chat' as string | symbol | null, path: '/chat/c1', query: {} as Record<string, unknown> });
  mocks.route = route;
  return {
    RouterLink: (await import('@/components/container/__tests__/router-link-stub')).RouterLinkStub,
    useRoute: () => route,
    useRouter: () => ({ currentRoute: { value: route }, push: mocks.push }),
  };
});

import ActivityPanel from '../ActivityPanel.vue';

enableAutoUnmount(afterEach);

const T0 = Date.parse('2026-01-01T00:00:00.000Z');

function makeJob(overrides: Partial<ActivityJobDoc> = {}): ActivityJobDoc {
  const id = overrides.id ?? 'job-1';
  return {
    action_id: `act:${id}`,
    created_at: T0,
    updated_at: T0,
    owner: { kind: 'chat', id: 'c1' },
    kind: 'reply',
    priority: 0,
    state: 'running',
    chat_id: 'c1',
    chatId: 'c1',
    localUpdatedAt: T0,
    ...overrides,
    id,
  };
}

function makeAction(
  overrides: Partial<ActionResponse> & { id: string },
): ActionResponse {
  const owner: ActionOwner = overrides.owner ?? { kind: 'chat', id: 'c1' };
  return {
    created_at: T0,
    job_id: '',
    owner,
    payload: {},
    revision: 1,
    seq: 1,
    state: 'queued',
    type: 'send',
    updated_at: T0,
    ...overrides,
  };
}

function mountPanel(context?: Record<string, unknown>) {
  return mountInApp(ActivityPanel, { props: context ? { context } : {} });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function row(wrapper: ReturnType<typeof mountPanel>, key: string) {
  const found = wrapper.find(`[data-activity-item="${key}"]`);
  expect(found.exists(), `row ${key}`).toBe(true);
  return found;
}

async function pickFilter(wrapper: ReturnType<typeof mountPanel>, value: string): Promise<void> {
  const index = ACTIVITY_FILTER_TABS.findIndex((tab) => tab.value === value);
  await wrapper.findAll('[data-activity-filter] [role="tab"]')[index]!.trigger('mousedown', { button: 0 });
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.jobs.activeItems = [];
  mocks.jobs.completedJobs = [];
  mocks.jobs.lastError = null;
  mocks.jobs.cancelActivityItem.mockReset();
  mocks.jobs.cancelActivityItem.mockResolvedValue({ ok: true });
  mocks.jobs.clearCompleted.mockReset();
  mocks.chat.isGenerating = false;
  mocks.guided.recordPathOf.mockReturnValue(null);
  mocks.guided.openGuidedJob.mockReset();
  mocks.guided.openGuidedJob.mockResolvedValue({ ok: true });
  mocks.chat.activeChatId = 'c1';
  mocks.chat.images = [];
  mocks.chat.imageUrl.mockClear();
  mocks.media.lightbox = null;
  mocks.route.name = 'chat';
  mocks.route.query = {};
  mocks.push.mockReset();
  mocks.push.mockResolvedValue(undefined);
  closeOverlay();
});

afterEach(() => {
  vi.useRealTimers();
  closeOverlay();
});

describe('ActivityPanel active list', () => {
  it('renders running jobs and queued actions with labels, retry/attempt details, clock ticks, and ownership-gated Cancel', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(T0);

    const running = makeJob({
      id: 'job-run',
      state: 'running',
      kind: 'reply',
      owner: { kind: 'chat', id: 'c1' },
      chat_id: 'c1',
      chatId: 'c1',
      turn_id: 'r9',
      started_at: T0 - 3000,
      created_at: T0 - 3000,
      priority: 5,
      phase: 'streaming',
      retry_attempt: 2,
      retry_after: 5,
      localUpdatedAt: T0,
      attempt_errors: [{ stage: 'stream', message: 'Timeout', code: 'timeout' }],
      error: 'Last error',
      code: 'upstream',
      request_id: 'req-1',
    });
    const actionRow = toQueuedActionRow(
      'c1',
      makeAction({
        id: 'act-q1',
        type: 'image',
        owner: { kind: 'chat', id: 'c1' },
        state: 'queued',
        created_at: T0,
        updated_at: T0,
      }),
    );
    mocks.jobs.activeItems = selectActiveActivity([running], [actionRow]);

    const wrapper = mountPanel();
    await flush();

    expect(wrapper.attributes('data-activity-panel')).toBeDefined();
    expect(wrapper.find('[data-activity-active]').exists()).toBe(true);
    expect(wrapper.find('[data-activity-completed]').exists()).toBe(true);

    const jobRow = row(wrapper, 'job:job-run');
    expect(jobRow.findComponent(UCard).exists()).toBe(true);
    expect(jobRow.find('[data-activity-title]').text()).toBe('Reply');
    expect(jobRow.find('[data-activity-status]').text()).toContain('Working');
    expect(jobRow.find('[data-activity-elapsed]').text()).toBe('0:03');
    expect(jobRow.find('[data-activity-target]').text()).toBe('Harbor');
    expect(jobRow.find('[data-activity-attempt]').text()).toBe('Attempt 2');
    expect(jobRow.find('[data-activity-retry]').text()).toBe('Retry in 5s');
    expect(jobRow.find('[data-activity-attempt-error]').text()).toBe('stream: Timeout (timeout)');
    const details = jobRow.find('[data-activity-job-details]');
    expect(details.text()).toContain('Last error');
    expect(details.text()).toContain('Code: upstream - Request ID: req-1');
    expect(details.find('[data-activity-job-error]').text()).toBe('Last error');
    expect(details.find('[data-activity-job-meta]').text()).toBe(
      'Code: upstream - Request ID: req-1',
    );
    expect(jobRow.find('[data-activity-owned-hint]').text()).toBe('Stop in the composer');
    expect(jobRow.find('[data-activity-cancel]').exists()).toBe(false);
    expect(jobRow.find('[data-activity-open]').exists()).toBe(true);
    expect(jobRow.find('[data-activity-open]').classes()).toContain('touch-target');

    const actionRowEl = row(wrapper, 'action:c1:act-q1');
    expect(actionRowEl.find('[data-activity-title]').text()).toBe('Image');
    expect(actionRowEl.find('[data-activity-status]').text()).toContain('Queued');
    expect(actionRowEl.find('[data-activity-elapsed]').text()).toBe('0:00');
    expect(actionRowEl.find('[data-activity-target]').text()).toBe('Harbor');
    expect(actionRowEl.find('[data-activity-cancel]').exists()).toBe(true);
    expect(actionRowEl.find('[data-activity-cancel]').classes()).toContain('touch-target');
    expect(actionRowEl.find('[data-activity-open]').exists()).toBe(true);
    expect(actionRowEl.find('[data-activity-open]').classes()).toContain('touch-target');

    await vi.advanceTimersByTimeAsync(1000);
    await nextTick();
    expect(row(wrapper, 'job:job-run').find('[data-activity-elapsed]').text()).toBe('0:04');
    expect(row(wrapper, 'job:job-run').find('[data-activity-retry]').text()).toBe('Retry in 4s');
    expect(row(wrapper, 'action:c1:act-q1').find('[data-activity-elapsed]').text()).toBe('0:01');
  });

  it('opens chat, entity, and queued-action targets with exact routes', async () => {
    const chatJob = makeJob({
      id: 'job-chat',
      state: 'running',
      kind: 'reply',
      chat_id: 'c1',
      chatId: 'c1',
      turn_id: 'r9',
    });
    const plainChatJob = makeJob({
      id: 'job-plain',
      state: 'running',
      kind: 'continue',
      chat_id: 'c2',
      chatId: 'c2',
      owner: { kind: 'chat', id: 'c2' },
      turn_id: undefined,
    });
    const universeJob = makeJob({
      id: 'job-universe',
      state: 'running',
      kind: 'entity_image',
      owner: { kind: 'universe', id: 'u1' },
      chat_id: undefined,
      chatId: null,
    });
    const characterJob = makeJob({
      id: 'job-character',
      state: 'running',
      kind: 'entity_image',
      owner: { kind: 'character', id: 'ch1' },
      chat_id: undefined,
      chatId: null,
    });
    const actionRow = toQueuedActionRow(
      'c1',
      makeAction({
        id: 'act-anchor',
        type: 'image',
        owner: { kind: 'chat', id: 'c1' },
        state: 'queued',
        payload: { anchor_turn_id: 'r7' },
      }),
    );
    mocks.jobs.activeItems = selectActiveActivity(
      [chatJob, plainChatJob, universeJob, characterJob],
      [actionRow],
    );

    const wrapper = mountPanel();
    await flush();

    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await row(wrapper, 'job:job-chat').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenLastCalledWith({
      path: '/chat/c1',
      query: { row: 'r9', turn: 'r9' },
    });
    expect(overlayState.value).toBeNull();

    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await row(wrapper, 'job:job-plain').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenLastCalledWith({ path: '/chat/c2', query: {} });
    expect(overlayState.value).toBeNull();

    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await row(wrapper, 'job:job-universe').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenLastCalledWith('/library/universes/u1');
    expect(overlayState.value).toBeNull();

    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await row(wrapper, 'job:job-character').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenLastCalledWith('/library/characters/ch1');
    expect(overlayState.value).toBeNull();

    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await row(wrapper, 'action:c1:act-anchor').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenLastCalledWith({
      path: '/chat/c1',
      query: { row: 'r7' },
    });
    expect(overlayState.value).toBeNull();
  });

  it('closes the flat overlay only after target navigation succeeds', async () => {
    const chatJob = makeJob({
      id: 'job-chat',
      state: 'running',
      kind: 'reply',
      chat_id: 'c1',
      chatId: 'c1',
      turn_id: 'r9',
    });
    const universeJob = makeJob({
      id: 'job-universe',
      state: 'running',
      kind: 'entity_image',
      owner: { kind: 'universe', id: 'u1' },
      chat_id: undefined,
      chatId: null,
    });
    mocks.jobs.activeItems = selectActiveActivity([chatJob, universeJob], []);

    const wrapper = mountPanel();
    await flush();

    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    mocks.push.mockRejectedValueOnce(new Error('Navigation aborted'));
    await row(wrapper, 'job:job-chat').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(overlayState.value?.surfaceId).toBe('chat.activity');

    await row(wrapper, 'job:job-chat').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenCalledTimes(2);
    expect(overlayState.value).toBeNull();

    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    mocks.push.mockRejectedValueOnce(new Error('Navigation aborted'));
    await row(wrapper, 'job:job-universe').find('[data-activity-open]').trigger('click');
    await flush();
    expect(overlayState.value?.surfaceId).toBe('chat.activity');

    await row(wrapper, 'job:job-universe').find('[data-activity-open]').trigger('click');
    await flush();
    expect(overlayState.value).toBeNull();
  });

  it('wires guided job Open to guided recovery and shows disabled reason when the action has no job yet', async () => {
    const guided = makeJob({
      id: 'job-guided',
      state: 'running',
      kind: 'guided',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
    });
    const orphan = makeJob({
      id: 'job-orphan',
      state: 'running',
      kind: 'custom',
      owner: { kind: 'system', id: 'sys' },
      chat_id: undefined,
      chatId: null,
    });
    mocks.jobs.activeItems = selectActiveActivity([guided, orphan], []);

    const wrapper = mountPanel();
    await flush();

    const guidedRow = row(wrapper, 'job:job-guided');
    const open = guidedRow.find('[data-activity-open]');
    expect(open.exists()).toBe(true);
    expect(open.attributes('disabled')).toBeUndefined();
    expect(guidedRow.find('[data-activity-guided-reason]').exists()).toBe(false);
    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await open.trigger('click');
    await flush();
    expect(mocks.guided.openGuidedJob).toHaveBeenCalledWith('job-guided');
    expect(mocks.push).not.toHaveBeenCalled();
    expect(overlayState.value).toBeNull();
    // Guided jobs are cancellable; ownerless targetless items show neither Open nor Cancel.
    expect(guidedRow.find('[data-activity-cancel]').exists()).toBe(true);
    const orphanRow = row(wrapper, 'job:job-orphan');
    expect(orphanRow.find('[data-activity-open]').exists()).toBe(false);
    expect(orphanRow.find('[data-activity-cancel]').exists()).toBe(false);
  });

  it('surfaces guided open recovery failures inline', async () => {
    const guided = makeJob({
      id: 'job-guided-missing',
      state: 'running',
      kind: 'guided',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
    });
    mocks.jobs.activeItems = selectActiveActivity([guided], []);
    mocks.guided.openGuidedJob.mockResolvedValueOnce({
      ok: false,
      reason: 'Guided job not found in this window.',
    });
    const wrapper = mountPanel();
    await flush();
    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await row(wrapper, 'job:job-guided-missing').find('[data-activity-open]').trigger('click');
    await flush();
    expect(wrapper.find('[data-activity-guided-open-error]').text()).toContain(
      'Guided job not found in this window.',
    );
    // A failed guided open keeps the Activity overlay open for retry.
    expect(overlayState.value?.surfaceId).toBe('chat.activity');
  });

  it('shows Cancel across ownership cases via the real resolver, disables while cancelling, and reports inline failures', async () => {
    const replyJob = makeJob({
      id: 'job-owned',
      state: 'running',
      kind: 'reply',
      chat_id: 'c1',
      chatId: 'c1',
      owner: { kind: 'chat', id: 'c1' },
    });
    const imageJob = makeJob({
      id: 'job-image',
      state: 'running',
      kind: 'image',
      chat_id: 'c1',
      chatId: 'c1',
      owner: { kind: 'chat', id: 'c1' },
    });
    const guidedJob = makeJob({
      id: 'job-guided',
      state: 'running',
      kind: 'guided',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
    });
    const doneJob = makeJob({
      id: 'job-done',
      state: 'done',
      kind: 'reply',
      chat_id: 'c1',
      chatId: 'c1',
      started_at: T0,
      finished_at: T0 + 2000,
    });
    mocks.jobs.activeItems = selectActiveActivity([replyJob, imageJob, guidedJob], []);
    mocks.jobs.completedJobs = [doneJob];

    const wrapper = mountPanel();
    await flush();

    // Owned text job for the visible chat: Cancel hidden, hint shown.
    const ownedRow = row(wrapper, 'job:job-owned');
    expect(ownedRow.find('[data-activity-cancel]').exists()).toBe(false);
    expect(ownedRow.find('[data-activity-owned-hint]').exists()).toBe(true);

    // Image/guided jobs are cancellable even for the visible chat.
    expect(row(wrapper, 'job:job-image').find('[data-activity-cancel]').exists()).toBe(true);
    expect(row(wrapper, 'job:job-guided').find('[data-activity-cancel]').exists()).toBe(true);

    // Terminal completed rows never render Cancel.
    expect(row(wrapper, 'job:job-done').find('[data-activity-cancel]').exists()).toBe(false);

    // Same job with the chat not visible in this window becomes cancellable.
    mocks.route.name = 'chats';
    await flush();
    const nowCancellable = row(wrapper, 'job:job-owned');
    expect(nowCancellable.find('[data-activity-cancel]').exists()).toBe(true);
    expect(nowCancellable.find('[data-activity-owned-hint]').exists()).toBe(false);

    // In-flight click disables the button and a {ok:false} result shows inline.
    let resolveCancel: (value: unknown) => void = () => {};
    mocks.jobs.cancelActivityItem.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCancel = resolve;
        }),
    );
    const cancelButton = nowCancellable.find('[data-activity-cancel]');
    await cancelButton.trigger('click');
    await nextTick();
    expect(row(wrapper, 'job:job-owned').find('[data-activity-cancel]').attributes('disabled')).toBeDefined();
    expect(mocks.jobs.cancelActivityItem).toHaveBeenCalledTimes(1);
    expect(mocks.jobs.cancelActivityItem.mock.calls[0]![0].key).toBe('job:job-owned');
    resolveCancel({ ok: false, reason: 'Owner refused cancel' });
    await flush();
    expect(row(wrapper, 'job:job-owned').find('[data-activity-cancel-error]').text()).toBe(
      'Owner refused cancel',
    );
    expect(row(wrapper, 'job:job-owned').find('[data-activity-cancel]').attributes('disabled')).toBeUndefined();

    // Error objects and thrown failures both surface inline.
    mocks.jobs.cancelActivityItem.mockResolvedValueOnce({
      ok: false,
      error: { message: 'Server unavailable' },
    });
    await row(wrapper, 'job:job-image').find('[data-activity-cancel]').trigger('click');
    await flush();
    expect(row(wrapper, 'job:job-image').find('[data-activity-cancel-error]').text()).toBe(
      'Server unavailable',
    );

    mocks.jobs.cancelActivityItem.mockRejectedValueOnce(new Error('Network down'));
    await row(wrapper, 'job:job-guided').find('[data-activity-cancel]').trigger('click');
    await flush();
    expect(row(wrapper, 'job:job-guided').find('[data-activity-cancel-error]').text()).toBe(
      'Network down',
    );

    // Successful cancel clears the inline error.
    mocks.jobs.cancelActivityItem.mockResolvedValueOnce({ ok: true });
    await row(wrapper, 'job:job-image').find('[data-activity-cancel]').trigger('click');
    await flush();
    expect(row(wrapper, 'job:job-image').find('[data-activity-cancel-error]').exists()).toBe(false);
  });
});

describe('ActivityPanel completed list', () => {
  function completedJobsFixture(): ActivityJobDoc[] {
    return [
      makeJob({
        id: 'done-reply',
        state: 'done',
        kind: 'reply',
        chat_id: 'c1',
        chatId: 'c1',
        turn_id: 'r1',
        started_at: T0,
        finished_at: T0 + 12_000,
      }),
      makeJob({
        id: 'done-continue',
        state: 'done',
        kind: 'continue',
        chat_id: 'c1',
        chatId: 'c1',
        started_at: T0,
        finished_at: T0 + 3000,
      }),
      makeJob({
        id: 'cancel-image',
        state: 'cancelled',
        kind: 'image',
        chat_id: 'c1',
        chatId: 'c1',
        started_at: T0,
        finished_at: T0 + 2000,
      }),
      makeJob({
        id: 'error-guided',
        state: 'error',
        kind: 'guided',
        owner: { kind: 'guided', id: '' },
        chat_id: undefined,
        chatId: null,
        started_at: T0,
        finished_at: T0 + 1000,
        error: 'Model failed',
        code: 'upstream',
        request_id: 'req-9',
      }),
      makeJob({
        id: 'done-entity',
        state: 'done',
        kind: 'entity_image',
        owner: { kind: 'universe', id: 'u1' },
        chat_id: undefined,
        chatId: null,
        started_at: T0,
        finished_at: T0 + 4000,
      }),
      makeJob({
        id: 'done-tts',
        state: 'done',
        kind: 'tts',
        chat_id: 'c1',
        chatId: 'c1',
        started_at: T0,
        finished_at: T0 + 5000,
      }),
    ];
  }

  it('renders completed rows, filters by tab, and clears completed jobs', async () => {
    mocks.jobs.completedJobs = completedJobsFixture();
    mocks.jobs.clearCompleted.mockImplementation(() => {
      mocks.jobs.completedJobs = [];
    });

    const wrapper = mountPanel();
    await flush();

    const completed = wrapper.find('[data-activity-completed]');
    expect(completed.findAll('[data-activity-item]')).toHaveLength(6);

    const replyRow = row(wrapper, 'job:done-reply');
    expect(replyRow.findComponent(UCard).exists()).toBe(true);
    expect(replyRow.find('[data-activity-title]').text()).toBe('Reply');
    expect(replyRow.find('[data-activity-status]').text()).toContain('Done');
    expect(replyRow.find('[data-activity-target]').text()).toBe('Harbor');
    expect(replyRow.find('[data-activity-elapsed]').text()).toBe('took 0:12');
    expect(replyRow.find('[data-activity-finished]').exists()).toBe(true);
    expect(replyRow.find('[data-activity-open]').exists()).toBe(true);
    expect(replyRow.find('[data-activity-thumb]').exists()).toBe(false);

    const guidedRow = row(wrapper, 'job:error-guided');
    expect(guidedRow.find('[data-activity-title]').text()).toBe('Guided');
    expect(guidedRow.find('[data-activity-status]').text()).toContain('Failed');
    expect(guidedRow.find('[data-activity-job-error]').text()).toBe('Model failed');
    expect(guidedRow.find('[data-activity-job-details]').text()).toContain(
      'Code: upstream - Request ID: req-9',
    );
    expect(guidedRow.find('[data-activity-job-meta]').text()).toBe(
      'Code: upstream - Request ID: req-9',
    );
    const guidedOpen = guidedRow.find('[data-activity-open]');
    expect(guidedOpen.attributes('disabled')).toBeUndefined();
    expect(guidedRow.find('[data-activity-guided-reason]').exists()).toBe(false);
    await guidedOpen.trigger('click');
    await flush();
    expect(mocks.guided.openGuidedJob).toHaveBeenCalledWith('error-guided');

    const entityRow = row(wrapper, 'job:done-entity');
    expect(entityRow.find('[data-activity-target]').text()).toBe('Tidewater');
    expect(entityRow.find('[data-activity-title]').text()).toBe('Entity image');

    // Filter tabs map to single categories; tts is only visible under All.
    expect(
      wrapper.findAll('[data-activity-filter] [role="tab"]').map((tab) => tab.text()),
    ).toEqual(ACTIVITY_FILTER_TABS.map((tab) => tab.label));
    const clickFilter = (tab: string) => pickFilter(wrapper, tab);

    await clickFilter('chat');
    expect(
      wrapper.findAll('[data-activity-completed] [data-activity-item]').map((node) =>
        node.attributes('data-activity-item'),
      ),
    ).toEqual(['job:done-reply', 'job:done-continue']);

    await clickFilter('images');
    expect(
      wrapper.findAll('[data-activity-completed] [data-activity-item]').map((node) =>
        node.attributes('data-activity-item'),
      ),
    ).toEqual(['job:cancel-image']);
    expect(row(wrapper, 'job:cancel-image').find('[data-activity-status]').text()).toContain(
      'Cancelled',
    );
    expect(row(wrapper, 'job:cancel-image').find('[data-activity-elapsed]').text()).toBe(
      'took 0:02',
    );

    await clickFilter('guided');
    expect(
      wrapper.findAll('[data-activity-completed] [data-activity-item]').map((node) =>
        node.attributes('data-activity-item'),
      ),
    ).toEqual(['job:error-guided']);

    await clickFilter('entity');
    expect(
      wrapper.findAll('[data-activity-completed] [data-activity-item]').map((node) =>
        node.attributes('data-activity-item'),
      ),
    ).toEqual(['job:done-entity']);

    await clickFilter('all');
    expect(wrapper.findAll('[data-activity-completed] [data-activity-item]')).toHaveLength(6);

    // Clear completed invokes the store and the empty state appears once the store empties.
    const clear = wrapper.find('[data-activity-clear]');
    expect(clear.attributes('disabled')).toBeUndefined();
    await clear.trigger('click');
    await flush();
    expect(mocks.jobs.clearCompleted).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-activity-completed-empty]').text()).toBe('Nothing finished yet');
    expect(wrapper.find('[data-activity-clear]').attributes('disabled')).toBeDefined();
  });

  it('formats job error metadata canonically and omits absent parts', async () => {
    mocks.jobs.completedJobs = [
      makeJob({
        id: 'err-code-only',
        state: 'error',
        kind: 'reply',
        chat_id: 'c1',
        chatId: 'c1',
        started_at: T0,
        finished_at: T0 + 1000,
        error: 'Failed with code',
        code: 'upstream',
        request_id: undefined,
      }),
      makeJob({
        id: 'err-message-only',
        state: 'error',
        kind: 'reply',
        chat_id: 'c1',
        chatId: 'c1',
        started_at: T0,
        finished_at: T0 + 1000,
        error: 'Message only',
        code: undefined,
        request_id: undefined,
      }),
    ];
    const wrapper = mountPanel();
    await flush();

    const codeOnly = row(wrapper, 'job:err-code-only');
    expect(codeOnly.find('[data-activity-job-error]').text()).toBe('Failed with code');
    expect(codeOnly.find('[data-activity-job-meta]').text()).toBe('Code: upstream');
    expect(codeOnly.find('[data-activity-job-details]').text()).not.toContain('Request ID:');

    const messageOnly = row(wrapper, 'job:err-message-only');
    expect(messageOnly.find('[data-activity-job-error]').text()).toBe('Message only');
    expect(messageOnly.find('[data-activity-job-meta]').exists()).toBe(false);
    expect(messageOnly.find('[data-activity-job-details]').text()).not.toContain('Code:');
  });

  it('shows distinct empty states for no completed jobs vs an empty filter', async () => {
    const empty = mountPanel();
    await flush();
    expect(empty.find('[data-activity-active-empty]').text()).toContain('Nothing is running');
    expect(empty.find('[data-activity-completed-empty]').text()).toBe('Nothing finished yet');
    expect(empty.find('[data-activity-clear]').attributes('disabled')).toBeDefined();
    expect(empty.find('[data-activity-error]').exists()).toBe(false);

    mocks.jobs.completedJobs = [
      makeJob({
        id: 'done-tts',
        state: 'done',
        kind: 'tts',
        chat_id: 'c1',
        chatId: 'c1',
        started_at: T0,
        finished_at: T0 + 1000,
      }),
    ];
    await flush();
    expect(empty.find('[data-activity-item="job:done-tts"]').exists()).toBe(true);
    await pickFilter(empty, 'chat');
    expect(empty.find('[data-activity-completed-empty]').text()).toBe('Nothing of this kind');
  });

  it('shows store errors inline and keeps completed media thumbnails with a fallback placeholder', async () => {
    mocks.jobs.lastError = {
      message: 'Sync failed',
      code: 'internal',
      requestId: 'req-list',
    };
    mocks.chat.activeChatId = 'c1';
    mocks.chat.images = [{ id: 'img1', prompt: 'Sunset', status: 'ready' }, { id: 'img-missing', status: 'generating' }];
    const thumbUrl = 'data:image/png;base64,iVBORw0KGgo=';
    mocks.chat.imageUrl.mockImplementation(() => thumbUrl);
    mocks.jobs.completedJobs = [
      makeJob({
        id: 'done-image',
        state: 'done',
        kind: 'image',
        chat_id: 'c1',
        chatId: 'c1',
        image_id: 'img1',
        started_at: T0,
        finished_at: T0 + 1500,
      }),
      makeJob({
        id: 'done-image-missing',
        state: 'done',
        kind: 'image',
        chat_id: 'c1',
        chatId: 'c1',
        image_id: 'img-missing',
        started_at: T0,
        finished_at: T0 + 1500,
      }),
    ];

    const wrapper = mountPanel();
    await flush();

    const error = wrapper.find('[data-activity-error]');
    expect(error.exists()).toBe(true);
    expect(error.attributes('role')).toBe('alert');
    expect(error.text()).toContain('Sync failed');
    expect(error.text()).toContain('Code: internal - Request ID: req-list');

    const withThumb = row(wrapper, 'job:done-image');
    const img = withThumb.find('img[data-activity-thumb]');
    expect(img.exists()).toBe(true);
    expect(img.attributes('src')).toBe(thumbUrl);
    expect(img.attributes('alt')).toBe('Sunset');
    expect(mocks.chat.imageUrl).toHaveBeenCalled();

    // Broken image falls back to the placeholder icon.
    await img.trigger('error');
    await flush();
    expect(row(wrapper, 'job:done-image').find('img[data-activity-thumb]').exists()).toBe(false);
    const fallback = row(wrapper, 'job:done-image').find('[data-activity-thumb]');
    expect(fallback.exists()).toBe(true);
    expect(fallback.attributes('aria-label')).toBe('Image thumbnail unavailable');

    // Missing chat image row falls back too.
    const missing = row(wrapper, 'job:done-image-missing');
    expect(missing.find('img[data-activity-thumb]').exists()).toBe(false);
    expect(missing.find('[data-activity-thumb]').exists()).toBe(true);
  });

  it('does not show a thumbnail when the job chat is not the active chat or the job is not an image job', async () => {
    mocks.chat.activeChatId = 'c1';
    mocks.chat.images = [{ id: 'img1', prompt: 'Sunset', status: 'ready' }];
    mocks.jobs.completedJobs = [
      makeJob({
        id: 'other-chat-image',
        state: 'done',
        kind: 'image',
        chat_id: 'c2',
        chatId: 'c2',
        image_id: 'img1',
        owner: { kind: 'chat', id: 'c2' },
        started_at: T0,
        finished_at: T0 + 1500,
      }),
      makeJob({
        id: 'done-reply',
        state: 'done',
        kind: 'reply',
        chat_id: 'c1',
        chatId: 'c1',
        started_at: T0,
        finished_at: T0 + 1500,
      }),
    ];

    const wrapper = mountPanel();
    await flush();

    const other = row(wrapper, 'job:other-chat-image');
    expect(other.find('img[data-activity-thumb]').exists()).toBe(false);
    expect(other.find('[data-activity-thumb]').exists()).toBe(true);
    expect(other.find('[data-activity-thumb]').attributes('aria-label')).toBe(
      'Image thumbnail unavailable',
    );
    expect(row(wrapper, 'job:done-reply').find('[data-activity-thumb]').exists()).toBe(false);
    expect(mocks.chat.imageUrl).not.toHaveBeenCalled();
  });
});

describe('ActivityPanel of one chat', () => {
  const CHAT = { surfaceId: 'chat.activity', chatId: 'c1' };
  const guided = (overrides: Partial<ActivityJobDoc> = {}) =>
    makeJob({
      id: 'guided',
      kind: 'guided',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
      ...overrides,
    });

  it('lists, filters and clears only the work of that chat', async () => {
    const other = { owner: { kind: 'chat', id: 'c2' }, chat_id: 'c2', chatId: 'c2' };
    mocks.jobs.activeItems = selectActiveActivity(
      [makeJob({ id: 'mine' }), makeJob({ id: 'theirs', ...other }), guided()],
      [],
    );
    mocks.jobs.completedJobs = [
      makeJob({ id: 'mine-done', state: 'done' }),
      makeJob({ id: 'theirs-done', state: 'done', ...other }),
      guided({ id: 'guided-done', state: 'done' }),
    ];
    const wrapper = mountPanel(CHAT);
    await flush();
    expect(
      wrapper.findAll('[data-activity-item]').map((node) => node.attributes('data-activity-item')),
    ).toEqual(['job:mine', 'job:mine-done']);
    expect(
      wrapper.findAll('[data-activity-filter] [role="tab"]').map((tab) => tab.text()),
    ).toEqual(['All', 'Replies', 'Images']);
    expect(wrapper.find('[data-activity-all]').text()).toBe('All activity (2 running)');
    await wrapper.find('[data-activity-clear]').trigger('click');
    expect(mocks.jobs.clearCompleted).toHaveBeenCalledWith('c1');
  });

  it('names other running work once a reply has waited for a while', async () => {
    vi.useFakeTimers({ now: T0 });
    try {
      mocks.chat.isGenerating = true;
      mocks.jobs.activeItems = selectActiveActivity([guided()], []);
      const wrapper = mountPanel(CHAT);
      await nextTick();
      expect(wrapper.find('[data-activity-pending]').text()).toContain('Waiting for the provider');
      expect(wrapper.find('[data-activity-held]').exists()).toBe(false);
      await vi.advanceTimersByTimeAsync(4000);
      expect(wrapper.find('[data-activity-held]').text()).toContain('Guided (Guided add)');

      mocks.jobs.activeItems = selectActiveActivity([makeJob({ id: 'mine' }), guided()], []);
      await nextTick();
      expect(wrapper.find('[data-activity-pending]').exists()).toBe(false);
      expect(wrapper.find('[data-activity-held]').exists()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ActivityPanel guided drafts', () => {
  it('opens the card a draft is for before the draft', async () => {
    mocks.jobs.completedJobs = [makeJob({ id: 'g1', kind: 'guided', state: 'done', chatId: null, chat_id: undefined, owner: { kind: 'guided', id: '' } })];
    mocks.guided.recordPathOf.mockReturnValue('/library/universes/u1');
    const wrapper = mountPanel();
    await flush();

    mocks.push.mockResolvedValueOnce(new Error('Stayed on unsaved changes'));
    await row(wrapper, 'job:g1').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.guided.openGuidedJob).not.toHaveBeenCalled();

    await row(wrapper, 'job:g1').find('[data-activity-open]').trigger('click');
    await flush();
    expect(mocks.push).toHaveBeenLastCalledWith('/library/universes/u1');
    expect(mocks.guided.openGuidedJob).toHaveBeenCalledWith('g1');
  });
});
