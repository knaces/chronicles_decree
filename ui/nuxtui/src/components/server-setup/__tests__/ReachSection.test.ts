// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({ admin: null as any, session: null as any }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.admin = reactive({
    serverSetup: null as any,
    serverSetupError: null,
    loadServerSetup: vi.fn(async () => undefined),
    saveServerSettings: vi.fn(async () => ({ ok: true, value: null })),
  });
  mocks.session = reactive({ account: { has_password: true } });
  return { useAdminStore: () => mocks.admin, useSessionStore: () => mocks.session };
});

import ReachSection from '../ReachSection.vue';
import ServerSetupDialog from '../ServerSetupDialog.vue';

enableAutoUnmount(afterEach);

const inApp = (component: any, props: Record<string, unknown>) =>
  mount(UApp, { slots: { default: () => h(component, props) }, attachTo: document.body });
const query = (selector: string) => document.body.querySelector<HTMLElement>(selector);
async function click(selector: string) {
  query(selector)!.click();
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.account.has_password = true;
  mocks.admin.serverSetup = {
    listen: '127.0.0.1:8080',
    listen_fixed: '',
    network_address: '192.168.1.20',
    data_dir: '/data',
    os: 'linux',
    remote: false,
    meaning_allowed: false,
    server_compression: true,
    companion_used: true, companion_installed: false,
    companion_command: 'app -companion-setup',
  };
});

describe('ReachSection', () => {
  it('saves a new answer, and says why when the server keeps its address', async () => {
    inApp(ReachSection, { hasPassword: true });
    await flushPromises();
    expect(query('[data-devices-network-save]')).toBeNull();
    await click('[role="radio"][value="network"]');
    mocks.admin.saveServerSettings.mockResolvedValueOnce({ ok: false, error: { message: 'the address is in use' } });
    await click('[data-devices-network-save]');
    expect(mocks.admin.saveServerSettings).toHaveBeenCalledWith({ server: { listen: '0.0.0.0:8080' } });
    expect(query('[data-devices-network-error]')?.textContent).toContain('the address is in use');
  });

  it('opens the network without a password, with a warning', async () => {
    inApp(ReachSection, { hasPassword: false });
    await flushPromises();
    await click('[role="radio"][value="network"]');
    expect(query('[data-reach-password]')?.textContent).toContain('without signing in');
    expect((query('[data-devices-network-save]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a fixed address with its reason, and does not lock another device out', async () => {
    Object.assign(mocks.admin.serverSetup, { listen: '0.0.0.0:8080', listen_fixed: 'address', remote: true });
    inApp(ReachSection, { hasPassword: true });
    await flushPromises();
    expect(query('[data-reach-fixed]')?.textContent).toContain('CHRONICLES_LISTEN');
    expect((query('[role="radio"][value="local"]') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ServerSetupDialog', () => {
  it('starts from what the server does now and saves what changed', async () => {
    inApp(ServerSetupDialog, { open: true });
    await flushPromises();
    expect(query('[data-server-use] [role="radio"][aria-checked="true"]')).toBeNull();
    expect(query('[data-companion-setup-command]')?.textContent).toBe('app -companion-setup');
    await click('[data-companion-choice] [role="switch"]');
    expect(query('[data-companion-setup-command]')).toBeNull();
    await click('[role="radio"][value="network"]');
    expect(query('[data-server-compression]')).toBeNull();
    await click('[data-server-setup-save]');
    expect(mocks.admin.saveServerSettings).toHaveBeenCalledWith({
      server: { listen: '0.0.0.0:8080' },
      companion: { enabled: false },
      compression: { server: { enabled: false } },
    });
  });
});
