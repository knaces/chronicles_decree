// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({ media: null as any, guided: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const media = reactive({
    lightbox: null as { chatId: string; imageId: string } | null,
    inspector: null as { chatId: string; imageId: string } | null,
    collapsedGroups: {} as Record<string, true>,
    openLightbox: vi.fn(),
    closeLightbox: vi.fn(),
    openInspector: vi.fn(),
    closeInspector: vi.fn(),
    isGroupCollapsed: vi.fn(() => false),
    toggleGroup: vi.fn(),
  });
  const guided = reactive({ open: false });
  mocks.media = media;
  mocks.guided = guided;
  return { useMediaStore: () => media, useGuidedStore: () => guided };
});

vi.mock('@/surfaces/SurfaceHost.vue', async () => {
  const { defineComponent } = await import('vue');
  return {
    default: defineComponent({
      name: 'SurfaceHostStub',
      props: {
        surfaceId: { type: String, required: true },
        context: { type: Object, default: undefined },
      },
      template: '<div :data-stub-surface="surfaceId" />',
    }),
  };
});

import SelfDialogHost from '../SelfDialogHost.vue';
import { closeCommandPalette, commandPaletteOpen, openCommandPalette } from '@/surfaces/openers';
import { useMediaStore as useRealMediaStore } from '@/stores/media';

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  closeCommandPalette();
  mocks.media.lightbox = null;
  mocks.media.inspector = null;
  mocks.guided.open = false;
});

describe('SelfDialogHost', () => {
  it('renders nothing when no self-dialog target is open', () => {
    const wrapper = mount(SelfDialogHost);
    expect(wrapper.find('[data-self-dialog-host]').exists()).toBe(true);
    expect(wrapper.findAll('[data-stub-surface]')).toHaveLength(0);
    expect(wrapper.findAllComponents({ name: 'SurfaceHostStub' })).toHaveLength(0);
  });

  it('mounts the guided dialog surface from the guided store open state', async () => {
    const wrapper = mount(SelfDialogHost);
    mocks.guided.open = true;
    await nextTick();
    const hosts = wrapper.findAllComponents({ name: 'SurfaceHostStub' });
    expect(hosts).toHaveLength(1);
    expect(hosts[0]!.props('surfaceId')).toBe('guided.dialog');
    expect(hosts[0]!.props('context')).toEqual({ surfaceId: 'guided.dialog' });

    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    await nextTick();
    expect(
      wrapper.findAll('[data-stub-surface]').map((node) => node.attributes('data-stub-surface')),
    ).toEqual(['media.lightbox', 'guided.dialog']);

    mocks.guided.open = false;
    await nextTick();
    expect(
      wrapper.findAll('[data-stub-surface]').map((node) => node.attributes('data-stub-surface')),
    ).toEqual(['media.lightbox']);
  });

  it('renders the lightbox before the inspector with store-bound contexts and reacts to changes', async () => {
    const wrapper = mount(SelfDialogHost);

    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    await nextTick();
    let hosts = wrapper.findAllComponents({ name: 'SurfaceHostStub' });
    expect(hosts).toHaveLength(1);
    expect(hosts[0]!.props('surfaceId')).toBe('media.lightbox');
    expect(hosts[0]!.props('context')).toEqual({
      surfaceId: 'media.lightbox',
      chatId: 'c1',
      extra: { image: 'i1' },
    });

    mocks.media.inspector = { chatId: 'c1', imageId: 'i2' };
    await nextTick();
    expect(
      wrapper.findAll('[data-stub-surface]').map((node) => node.attributes('data-stub-surface')),
    ).toEqual(['media.lightbox', 'media.inspector']);
    hosts = wrapper.findAllComponents({ name: 'SurfaceHostStub' });
    expect(hosts[1]!.props('surfaceId')).toBe('media.inspector');
    expect(hosts[1]!.props('context')).toEqual({
      surfaceId: 'media.inspector',
      chatId: 'c1',
      extra: { image: 'i2' },
    });

    // Inspector closes first: lightbox stays mounted and keeps its own context.
    mocks.media.inspector = null;
    await nextTick();
    expect(
      wrapper.findAll('[data-stub-surface]').map((node) => node.attributes('data-stub-surface')),
    ).toEqual(['media.lightbox']);

    mocks.media.lightbox = null;
    await nextTick();
    expect(wrapper.findAll('[data-stub-surface]')).toHaveLength(0);
  });

  it('mounts the command palette self-dialog from the shared openers flag in the same root host', async () => {
    const wrapper = mount(SelfDialogHost);
    expect(commandPaletteOpen.value).toBe(false);
    expect(wrapper.findAll('[data-stub-surface]')).toHaveLength(0);

    expect(openCommandPalette()).toBe(true);
    expect(commandPaletteOpen.value).toBe(true);
    await nextTick();
    let hosts = wrapper.findAllComponents({ name: 'SurfaceHostStub' });
    expect(hosts).toHaveLength(1);
    expect(hosts[0]!.props('surfaceId')).toBe('app.command-palette');
    expect(hosts[0]!.props('context')).toEqual({ surfaceId: 'app.command-palette' });

    // Palette renders after the store-bound media dialog in the one host.
    mocks.media.lightbox = { chatId: 'c1', imageId: 'i1' };
    await nextTick();
    expect(
      wrapper.findAll('[data-stub-surface]').map((node) => node.attributes('data-stub-surface')),
    ).toEqual(['media.lightbox', 'app.command-palette']);

    closeCommandPalette();
    expect(commandPaletteOpen.value).toBe(false);
    await nextTick();
    hosts = wrapper.findAllComponents({ name: 'SurfaceHostStub' });
    expect(hosts).toHaveLength(1);
    expect(hosts[0]!.props('surfaceId')).toBe('media.lightbox');
  });
});

describe('media store dialog state', () => {
  it('keeps lightbox and inspector open/close independent so the topmost closes first', () => {
    setActivePinia(createPinia());
    const store = useRealMediaStore();

    store.openLightbox('c1', 'i1');
    store.openInspector('c1', 'i2');
    expect(store.lightbox).toEqual({ chatId: 'c1', imageId: 'i1' });
    expect(store.inspector).toEqual({ chatId: 'c1', imageId: 'i2' });

    // Closing the topmost inspector never clears the lightbox beneath it.
    store.closeInspector();
    expect(store.inspector).toBeNull();
    expect(store.lightbox).toEqual({ chatId: 'c1', imageId: 'i1' });

    // Reopening and closing the lightbox leaves a reopened inspector alone.
    store.openInspector('c1', 'i2');
    store.closeLightbox();
    expect(store.lightbox).toBeNull();
    expect(store.inspector).toEqual({ chatId: 'c1', imageId: 'i2' });

    // Session-only collapsed groups.
    expect(store.isGroupCollapsed('c1', 'turn:x')).toBe(false);
    store.toggleGroup('c1', 'turn:x');
    expect(store.isGroupCollapsed('c1', 'turn:x')).toBe(true);
    store.toggleGroup('c1', 'turn:x');
    expect(store.isGroupCollapsed('c1', 'turn:x')).toBe(false);
  });
});
