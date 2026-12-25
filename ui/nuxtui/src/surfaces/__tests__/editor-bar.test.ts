// @vitest-environment happy-dom
// The bar above an open record in its host: pop out opens the record's window,
// Close is there only when the host provides it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, provide, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import EditorBar from '@/components/container/EditorBar.vue';
import { EDITOR_CLOSE_KEY } from '@/components/container/editor-host';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import type { SurfaceDefinition } from '../types';

const dirty = ref(false);
const def: SurfaceDefinition = {
  id: 'library.universe',
  title: () => 'Ember',
  contexts: ['entity'],
  hosts: ['page', 'window'],
  defaultHost: 'page',
  instanceKey: (context) => context?.entityId ?? '',
  load: async () => ({
    default: defineComponent(() => () => h(EditorBar, { title: 'Ember', dirty: dirty.value })),
  }),
};
let hosts: SurfaceDefinition['hosts'] = def.hosts;

vi.mock('../registry', () => ({
  getSurface: (id?: string | null) => (id === 'library.universe' ? { ...def, hosts } : undefined),
  canHostSurface: (_id: string, host: 'page' | 'window') => hosts.includes(host),
}));
const recorded = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/stores', () => ({
  useUiStateStore: () => ({ recordWindowOpen: recorded, recordWindowClosed: vi.fn(), openWindows: [] }),
}));

import SurfaceHost from '../SurfaceHost.vue';

enableAutoUnmount(afterEach);
const opened = vi.fn();
beforeEach(() => {
  dirty.value = false;
  hosts = def.hosts;
  recorded.mockClear();
  useToast().clear();
  opened.mockReset().mockReturnValue({ focus: vi.fn(), closed: false, location: {} });
  vi.stubGlobal('open', opened);
});
afterEach(() => vi.unstubAllGlobals());

async function mountEditor(options: { close?: () => void; inWindow?: boolean; entityId?: string } = {}) {
  const Host = defineComponent({
    setup() {
      if (options.close) provide(EDITOR_CLOSE_KEY, ref(options.close));
      if (options.inWindow) provide(WINDOW_CHROME_KEY, {} as never);
      return () =>
        h(SurfaceHost, {
          surfaceId: 'library.universe',
          context: { surfaceId: 'library.universe', entityKind: 'universe', entityId: options.entityId ?? 'u1' },
        } as never);
    },
  });
  const app = mount(UApp, { props: { toaster: null }, slots: { default: () => h(Host) }, attachTo: document.body });
  await flushPromises();
  expect(app.find('[data-editor-bar]').exists()).toBe(true);
  return app;
}

describe('EditorBar in its host', () => {
  it('opens the record in its own window', async () => {
    const app = await mountEditor();
    await app.find('[data-editor-popout]').trigger('click');
    expect(opened).toHaveBeenCalledTimes(1);
    const url = new URL(String(opened.mock.calls[0]![0]), 'http://localhost');
    expect(url.href).toContain('library.universe');
    expect(url.href).toContain('u1');
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(useToast().toasts.value).toEqual([]);
  });

  it('says so when the browser blocks the window', async () => {
    opened.mockReturnValue(null);
    const app = await mountEditor({ entityId: 'u2' });
    await app.find('[data-editor-popout]').trigger('click');
    expect(useToast().toasts.value).toHaveLength(1);
    expect(recorded).not.toHaveBeenCalled();
  });

  it('keeps unsaved changes here: pop out waits for Save or Cancel', async () => {
    dirty.value = true;
    const app = await mountEditor();
    expect(app.find('[data-editor-popout]').attributes('disabled')).toBeDefined();
  });

  it('draws pop out only where a window can open from', async () => {
    expect((await mountEditor({ inWindow: true })).find('[data-editor-popout]').exists()).toBe(false);
    hosts = ['page'];
    expect((await mountEditor()).find('[data-editor-popout]').exists()).toBe(false);
  });

  it('draws Close only when the host provides it', async () => {
    expect((await mountEditor()).find('[data-editor-close]').exists()).toBe(false);
    const close = vi.fn();
    await (await mountEditor({ close })).find('[data-editor-close]').trigger('click');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
