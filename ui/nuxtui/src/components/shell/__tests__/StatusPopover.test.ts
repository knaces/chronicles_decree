// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({
  route: null as any,
  workspace: null as any,
  health: null as any,
  jobs: null as any,
  session: null as any,
  ui: null as any,
  openOverlay: vi.fn((..._args: unknown[]) => true),
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const health = reactive({ isOnline: true, syncState: 'authenticated' });
  const jobs = reactive({ activeCount: 2, unseenFailures: [] as unknown[] });
  const session = reactive({ requireStepUp: vi.fn(async () => true) });
  const ui = reactive({
    failedOutboxRows: [] as any[],
    retryFailedWrite: vi.fn(async () => true),
    discardFailedWrite: vi.fn(async () => true),
  });
  const workspace = reactive({ activeChatId: 'c1' as string | null });
  mocks.health = health;
  mocks.jobs = jobs;
  mocks.session = session;
  mocks.ui = ui;
  mocks.workspace = workspace;
  return {
    useChatWorkspaceStore: () => workspace,
    useHealthStore: () => health,
    useJobsStore: () => jobs,
    useSessionStore: () => session,
    useUiStateStore: () => ui,
  };
});

vi.mock('vue-router', async () => ({
  RouterLink: (await import('@/components/container/__tests__/router-link-stub')).RouterLinkStub,
  useRoute: () => mocks.route,
  useRouter: () => ({ currentRoute: { get value() { return mocks.route; } } }),
}));

vi.mock('@/surfaces/overlay', () => ({
  openOverlay: (...args: unknown[]) => mocks.openOverlay(...args),
  closeOverlay: vi.fn(),
}));

import StatusPopover from '../StatusPopover.vue';

enableAutoUnmount(afterEach);

async function openPopover() {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(StatusPopover) },
    attachTo: document.body,
  });
  await flushPromises();
  const trigger = app.find('[data-status-trigger]');
  expect(trigger.exists()).toBe(true);
  await trigger.trigger('click');
  await flushPromises();
  await vi.waitFor(() => {
    expect(document.body.querySelector('[data-status-popover]')).not.toBeNull();
  });
  return app;
}

function buttons(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-status-popover] button'));
}

function buttonWithText(text: string): HTMLButtonElement {
  const match = buttons().find((entry) => entry.textContent?.trim().startsWith(text));
  expect(match, `button ${text}`).toBeDefined();
  return match!;
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  mocks.route = reactive({ name: 'chat' });
  mocks.workspace.activeChatId = 'c1';
  mocks.health.isOnline = true;
  mocks.health.syncState = 'authenticated';
  mocks.session.requireStepUp.mockResolvedValue(true);
  mocks.ui.retryFailedWrite.mockResolvedValue(true);
  mocks.ui.discardFailedWrite.mockResolvedValue(true);
  mocks.ui.failedOutboxRows = [];
});

describe('StatusPopover failed-write recovery', () => {
  it('gates a step_up_required retry on session.requireStepUp before retrying', async () => {
    mocks.ui.failedOutboxRows = [
      {
        seq: 1,
        path: 'chats.c1',
        error: { code: 'step_up_required', message: 'Verify your session' },
      },
    ];
    await openPopover();
    expect(document.body.querySelector('[data-failed-writes]')?.textContent).toContain(
      'chats.c1',
    );

    mocks.session.requireStepUp.mockResolvedValueOnce(false);
    buttonWithText('Retry').click();
    await flushPromises();
    expect(mocks.session.requireStepUp).toHaveBeenCalledTimes(1);
    expect(mocks.ui.retryFailedWrite).not.toHaveBeenCalled();

    buttonWithText('Retry').click();
    await flushPromises();
    expect(mocks.session.requireStepUp).toHaveBeenCalledTimes(2);
    expect(mocks.ui.retryFailedWrite).toHaveBeenCalledWith(1);
  });

  it('retries non-step-up failures directly and discards through the ui store', async () => {
    mocks.ui.failedOutboxRows = [
      { seq: 2, path: 'ui.prefs.theme', error: { code: 'conflict', message: 'Revision conflict' } },
    ];
    await openPopover();

    buttonWithText('Retry').click();
    await flushPromises();
    expect(mocks.session.requireStepUp).not.toHaveBeenCalled();
    expect(mocks.ui.retryFailedWrite).toHaveBeenCalledWith(2);

    buttonWithText('Discard').click();
    await flushPromises();
    expect(mocks.ui.discardFailedWrite).toHaveBeenCalledWith(2);
  });

  it('offers only Discard for a save made from an old revision', async () => {
    const save = { save: 'Save character: Aria', messageKey: 'library.characters.update:1' };
    mocks.ui.failedOutboxRows = [{ seq: 5, ...save, error: { status: 409, message: 'character revision conflict' } }];
    await openPopover();
    const list = document.body.querySelector('[data-failed-writes]');
    expect(list?.textContent).toContain('Save character: Aria');
    expect(list?.textContent).toContain('character revision conflict. Discard your change');
    expect(list?.textContent).not.toContain('Retry');
    buttonWithText('Discard').click();
    await flushPromises();
    expect(mocks.ui.discardFailedWrite).toHaveBeenCalledWith(5);

    mocks.ui.failedOutboxRows = [
      { seq: 6, ...save, error: { status: 422, code: 'validation', message: 'Name is required' } },
    ];
    await flushPromises();
    expect(list?.textContent).toContain('Name is required');
    buttonWithText('Retry').click();
    await flushPromises();
    expect(mocks.ui.retryFailedWrite).toHaveBeenCalledWith(6);
  });

  it('keeps Retry for a save refused only because a reply was being written', async () => {
    mocks.ui.failedOutboxRows = [
      {
        seq: 7,
        save: 'Save message',
        error: {
          status: 409,
          code: 'conflict',
          message: 'chat has a live action "a1" (job "j1")',
          details: { action_id: 'a1', job_id: 'j1', kind: 'send' },
        },
      },
    ];
    await openPopover();
    const list = document.body.querySelector('[data-failed-writes]');
    expect(list?.textContent).toContain('A reply was being written. Retry when it is done.');
    expect(list?.textContent).not.toContain('live action');
    expect(list?.textContent).toContain('Discard');
    buttonWithText('Retry').click();
    await flushPromises();
    expect(mocks.ui.retryFailedWrite).toHaveBeenCalledWith(7);
  });

  it('keeps recovery controls reachable in a viewport-constrained scroll region with 44px targets', async () => {
    mocks.ui.failedOutboxRows = [
      {
        seq: 3,
        path: 'chats.c1/very/long/failed/outbox/path/that/must/wrap/on/narrow/viewports',
        error: {
          code: 'conflict',
          message:
            'A long conflict message that must wrap instead of forcing the status popover wider than the viewport.',
        },
      },
    ];
    await openPopover();

    const shell = document.body.querySelector<HTMLElement>('[data-status-popover-shell]');
    expect(shell).not.toBeNull();
    expect(shell!.className).toContain('max-w-[calc(100vw-1rem)]');
    const popover = document.body.querySelector<HTMLElement>('[data-status-popover]');
    expect(popover).not.toBeNull();
    expect(popover!.className).toContain('overflow-y-auto');
    expect(popover!.textContent).toContain('A long conflict message');
    for (const label of ['Retry', 'Discard']) {
      const button = buttonWithText(label);
      expect(button.className).toContain('touch-target');
      expect(button.className).toContain('touch-square');
    }
    const activity = document.body.querySelector('[data-status-popover] a');
    expect(activity?.className).toContain('touch-target');
  });
});

describe('StatusPopover activity opener', () => {
  it('leads to the page with all work', async () => {
    await openPopover();
    const link = document.body.querySelector('[data-status-popover] a');
    expect(link?.textContent).toContain('Activity: 2 running');
    expect(link?.getAttribute('href')).toBe('/activity');
  });

});

describe('StatusPopover live trigger state', () => {
  function mountTrigger() {
    return mount(UApp, {
      props: { toaster: null },
      slots: { default: () => h(StatusPopover) },
      attachTo: document.body,
    });
  }

  it('shows the healthy state on the trigger without opening the popover', async () => {
    mocks.health.isOnline = true;
    mocks.health.syncState = 'authenticated';
    mocks.ui.failedOutboxRows = [];
    const app = mountTrigger();
    await flushPromises();

    const trigger = app.find('[data-status-trigger]');
    expect(trigger.exists()).toBe(true);
    expect(trigger.attributes('aria-label')).toContain('online');
    const indicator = trigger.find('[data-status-indicator]');
    expect(indicator.exists()).toBe(true);
    expect(indicator.attributes('data-status-state')).toBe('healthy');
    app.unmount();
  });

  it('degrades on failed writes and errors on offline, live from the health store', async () => {
    mocks.health.isOnline = true;
    mocks.health.syncState = 'authenticated';
    mocks.ui.failedOutboxRows = [
      { seq: 9, path: 'chats.c1', error: { code: 'conflict', message: 'Revision conflict' } },
    ];
    const app = mountTrigger();
    await flushPromises();

    let trigger = app.find('[data-status-trigger]');
    expect(trigger.find('[data-status-indicator]').attributes('data-status-state')).toBe(
      'degraded',
    );
    expect(trigger.attributes('aria-label')).toContain('1 failed write');

    mocks.ui.failedOutboxRows = [];
    mocks.health.isOnline = false;
    await flushPromises();
    await app.vm.$nextTick();

    trigger = app.find('[data-status-trigger]');
    expect(trigger.find('[data-status-indicator]').attributes('data-status-state')).toBe(
      'offline',
    );
    expect(trigger.attributes('aria-label')).toContain('offline');
    app.unmount();

    mocks.health.isOnline = true;
    mocks.health.syncState = 'authenticated';
  });

  it('renders the sync error state red instead of degraded', async () => {
    mocks.health.isOnline = true;
    mocks.health.syncState = 'error';
    mocks.ui.failedOutboxRows = [];
    const app = mountTrigger();
    await flushPromises();

    const trigger = app.find('[data-status-trigger]');
    const indicator = trigger.find('[data-status-indicator]');
    expect(indicator.attributes('data-status-state')).toBe('error');
    expect(indicator.classes()).toContain('bg-error');
    expect(trigger.attributes('aria-label')).toContain('sync error');

    mocks.health.syncState = 'authenticated';
    await flushPromises();
    expect(
      app.find('[data-status-trigger] [data-status-indicator]').attributes('data-status-state'),
    ).toBe('healthy');
    app.unmount();
  });

  it('shows running and failed work on the button itself', async () => {
    const app = await openPopover();
    const trigger = app.find('[data-status-trigger]');
    expect(trigger.find('[data-status-running]').text()).toBe('2 running');
    expect(trigger.find('[data-status-failed]').exists()).toBe(false);

    mocks.jobs.activeCount = 0;
    mocks.jobs.unseenFailures = [{ id: 'j1' }];
    await flushPromises();
    expect(trigger.find('[data-status-running]').exists()).toBe(false);
    expect(trigger.find('[data-status-failed]').text()).toBe('1 failed');
    expect(trigger.attributes('aria-label')).toContain('1 failed');
    expect(document.body.querySelector('[data-status-activity]')?.textContent).toContain('Activity: 1 failed');
    mocks.jobs.activeCount = 2;
    mocks.jobs.unseenFailures = [];
  });
});
