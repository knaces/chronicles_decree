// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';

vi.mock('@/components/container/DialogContainer.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'DialogContainerStub',
      props: {
        mode: { type: String, default: 'modal' },
        open: { type: Boolean, default: false },
        title: { type: String, default: '' },
        closable: { type: Boolean, default: true },
        dismissible: { type: Boolean, default: true },
      },
      emits: ['update:open'],
      setup(_props, { slots }) {
        return () => h('div', { 'data-dialog-stub': '' }, [slots.body?.(), slots.footer?.()]);
      },
    }),
  };
});

vi.mock('@/surfaces/SurfaceHost.vue', async () => {
  const { computed, defineComponent, h } = await import('vue');
  const { useOverlayDialogFooter } = await import('@/composables/overlay-dialog-footer');
  return {
    default: defineComponent({
      name: 'SurfaceHostStub',
      props: {
        surfaceId: { type: String, required: true },
        context: { type: Object, default: undefined },
        flow: { type: Boolean, default: false },
      },
      setup(props) {
        const busy = computed(() => {
          const context = props.context as { extra?: Record<string, string> } | undefined;
          return context?.extra?.busy === 'true';
        });
        useOverlayDialogFooter(busy);
        return () =>
          h('div', { 'data-surface-stub': props.surfaceId });
      },
    }),
  };
});

import OverlaySurfaceDialog from '../OverlaySurfaceDialog.vue';
import { closeOverlay, openOverlay, overlayState } from '@/surfaces/overlay';

enableAutoUnmount(afterEach);

beforeEach(() => {
  closeOverlay();
});

afterEach(() => {
  closeOverlay();
});

function dialogStub(wrapper: ReturnType<typeof mount>) {
  return wrapper.findComponent({ name: 'DialogContainerStub' });
}

describe('OverlaySurfaceDialog instance close scoping', () => {
  it('titles from the surface registry and renders the body only while open', () => {
    const closed = mount(OverlaySurfaceDialog, {
      props: { open: false, surfaceId: 'app.shortcuts' },
    });
    expect(dialogStub(closed).props('title')).toBe('Keyboard shortcuts');
    expect(closed.find('[data-surface-stub]').exists()).toBe(false);

    const open = mount(OverlaySurfaceDialog, {
      props: {
        open: true,
        surfaceId: 'app.shortcuts',
        context: { surfaceId: 'app.shortcuts' },
      },
    });
    expect(open.find('[data-surface-stub]').exists()).toBe(true);
    expect(open.find('[data-surface-stub]').attributes('data-surface-stub')).toBe('app.shortcuts');
    expect(open.findAll('[data-overlay-dialog-footer]')).toHaveLength(1);
  });

  it('renders slideover surfaces as the registry-declared drawer variant', () => {
    const settings = mount(OverlaySurfaceDialog, {
      props: { open: true, surfaceId: 'chat.settings', context: { surfaceId: 'chat.settings' } },
    });
    expect(dialogStub(settings).props('mode')).toBe('slideover');
    expect(settings.find('[data-surface-stub]').exists()).toBe(true);

    // Other overlay surfaces keep the default centered modal frame.
    const turnInfo = mount(OverlaySurfaceDialog, {
      props: { open: true, surfaceId: 'chat.turn-info', context: { surfaceId: 'chat.turn-info' } },
    });
    expect(dialogStub(turnInfo).props('mode')).toBe('modal');
    expect(turnInfo.find('[data-surface-stub]').exists()).toBe(true);
  });

  it('clears only the overlay state object the dialog instance was opened from', async () => {
    expect(openOverlay('app.shortcuts')).toBe(true);
    const openedState = overlayState.value!;
    const wrapper = mount(OverlaySurfaceDialog, {
      props: {
        open: true,
        surfaceId: 'app.shortcuts',
        context: openedState.context,
        openedState,
      },
    });

    dialogStub(wrapper).vm.$emit('update:open', false);
    await nextTick();
    expect(overlayState.value).toBeNull();
    expect(wrapper.emitted('update:open')).toEqual([[false]]);
    expect(wrapper.emitted('close')).toEqual([[]]);

    // A stale instance closing after a newer open must not clear the newer overlay.
    expect(openOverlay('app.shortcuts')).toBe(true);
    const stale = overlayState.value!;
    expect(openOverlay('chat.party', { surfaceId: 'chat.party', chatId: 'c1' })).toBe(true);
    const staleWrapper = mount(OverlaySurfaceDialog, {
      props: {
        open: true,
        surfaceId: 'app.shortcuts',
        context: stale.context,
        openedState: stale,
      },
    });
    dialogStub(staleWrapper).vm.$emit('update:open', false);
    await nextTick();
    expect(overlayState.value?.surfaceId).toBe('chat.party');
    expect(staleWrapper.emitted('update:open')).toEqual([[false]]);
    expect(staleWrapper.emitted('close')).toEqual([[]]);
  });

  it('blocks close and dismiss while a flow reports busy', async () => {
    const context = {
      surfaceId: 'library.import',
      extra: { flow: 'import', busy: 'true' },
    };
    expect(openOverlay('library.import', context)).toBe(true);
    const openedState = overlayState.value!;
    const wrapper = mount(OverlaySurfaceDialog, {
      props: {
        open: true,
        surfaceId: 'library.import',
        context,
        openedState,
      },
    });
    await nextTick();
    expect(dialogStub(wrapper).props('closable')).toBe(false);
    expect(dialogStub(wrapper).props('dismissible')).toBe(false);

    dialogStub(wrapper).vm.$emit('update:open', false);
    await nextTick();
    expect(overlayState.value?.surfaceId).toBe('library.import');
    expect(wrapper.emitted('update:open')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
  });
});
