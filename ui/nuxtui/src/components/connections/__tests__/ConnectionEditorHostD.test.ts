// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, provide } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { SecretDTO } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./connection-test-utils')).createConnectionSyncModule());

import ConnectionEditorHost from '../ConnectionEditorHost.vue';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import {
  apiFixture,
  connectionFixture,
  connHarness,
  mountInApp,
  query,
  resetConnectionHarness,
  secretFixture,
  settle,
} from './connection-test-utils';
import { effectiveResponse } from './connection-test-utils';

enableAutoUnmount(afterEach);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function secretContext(id: string, extra?: Record<string, string>) {
  return {
    surfaceId: 'connection.editor',
    entityKind: 'secret',
    entityId: id,
    ...(extra ? { extra } : {}),
  };
}

function mountHostWithChrome(context: object | undefined, chrome: object) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const Host = defineComponent({
    name: 'ConnectionEditorHostChromeHost',
    setup() {
      provide(WINDOW_CHROME_KEY, chrome as never);
      return () => h(ConnectionEditorHost, { context: context as never });
    },
  });
  return mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(Host) },
    attachTo: document.body,
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetConnectionHarness();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ConnectionEditorHost', () => {
  it('shows loading while stores load, then dispatches SecretEditor with idempotent loads', async () => {
    const secretsPending = deferred<SecretDTO[]>();
    connHarness.secrets.list.mockReturnValueOnce(secretsPending.promise);
    const { app } = mountInApp(ConnectionEditorHost, {
      context: secretContext('Key'),
    });
    await nextTick();
    await nextTick();
    const host = app.find('[data-connection-editor-host]');
    expect(host.exists()).toBe(true);
    expect(host.attributes('data-editor-kind')).toBe('secret');
    expect(app.find('[data-editor-loading]').exists()).toBe(true);

    secretsPending.resolve([secretFixture('Key', { account: 'work', revision: 2 })]);
    await settle();
    expect(app.find('[data-editor-loading]').exists()).toBe(false);
    expect(query('[data-secret-editor]').getAttribute('data-secret-id')).toBe('Key');
    expect(query<HTMLInputElement>('[data-secret-name]').value).toBe('Key');
    // Idempotent: watch + mounted ensure share single-flight loads.
    expect(connHarness.connections.list).toHaveBeenCalledTimes(1);
    expect(connHarness.apis.list).toHaveBeenCalledTimes(1);
    expect(connHarness.secrets.list).toHaveBeenCalledTimes(1);
    expect(connHarness.profile.effectiveGet).toHaveBeenCalledTimes(1);
  });

  it('shows missing and error states with Retry refreshing the owning loaders', async () => {
    connHarness.secrets.list.mockResolvedValueOnce([]);
    const missing = mountInApp(ConnectionEditorHost, { context: secretContext('ghost') });
    await settle();
    expect(missing.app.find('[data-editor-missing]').text()).toContain(
      'Secret "ghost" was not found.',
    );
    expect(missing.app.find('[data-editor-missing]').attributes('data-editor-kind')).toBe('secret');

    // Retry refreshes the secrets list and renders the editor once found.
    connHarness.secrets.list.mockResolvedValueOnce([secretFixture('ghost', { account: 'x' })]);
    await missing.app.find('[data-editor-missing-retry]').trigger('click');
    await settle();
    expect(connHarness.secrets.list).toHaveBeenCalledTimes(2);
    expect(query('[data-secret-editor]').getAttribute('data-secret-id')).toBe('ghost');
    missing.app.unmount();
    document.body.innerHTML = '';

    resetConnectionHarness();
    connHarness.secrets.list.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'secrets offline',
    });
    const errored = mountInApp(ConnectionEditorHost, { context: secretContext('Key') });
    await settle();
    expect(errored.app.find('[data-editor-load-error]').text()).toContain('secrets offline');
    expect(errored.app.find('[data-editor-load-retry]').exists()).toBe(true);
    connHarness.secrets.list.mockResolvedValueOnce([secretFixture('Key')]);
    await errored.app.find('[data-editor-load-retry]').trigger('click');
    await settle();
    expect(query('[data-secret-editor]').getAttribute('data-secret-id')).toBe('Key');
  });

  it('opens a create draft from extra.create=1 without requiring an existing entity', async () => {
    connHarness.secrets.list.mockResolvedValue([secretFixture('Existing')]);
    const { app } = mountInApp(ConnectionEditorHost, {
      context: secretContext('', { create: '1' }),
    });
    await settle();
    expect(app.find('[data-editor-missing]').exists()).toBe(false);
    expect(query('[data-secret-editor]').getAttribute('data-secret-id')).toBe('');
    expect(query('[data-footer-save]').textContent).toContain('Create secret');
  });

  it('dispatches ApiEditor and ConnectionEditor with the normalized context', async () => {
    connHarness.apis.list.mockResolvedValue([apiFixture('api1', { name: 'API One' })]);
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);
    const api = mountInApp(ConnectionEditorHost, {
      context: { surfaceId: 'connection.editor', entityKind: 'api', entityId: 'api1' },
    });
    await settle();
    expect(api.app.find('[data-connection-editor-host]').attributes('data-editor-kind')).toBe('api');
    expect(query('[data-api-editor]').getAttribute('data-api-id')).toBe('api1');
    api.app.unmount();
    document.body.innerHTML = '';

    resetConnectionHarness();
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', { name: 'Chat One', api_id: 'api1', cache_identity: 'cache-a' }),
    ]);
    connHarness.apis.list.mockResolvedValue([apiFixture('api1', { name: 'API One' })]);
    connHarness.profile.effectiveGet.mockResolvedValue(
      effectiveResponse({ chat: { connection_id: 'conn1' } }),
    );
    const conn = mountInApp(ConnectionEditorHost, {
      context: { surfaceId: 'connection.editor', entityKind: 'connection', entityId: 'conn1' },
    });
    await settle();
    expect(conn.app.find('[data-connection-editor-host]').attributes('data-editor-kind')).toBe(
      'connection',
    );
    expect(query('[data-connection-editor]').getAttribute('data-connection-id')).toBe('conn1');
    expect(query('[data-connection-cache-identity]').textContent).toContain('cache-a');
    expect(query('[data-connection-role-stars]').textContent).toContain('Normal chat');
  });

  it('renders DetailEmpty for invalid contexts and a single injected window chrome for popout editing', async () => {
    const invalid = mountInApp(ConnectionEditorHost, {});
    await settle();
    expect(invalid.app.find('[data-detail-empty]').exists()).toBe(true);
    expect(invalid.app.find('[data-connection-editor-host]').attributes('data-editor-kind')).toBe('');
    invalid.app.unmount();
    document.body.innerHTML = '';

    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);
    const close = vi.fn();
    const dock = vi.fn();
    const app = mountHostWithChrome(secretContext('Key'), {
      closable: true,
      close,
      dock: { label: 'Dock', ariaLabel: 'Dock Editor back into the app', onClick: dock },
    });
    await vi.waitFor(() => {
      expect(app.find('[data-secret-editor]').exists()).toBe(true);
    });
    await flushPromises();
    const containers = app.findAll('[data-app-container]');
    expect(containers).toHaveLength(1);
    expect(containers[0]!.attributes('data-variant')).toBe('window');
    await app.find('[data-container-header] button[aria-label="Close"]').trigger('click');
    expect(close).toHaveBeenCalledTimes(1);
    await app.find('[data-window-dock]').trigger('click');
    expect(dock).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it('resolves connection.editor through SurfaceHost/registry to the host body', async () => {
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', { name: 'Chat One', api_id: 'api1' }),
    ]);
    connHarness.apis.list.mockResolvedValue([apiFixture('api1', { name: 'API One' })]);
    const pinia = createPinia();
    setActivePinia(pinia);
    const app = mount(UApp, {
      props: { toaster: null },
      global: { plugins: [pinia] },
      slots: {
        default: () =>
          h(SurfaceHost, {
            surfaceId: 'connection.editor',
            context: {
              surfaceId: 'connection.editor',
              entityKind: 'connection',
              entityId: 'conn1',
            },
          }),
      },
      attachTo: document.body,
    });
    await vi.waitFor(() => {
      expect(app.find('[data-connection-editor-host]').exists()).toBe(true);
    });
    await settle();
    expect(app.find('[data-connection-editor-host]').attributes('data-editor-kind')).toBe(
      'connection',
    );
    expect(app.find('[data-connection-editor]').exists()).toBe(true);
  });
});
