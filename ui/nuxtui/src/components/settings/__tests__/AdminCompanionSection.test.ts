// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toastText } from '@/composables/__tests__/toast-text';
import { enableAutoUnmount } from '@vue/test-utils';
import UBadge from '@nuxt/ui/components/Badge.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';

vi.mock('@/sync', async () => (await import('./admin-system-test-utils')).createAdminSystemSyncModule());

import AdminCompanionSection from '../admin/AdminCompanionSection.vue';
import {
  adminSystemHarness,
  companionStatusFixture,
  deferred,
  mountAdminSystemComponent,
  resetAdminSystemHarness,
  settleAdminSystem,
  syscontrolStatusFixture,
} from './admin-system-test-utils';

enableAutoUnmount(afterEach);

function setup(companion?: ReturnType<typeof companionStatusFixture>) {
  resetAdminSystemHarness();
  adminSystemHarness.statusGet.mockResolvedValue(
    syscontrolStatusFixture({ companion: companion ?? companionStatusFixture() }),
  );
}

function companionState(overrides: Parameters<typeof companionStatusFixture>[0]) {
  return syscontrolStatusFixture({ companion: companionStatusFixture(overrides) });
}

function field(app: ReturnType<typeof mountAdminSystemComponent>['app'], name: string) {
  return app.find(`[data-companion-field="${name}"]`);
}

function controlButton(
  app: ReturnType<typeof mountAdminSystemComponent>['app'],
  action: string,
) {
  return app.find(`[data-admin-control="companion-${action}"]`);
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AdminCompanionSection', () => {
  it('loads status and renders state badge and codec fields, with Refresh', async () => {
    setup(
      companionStatusFixture({
        state: 'running',
        running: true,
        ready: true,
        liveness: true,
        runtime: 'node',
        runtime_note: 'ok',
        model: 'llmlingua-2',
        default_model: 'fallback-model',
        models: ['llmlingua-2', 'llmlingua-2-int8'],
        restarts: 2,
        endpoint: 'http://127.0.0.1:8099',
        error: 'transient probe failure',
        backoff_until: 1760000060000,
      }),
    );
    const { app } = mountAdminSystemComponent(AdminCompanionSection);
    await settleAdminSystem();

    expect(app.find('[data-admin-section="companion"]').exists()).toBe(true);
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(1);
    expect(app.find('[data-companion-status]').exists()).toBe(true);

    const badge = app.findAllComponents(UBadge).find((entry) => entry.attributes('data-companion-state') !== undefined);
    expect(badge).toBeDefined();
    expect(badge!.text()).toBe('running');
    expect(badge!.props('color')).toBe('success');

    expect(field(app, 'running').text()).toBe('yes');
    expect(field(app, 'ready').text()).toBe('yes');
    expect(field(app, 'liveness').text()).toBe('yes');
    expect(field(app, 'runtime').text()).toBe('node - ok');
    expect(field(app, 'model').text()).toContain('llmlingua-2');
    expect(field(app, 'model').text()).toContain('available: llmlingua-2, llmlingua-2-int8');
    expect(field(app, 'restarts').text()).toBe('2');
    expect(field(app, 'endpoint').text()).toBe('http://127.0.0.1:8099');
    expect(field(app, 'error').text()).toBe('transient probe failure');
    expect(field(app, 'backoff').text()).not.toBe('none');

    // No companion config editing here.
    expect(app.find('[data-system-field]').exists()).toBe(false);

    await app.find('[data-companion-refresh]').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);
  });

  it('switches the companion off at once, and then shows neither controls nor how to install it', async () => {
    setup(companionStatusFixture({ state: 'not_set_up', setup_command: 'app -companion-setup' }));
    const { app } = mountAdminSystemComponent(AdminCompanionSection);
    await settleAdminSystem();
    expect(app.find('[data-companion-setup-command]').text()).toBe('app -companion-setup');
    expect(app.find('[data-companion-state]').text()).toBe('not installed');

    adminSystemHarness.statusGet.mockResolvedValue(
      companionState({ state: 'off', setup_command: 'app -companion-setup' }),
    );
    await app.find('[data-companion-choice] [role="switch"]').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.systemConfigUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ patch: { companion: { enabled: false } } }),
    );
    expect(app.find('[data-companion-off]').exists()).toBe(true);
    expect(app.find('[data-companion-setup-command]').exists()).toBe(false);
    expect(app.find('[data-companion-controls]').exists()).toBe(false);
  });

  it('shows loading skeleton and status error with Retry', async () => {
    resetAdminSystemHarness();
    const pending = deferred<ReturnType<typeof syscontrolStatusFixture>>();
    adminSystemHarness.statusGet.mockReturnValueOnce(pending.promise);
    const first = mountAdminSystemComponent(AdminCompanionSection);
    await settleAdminSystem();
    expect(first.app.find('[data-companion-loading]').exists()).toBe(true);
    expect(first.app.findAllComponents(USkeleton).length).toBeGreaterThan(0);
    pending.resolve(companionState({ state: 'ready' }));
    await settleAdminSystem();
    expect(first.app.find('[data-companion-loading]').exists()).toBe(false);
    expect(field(first.app, 'running').text()).toBe('yes');
    first.app.unmount();

    resetAdminSystemHarness();
    adminSystemHarness.statusGet.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'status offline',
    });
    const { app } = mountAdminSystemComponent(AdminCompanionSection);
    await settleAdminSystem();
    const error = app.find('[data-companion-error]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('status offline');
    await app.find('[data-companion-retry]').trigger('click');
    await settleAdminSystem();
    expect(app.find('[data-companion-error]').exists()).toBe(false);
    expect(field(app, 'running').text()).toBe('yes');
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);
  });

  it('disables controls with reasons, sends control payloads, reloads status, and shows feedback/errors', async () => {
    setup(companionStatusFixture({ state: 'ready', running: true }));
    const { app } = mountAdminSystemComponent(AdminCompanionSection);
    await settleAdminSystem();

    // Running: Start disabled, Stop/Restart enabled.
    expect(controlButton(app, 'start').attributes('disabled')).toBeDefined();
    expect(controlButton(app, 'start').attributes('title')).toBe('Companion is already running');
    expect(controlButton(app, 'stop').attributes('disabled')).toBeUndefined();
    expect(controlButton(app, 'restart').attributes('disabled')).toBeUndefined();

    // Stop -> stopped state.
    adminSystemHarness.companion.mockResolvedValueOnce({
      status: companionStatusFixture({ state: 'stopped', running: false, ready: false }),
    });
    adminSystemHarness.statusGet.mockResolvedValueOnce(
      companionState({ state: 'stopped', running: false, ready: false }),
    );
    await controlButton(app, 'stop').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.companion).toHaveBeenLastCalledWith('stop');
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(2);
    expect(toastText()).toContain(
      'Stop completed: state is now stopped.',
    );
    expect(controlButton(app, 'start').attributes('disabled')).toBeUndefined();
    expect(controlButton(app, 'stop').attributes('disabled')).toBeDefined();
    expect(controlButton(app, 'stop').attributes('title')).toBe('Companion is already stopped');
    expect(controlButton(app, 'restart').attributes('disabled')).toBeDefined();
    expect(controlButton(app, 'restart').attributes('title')).toBe('Start the companion first');

    // Start -> running state.
    adminSystemHarness.companion.mockResolvedValueOnce({
      status: companionStatusFixture({ state: 'ready', running: true }),
    });
    adminSystemHarness.statusGet.mockResolvedValueOnce(
      companionState({ state: 'ready', running: true }),
    );
    await controlButton(app, 'start').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.companion).toHaveBeenLastCalledWith('start');
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(3);
    expect(toastText()).toContain(
      'Start completed: state is now ready.',
    );
    expect(controlButton(app, 'start').attributes('disabled')).toBeDefined();
    expect(controlButton(app, 'stop').attributes('disabled')).toBeUndefined();
    expect(controlButton(app, 'restart').attributes('disabled')).toBeUndefined();

    // Restart -> running state stays ready.
    adminSystemHarness.companion.mockResolvedValueOnce({
      status: companionStatusFixture({ state: 'ready', running: true }),
    });
    adminSystemHarness.statusGet.mockResolvedValueOnce(
      companionState({ state: 'ready', running: true }),
    );
    await controlButton(app, 'restart').trigger('click');
    await settleAdminSystem();
    expect(adminSystemHarness.companion).toHaveBeenLastCalledWith('restart');
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(4);
    expect(toastText()).toContain(
      'Restart completed: state is now ready.',
    );

    // Error is inline and does not reload status or show stale feedback.
    adminSystemHarness.companion.mockRejectedValueOnce({
      status: 409,
      code: 'busy',
      message: 'companion busy',
    });
    await controlButton(app, 'stop').trigger('click');
    await settleAdminSystem();
    expect(app.find('[data-companion-control-error]').text()).toContain('companion busy');
    expect(app.find('[data-companion-feedback]').exists()).toBe(false);
    expect(adminSystemHarness.statusGet).toHaveBeenCalledTimes(4);
    expect(controlButton(app, 'stop').attributes('disabled')).toBeUndefined();
  });

  it('disables all companion controls while an action is in flight', async () => {
    setup(companionStatusFixture({ state: 'ready', running: true }));
    const pending = deferred<{ status: ReturnType<typeof companionStatusFixture> }>();
    adminSystemHarness.companion.mockReturnValueOnce(pending.promise);
    const { app } = mountAdminSystemComponent(AdminCompanionSection);
    await settleAdminSystem();

    await controlButton(app, 'stop').trigger('click');
    await settleAdminSystem();

    expect(controlButton(app, 'start').attributes('disabled')).toBeDefined();
    expect(controlButton(app, 'start').attributes('title')).toBe(
      'A companion control action is already running',
    );
    expect(controlButton(app, 'stop').attributes('disabled')).toBeDefined();
    expect(controlButton(app, 'stop').attributes('title')).toBe(
      'A companion control action is already running',
    );
    expect(controlButton(app, 'restart').attributes('disabled')).toBeDefined();
    expect(controlButton(app, 'restart').attributes('title')).toBe(
      'A companion control action is already running',
    );

    adminSystemHarness.statusGet.mockResolvedValueOnce(
      companionState({ state: 'stopped', running: false }),
    );
    pending.resolve({
      status: companionStatusFixture({ state: 'stopped', running: false }),
    });
    await settleAdminSystem();

    expect(toastText()).toContain(
      'Stop completed: state is now stopped.',
    );
    expect(controlButton(app, 'start').attributes('disabled')).toBeUndefined();
    expect(controlButton(app, 'stop').attributes('disabled')).toBeDefined();
  });
});
