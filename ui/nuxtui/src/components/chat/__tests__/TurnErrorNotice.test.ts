// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({
  chat: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    failedActionRows: [] as any[],
    actionError: null as any,
    jobErrorNotice: null as any,
    silentReplyNotice: null as any,
    canGenerateParty: true,
    generateParty: vi.fn(async () => ({ ok: true })),
    draftText: '',
    attemptRestore: null as { text: string } | null,
    resyncing: false,
    retryFailedAction: vi.fn(async () => true),
    discardFailedAction: vi.fn(async () => true),
    resyncChat: vi.fn(async () => null),
    dismissJobError: vi.fn(),
    retryLostReply: vi.fn(async () => ({ ok: true })),
    clearActionError: vi.fn(),
  });
  mocks.chat = chat;
  return { useChatStore: () => chat };
});

import TurnErrorNotice from '../TurnErrorNotice.vue';

enableAutoUnmount(afterEach);

function mountNotice() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(TurnErrorNotice) },
  });
}

function failedRow(overrides: Record<string, unknown> = {}) {
  return {
    seq: 4,
    messageKey: 'chat:c1:send:intent-1',
    group: 'chat:c1:turn',
    intentKind: 'action-stream',
    actionType: 'send',
    state: 'failed',
    attempts: 0,
    payload: { text: 'Hello there' },
    error: {
      name: 'ApiError',
      status: 400,
      code: 'validation',
      message: 'Message rejected',
      requestId: 'req-1',
      retryable: false,
      network: false,
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mocks.chat, {
    failedActionRows: [],
    actionError: null,
    jobErrorNotice: null,
    silentReplyNotice: null,
    canGenerateParty: true,
    draftText: '',
    attemptRestore: null,
    resyncing: false,
  });
  mocks.chat.retryFailedAction = vi.fn(async () => true);
  mocks.chat.discardFailedAction = vi.fn(async () => true);
  mocks.chat.resyncChat = vi.fn(async () => null);
  mocks.chat.dismissJobError = vi.fn();
  mocks.chat.clearActionError = vi.fn();
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
});

describe('TurnErrorNotice silent replies', () => {
  it('shows one plain note for a reply lost with the server', async () => {
    mocks.chat.jobErrorNotice = { jobId: 'j1', message: 'The reply was interrupted.', code: 'job_lost', attemptErrors: [], job: { retry: { type: 'party', payload: {} } } };
    const wrapper = mountNotice();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    const note = wrapper.get('[data-lost-reply]');
    expect(note.text()).toContain('The reply was interrupted.');
    await note.findAll('button')[0]!.trigger('click');
    expect(mocks.chat.retryLostReply).toHaveBeenCalled();
    mocks.chat.jobErrorNotice.job.retry = null;
    await nextTick();
    expect(note.findAll('button').map((button) => button.text())).toEqual(['Dismiss']);
  });

  it('names the silent members, asks them again, and can be dismissed', async () => {
    const wrapper = mountNotice();
    expect(wrapper.find('[data-silent-reply]').exists()).toBe(false);
    mocks.chat.silentReplyNotice = { jobId: 'job-s', memberIds: ['m1', 'm2'], names: ['Mira', 'Bob'] };
    await nextTick();
    const note = wrapper.find('[data-silent-reply]');
    expect(note.text()).toContain('Mira and Bob had nothing to say.');
    const [again, dismiss] = note.findAll('button');
    await again!.trigger('click');
    expect(mocks.chat.generateParty).toHaveBeenCalledWith(['m1', 'm2']);
    mocks.chat.swipeVariant = vi.fn(async () => ({ ok: true }));
    mocks.chat.silentReplyNotice = { jobId: 'job-s', memberIds: ['m1'], names: ['Mira'], rowId: 'p1' };
    await nextTick();
    await again!.trigger('click');
    expect(mocks.chat.swipeVariant).toHaveBeenCalledWith('p1');
    expect(mocks.chat.generateParty).toHaveBeenCalledTimes(1);
    await dismiss!.trigger('click');
    expect(mocks.chat.dismissJobError).toHaveBeenCalledWith('job-s');

    mocks.chat.canGenerateParty = false;
    await nextTick();
    expect(again!.attributes('disabled')).toBeDefined();
  });
});

describe('TurnErrorNotice async send failures', () => {
  it('names a revision conflict instead of a running generation', async () => {
    mocks.chat.actionError = { message: 'This message changed', code: 'conflict', status: 409 };
    const wrapper = mountNotice();
    await nextTick();
    expect(wrapper.text()).toContain('This message changed');
    expect(wrapper.text()).not.toContain('Generation in progress');
  });

  it('renders a pre-seal send failure with message, copyable request id, restored draft note, and Retry/Discard', async () => {
    mocks.chat.failedActionRows = [failedRow()];
    mocks.chat.draftText = 'Hello there';
    const wrapper = mountNotice();
    await flushPromises();

    const alert = wrapper.find('[data-send-failure="pre-seal"]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Message not sent');
    expect(alert.text()).toContain('Message rejected');
    expect(alert.text()).toContain('code: validation');
    expect(alert.text()).toContain('req-1');
    expect(alert.find('[data-send-draft-restored]').text()).toContain('restored to the composer');
    expect(alert.find('[data-send-repair-hint]').exists()).toBe(false);

    const copy = alert.find('button[aria-label="Copy request id"]');
    expect(copy.exists()).toBe(true);
    await copy.trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith('req-1');
    expect(wrapper.text()).toContain('Request id copied');

    const buttons = alert.findAll('button');
    const retry = buttons.find((button) => button.text() === 'Retry');
    const discard = buttons.find((button) => button.text() === 'Discard');
    expect(retry).toBeDefined();
    expect(discard).toBeDefined();
    await retry!.trigger('click');
    await flushPromises();
    expect(mocks.chat.retryFailedAction).toHaveBeenCalledWith(4);
    await discard!.trigger('click');
    await flushPromises();
    expect(mocks.chat.discardFailedAction).toHaveBeenCalledWith(4);

    // The alert clears when the row is resolved from the failed list.
    mocks.chat.failedActionRows = [];
    await nextTick();
    expect(wrapper.find('[data-send-failure]').exists()).toBe(false);
  });

  it('shows the restore-chip indication when the pre-seal draft was typed over meanwhile', async () => {
    mocks.chat.failedActionRows = [failedRow()];
    mocks.chat.draftText = 'Different new text';
    mocks.chat.attemptRestore = { text: 'Hello there' };
    const wrapper = mountNotice();
    await flushPromises();
    expect(wrapper.find('[data-send-draft-restored]').text()).toContain('restored to the composer');
  });

  it('renders a post-seal send failure with message, request id, repair guidance, and recovery without restored-draft text', async () => {
    mocks.chat.failedActionRows = [
      failedRow({
        seq: 7,
        messageKey: 'chat:c1:send:intent-2',
        jobId: 'job-9',
        written: true,
        error: {
          name: 'ApiError',
          status: 500,
          code: 'upstream',
          message: 'Response stream failed',
          requestId: 'req-2',
          retryable: false,
          network: false,
        },
      }),
    ];
    const wrapper = mountNotice();
    await flushPromises();

    const alert = wrapper.find('[data-send-failure="post-seal"]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Message sent; response failed');
    expect(alert.text()).toContain('Response stream failed');
    expect(alert.text()).toContain('req-2');
    expect(alert.find('[data-send-repair-hint]').text()).toContain('Repair the affected turn');
    expect(alert.find('[data-send-draft-restored]').exists()).toBe(false);
    expect(alert.find('button[aria-label="Copy request id"]').exists()).toBe(true);
    const labels = alert.findAll('button').map((button) => button.text());
    expect(labels).toContain('Retry');
    expect(labels).toContain('Discard');
  });

  it('keeps the generic paused wording for non-send failed outbox actions', async () => {
    mocks.chat.failedActionRows = [
      failedRow({
        seq: 9,
        messageKey: 'chat:c1:regenerate:intent-3',
        actionType: 'regenerate',
        payload: {},
        error: { name: 'ApiError', status: 500, code: 'internal', message: 'Boom' },
      }),
    ];
    const wrapper = mountNotice();
    await flushPromises();
    const alert = wrapper.find('[role="alert"]');
    expect(alert.text()).toContain('Pending regenerate paused');
    expect(alert.text()).toContain('Boom');
    expect(alert.find('[data-send-failure]').exists()).toBe(false);
  });
});
