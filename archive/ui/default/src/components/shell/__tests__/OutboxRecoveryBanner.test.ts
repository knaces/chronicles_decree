// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  session: null as any,
  ui: null as any,
  toastAdd: null as any,
}));

vi.mock('openvue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('openvue')>();
  return {
    ...actual,
    useToast: () => ({ add: h.toastAdd }),
  };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const session = reactive({
    authenticated: true,
    requireStepUp: vi.fn(),
  });
  const ui = reactive({
    failedOutboxRows: [] as any[],
    retryFailedWrite: vi.fn(),
    discardFailedWrite: vi.fn(),
  });
  h.session = session;
  h.ui = ui;
  return {
    useSessionStore: () => session,
    useUiStateStore: () => ui,
  };
});

import OutboxRecoveryBanner from '../OutboxRecoveryBanner.vue';

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    seq: 1,
    messageKey: 'ui:ui.prefs:theme:ui',
    path: '/ui-state/default/ui.prefs/theme?scope=ui',
    group: 'ui:ui.prefs',
    intentKind: 'uistate-patch',
    state: 'failed',
    attempts: 1,
    error: { code: 'step_up_required', message: 'Verify your session' },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function mountBanner() {
  return mount(OutboxRecoveryBanner, {
    global: { plugins: [openVueTestPlugin] },
  });
}

function buttonByAria(wrapper: ReturnType<typeof mountBanner>, label: string) {
  const button = wrapper
    .findAll('button')
    .find((entry) => (entry.attributes('aria-label') ?? '').includes(label));
  expect(button).toBeTruthy();
  return button!;
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  h.toastAdd = vi.fn();
  h.session.authenticated = true;
  h.session.requireStepUp = vi.fn();
  h.ui.failedOutboxRows = [];
  h.ui.retryFailedWrite = vi.fn();
  h.ui.discardFailedWrite = vi.fn();
});

describe('OutboxRecoveryBanner', () => {
  it('renders only while authenticated with failed outbox rows', async () => {
    h.ui.failedOutboxRows = [makeRow()];
    h.session.authenticated = false;
    const wrapper = mountBanner();
    await nextTick();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);

    h.session.authenticated = true;
    await nextTick();
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Some saved preferences failed to sync');
    expect(wrapper.text()).toContain('ui.prefs / theme');
    expect(wrapper.text()).toContain('Verify your session');
    expect(wrapper.text()).toContain('step_up_required');

    h.ui.failedOutboxRows = [];
    await nextTick();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it('gates step_up_required retries through the session prompt', async () => {
    h.ui.failedOutboxRows = [makeRow()];
    const wrapper = mountBanner();
    await nextTick();
    const retry = buttonByAria(wrapper, 'Retry ui.prefs / theme');

    h.session.requireStepUp.mockResolvedValueOnce(false);
    await retry.trigger('click');
    await flushMicrotasks();
    expect(h.session.requireStepUp).toHaveBeenCalledTimes(1);
    expect(h.ui.retryFailedWrite).not.toHaveBeenCalled();

    h.session.requireStepUp.mockResolvedValueOnce(true);
    h.ui.retryFailedWrite.mockResolvedValueOnce(true);
    await retry.trigger('click');
    await flushMicrotasks();
    expect(h.ui.retryFailedWrite).toHaveBeenCalledWith(1);
    expect(h.toastAdd).not.toHaveBeenCalled();
  });

  it('toasts an error when retry or discard returns false', async () => {
    h.ui.failedOutboxRows = [
      makeRow({ seq: 1, error: { code: 'validation', message: 'bad write' } }),
    ];
    const wrapper = mountBanner();
    await nextTick();
    const retry = buttonByAria(wrapper, 'Retry');
    const discard = buttonByAria(wrapper, 'Discard');

    h.ui.retryFailedWrite.mockResolvedValueOnce(false);
    await retry.trigger('click');
    await flushMicrotasks();
    expect(h.toastAdd).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));

    h.ui.discardFailedWrite.mockResolvedValueOnce(false);
    await discard.trigger('click');
    await flushMicrotasks();
    expect(h.ui.discardFailedWrite).toHaveBeenCalledWith(1);
    expect(h.toastAdd).toHaveBeenCalledTimes(2);
  });

  it('disables only the busy row while retrying and discards otherwise', async () => {
    h.ui.failedOutboxRows = [
      makeRow({ seq: 5, messageKey: 'ui:ui.prefs:theme:ui', error: { code: 'validation', message: 'bad' } }),
      makeRow({ seq: 6, messageKey: 'ui:ui.layout:layout:ui', error: { code: 'validation', message: 'bad' } }),
    ];
    const wrapper = mountBanner();
    await nextTick();
    let release!: (value: boolean) => void;
    h.ui.retryFailedWrite.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        release = resolve;
      }),
    );
    await buttonByAria(wrapper, 'Retry ui.prefs / theme').trigger('click');
    await flushMicrotasks();
    expect(buttonByAria(wrapper, 'Retry ui.prefs / theme').attributes('disabled')).toBeDefined();
    expect(buttonByAria(wrapper, 'Discard ui.prefs / theme').attributes('disabled')).toBeDefined();
    expect(buttonByAria(wrapper, 'Retry ui.layout / layout').attributes('disabled')).toBeUndefined();
    release(true);
    await flushMicrotasks();
    await nextTick();
    expect(
      buttonByAria(wrapper, 'Retry ui.prefs / theme').attributes('disabled'),
    ).toBeUndefined();

    h.ui.discardFailedWrite.mockResolvedValueOnce(true);
    await buttonByAria(wrapper, 'Discard ui.layout / layout').trigger('click');
    await flushMicrotasks();
    expect(h.ui.discardFailedWrite).toHaveBeenCalledWith(6);
    expect(h.toastAdd).not.toHaveBeenCalled();
  });
});
