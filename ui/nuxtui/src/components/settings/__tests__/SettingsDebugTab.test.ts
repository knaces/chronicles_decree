// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';

const mocks = vi.hoisted(() => ({
  ui: null as any,
  health: null as any,
  session: null as any,
  push: null as any,
}));

vi.mock('vue-router', () => {
  const push = vi.fn(async () => undefined);
  mocks.push = push;
  return { useRouter: () => ({ push }) };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({
    prefs: { theme: 'system', debug: { payloadPreview: false } },
    errorFor: vi.fn((..._args: unknown[]): any => null),
    setPref: vi.fn(async (_key: string, _value: unknown) => true),
  });
  ui.setPref.mockImplementation(async (key: string, value: unknown) => {
    (ui.prefs as Record<string, unknown>)[key] = value;
    return true;
  });
  const health = reactive({ isOnline: true, syncState: 'authenticated' });
  const session = reactive({
    state: 'authenticated',
    supported: true,
    capabilities: {
      api_version: 'v1',
      build_version: '1.2.3',
      features: { streaming: true, ui_state: true, backups: true, companion: true },
    } as any,
    userCount: 1,
    loginRequired: true,
    autoLogin: false,
    authMode: 'single',
  });
  mocks.ui = ui;
  mocks.health = health;
  mocks.session = session;
  return {
    useUiStateStore: () => ui,
    useHealthStore: () => health,
    useSessionStore: () => session,
  };
});

import SettingsDebugTab from '../SettingsDebugTab.vue';

enableAutoUnmount(afterEach);

function resetMocks(): void {
  mocks.ui.prefs = { theme: 'system', debug: { payloadPreview: false } };
  mocks.ui.errorFor.mockReset();
  mocks.ui.errorFor.mockReturnValue(null);
  mocks.ui.setPref.mockReset();
  mocks.ui.setPref.mockImplementation(async (key: string, value: unknown) => {
    (mocks.ui.prefs as Record<string, unknown>)[key] = value;
    return true;
  });
  mocks.health.isOnline = true;
  mocks.health.syncState = 'authenticated';
  mocks.session.state = 'authenticated';
  mocks.session.supported = true;
  mocks.session.capabilities = {
    api_version: 'v1',
    build_version: '1.2.3',
    features: { streaming: true, ui_state: true, backups: true, companion: true },
  };
  mocks.session.userCount = 1;
  mocks.session.loginRequired = true;
  mocks.session.autoLogin = false;
  mocks.push.mockReset();
  mocks.push.mockResolvedValue(undefined);
}

function mountTab() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SettingsDebugTab) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsDebugTab toggles', () => {
  it('binds the payloadPreview switch to ui.prefs.debug and persists each change immediately', async () => {
    const wrapper = mountTab();
    await settle();

    expect(wrapper.find('[data-settings-debug]').exists()).toBe(true);
    expect(wrapper.find('[data-debug-toggle="payloadPreview"]').exists()).toBe(true);
    expect(wrapper.find('[data-debug-toggle="showRaw"]').exists()).toBe(false);
    expect(wrapper.find('[data-debug-toggle-row="showRaw"]').exists()).toBe(false);

    const switches = wrapper.findAllComponents(USwitch) as any[];
    expect(switches).toHaveLength(2);
    expect(switches[0]!.props('modelValue')).toBe(false);

    await switches[0]!.vm.$emit('update:modelValue', true);
    await settle();
    expect(mocks.ui.setPref).toHaveBeenCalledWith('debug', { payloadPreview: true });
    expect(mocks.ui.prefs.debug).toEqual({ payloadPreview: true });

    await switches[0]!.vm.$emit('update:modelValue', false);
    await settle();
    expect(mocks.ui.setPref).toHaveBeenLastCalledWith('debug', { payloadPreview: false });
    expect(mocks.ui.prefs.debug).toEqual({ payloadPreview: false });

    expect(wrapper.find('[data-footer-save]').exists()).toBe(false);
  });

  it('turns the rebuild hint back on', async () => {
    Object.assign(mocks.ui.prefs, { rebuildHint: false });
    const wrapper = mountTab();
    await settle();
    const toggle = wrapper
      .findAllComponents(USwitch)
      .find((entry) => entry.attributes('data-debug-toggle') === 'rebuildHint')!;
    expect(toggle.props('modelValue')).toBe(false);
    toggle.vm.$emit('update:modelValue', true);
    await settle();
    expect(mocks.ui.setPref).toHaveBeenLastCalledWith('rebuildHint', true);
  });

  it('shows an inline error when a debug pref write fails and clears it on the next successful write', async () => {
    mocks.ui.setPref.mockResolvedValueOnce(false);
    mocks.ui.errorFor.mockReturnValueOnce({
      message: 'Failed to save debug preference.',
      code: 'ui_state',
      requestId: 'req-debug',
    });
    const wrapper = mountTab();
    await settle();

    const switches = wrapper.findAllComponents(USwitch) as any[];
    await switches[0]!.vm.$emit('update:modelValue', true);
    await settle();

    expect(mocks.ui.errorFor).toHaveBeenCalledWith('ui.prefs', 'debug', 'ui');
    const alert = wrapper.find('[data-debug-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Failed to save debug preference.');
    expect(alert.text()).toContain('Request ID: req-debug');
    expect(mocks.ui.prefs.debug).toEqual({ payloadPreview: false });

    await switches[0]!.vm.$emit('update:modelValue', true);
    await settle();
    expect(wrapper.find('[data-debug-error]').exists()).toBe(false);
    expect(mocks.ui.prefs.debug.payloadPreview).toBe(true);
  });
});

describe('SettingsDebugTab health and capabilities', () => {
  it('renders sync/health, auth, SharedWorker, and version summary values', async () => {
    mocks.session.state = 'step_up';
    mocks.session.supported = false;
    mocks.session.userCount = 3;
    mocks.session.loginRequired = true;
    mocks.session.autoLogin = false;
    mocks.health.isOnline = false;
    mocks.health.syncState = 'step_up';
    mocks.session.capabilities = {
      api_version: 'v9',
      build_version: '9.9.9',
      features: { streaming: true },
    };
    const wrapper = mountTab();
    await settle();

    const health = wrapper.find('[data-debug-health]');
    expect(health.exists()).toBe(true);
    expect(health.find('[data-debug-health-field="session-state"]').text()).toBe('step_up');
    expect(health.find('[data-debug-health-field="auth"]').text()).toBe(
      '3 users - login required',
    );
    expect(health.find('[data-debug-health-field="shared-worker"]').text()).toBe('Not supported');
    expect(health.find('[data-debug-health-field="online"]').text()).toBe('no');
    expect(health.find('[data-debug-health-field="sync-state"]').text()).toBe('step_up');
    expect(health.find('[data-debug-health-field="build-version"]').text()).toBe('9.9.9');
    expect(health.find('[data-debug-health-field="api-version"]').text()).toBe('v9');
  });

  it('lists capabilities and renders diagnostics links when features/api are available, navigating to existing surfaces', async () => {
    const wrapper = mountTab();
    await settle();

    const rows = wrapper.findAll('[data-debug-feature]');
    expect(rows.map((row) => row.attributes('data-debug-feature'))).toEqual([
      'backups',
      'companion',
      'streaming',
      'ui_state',
    ]);
    expect(wrapper.find('[data-debug-feature="streaming"]').text()).toContain('on');
    expect(wrapper.find('[data-debug-feature="backups"]').text()).toContain('on');

    for (const id of [
      'payload-preview',
      'context-inspector',
      'connection-test',
      'backups',
      'companion',
    ]) {
      expect(wrapper.find(`[data-debug-diag-link="${id}"]`).exists(), id).toBe(true);
    }
    expect(wrapper.find('[data-debug-diag-link="payload-preview"]').text()).toBe('In chat');

    const payloadItem = wrapper
      .findAll('[data-debug-diagnostics-links] > div')
      .find((node) => node.text().includes('Payload preview'));
    expect(payloadItem?.text()).toContain('Context');

    const switches = wrapper.findAllComponents(USwitch) as any[];
    await switches[0]!.vm.$emit('update:modelValue', true);
    await settle();
    expect(payloadItem?.text()).toContain('use the payload preview section');

    await wrapper.find('[data-debug-diag-link="connection-test"]').trigger('click');
    await settle();
    expect(mocks.push).toHaveBeenNthCalledWith(1, '/connections');

    await wrapper.find('[data-debug-diag-link="backups"]').trigger('click');
    await settle();
    expect(mocks.push).toHaveBeenNthCalledWith(2, '/settings/admin');

    await wrapper.find('[data-debug-diag-link="companion"]').trigger('click');
    await settle();
    expect(mocks.push).toHaveBeenNthCalledWith(3, '/settings/admin');

    expect(wrapper.text()).not.toMatch(/state dump|stored-request capture|capture\/replay/i);
  });

  it('gates diagnostics links by capabilities and shows the absent state when capabilities are null', async () => {
    mocks.session.capabilities = {
      api_version: 'v1',
      build_version: '1.2.3',
      features: { streaming: false, ui_state: false, backups: false, companion: false },
    };
    const wrapper = mountTab();
    await settle();

    for (const id of [
      'payload-preview',
      'context-inspector',
      'backups',
      'companion',
    ]) {
      expect(wrapper.find(`[data-debug-diag-link="${id}"]`).exists(), id).toBe(false);
    }
    // Connection test is gated by an available API version, not the disabled features.
    expect(wrapper.find('[data-debug-diag-link="connection-test"]').exists()).toBe(true);

    mocks.session.capabilities = null;
    await settle();
    expect(wrapper.find('[data-debug-diag-link="connection-test"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-debug-diag-link]')).toHaveLength(0);
    expect(wrapper.find('[data-debug-capabilities-empty]').text()).toContain(
      'Waiting for the server.',
    );
    expect(wrapper.find('[data-debug-features]').exists()).toBe(false);
    const health = wrapper.find('[data-debug-health]');
    expect(health.find('[data-debug-health-field="build-version"]').text()).toBe('n/a');
    expect(health.find('[data-debug-health-field="api-version"]').text()).toBe('n/a');
  });

  it('shows an empty diagnostics note when features are disabled except no api version', async () => {
    mocks.session.capabilities = {
      api_version: '',
      build_version: '',
      features: { streaming: false, ui_state: false, backups: false, companion: false },
    };
    const wrapper = mountTab();
    await settle();
    expect(wrapper.findAll('[data-debug-diag-link]')).toHaveLength(0);
    expect(wrapper.find('[data-debug-diagnostics-empty]').text()).toContain(
      'This server offers no diagnostics.',
    );
  });
});
