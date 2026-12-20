// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, reactive } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import SplitPaneLayout from '../SplitPaneLayout.vue';
import type { PaneDescriptor } from '../types';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

function propsFromState(state: { panes: PaneDescriptor[]; widths: number[] }) {
  return {
    panes: state.panes,
    widths: state.widths,
    onResize: (payload: { index: number; widths: number[] }) => {
      state.widths = payload.widths;
    },
    onCollapse: (payload: { index: number; collapsed: boolean }) => {
      state.panes = state.panes.map((pane, index) =>
        index === payload.index ? { ...pane, collapsed: payload.collapsed } : pane,
      );
    },
  };
}

const PANES = [
  { id: 'list', title: 'List', minWidth: 200, maxWidth: 400 },
  { id: 'detail', title: 'Detail', minWidth: 200, maxWidth: 400 },
];

describe('SplitPaneLayout', () => {
  it('renders pane slots and emits clamped width arrays from drag sliders', async () => {
    const wrapper = mountInApp(SplitPaneLayout, {
      props: { panes: PANES, widths: [300, 300] },
      slots: {
        'pane-0': () => h('div', { 'data-test-pane': 'list' }, 'List pane'),
        'pane-1': () => h('div', { 'data-test-pane': 'detail' }, 'Detail pane'),
      },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test-pane="list"]').text()).toBe('List pane');
    expect(wrapper.find('[data-test-pane="detail"]').text()).toBe('Detail pane');
    expect(wrapper.find('[data-pane-id="list"]').attributes('data-collapsed')).toBe('false');

    const handles = wrapper.findAll('[data-pane-resize]');
    expect(handles).toHaveLength(1);
    const handle = handles[0]!.element as HTMLElement;
    const listPane = wrapper.find('[data-pane-id="list"]').element as HTMLElement;
    const detailPane = wrapper.find('[data-pane-id="detail"]').element as HTMLElement;
    expect(listPane.id).toBeTruthy();
    expect(detailPane.id).toBeTruthy();
    expect(listPane.id).not.toBe(detailPane.id);
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-controls')).toBe(`${listPane.id} ${detailPane.id}`);
    expect(handle.getAttribute('aria-valuemin')).toBe('200');
    expect(handle.getAttribute('aria-valuemax')).toBe('400');
    expect(handle.getAttribute('aria-valuenow')).toBe('300');

    // Drag right far: left clamps to 400, right gives back the remainder to 200.
    handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 700 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 700 }));
    expect(wrapper.emitted('resize')?.at(-1)).toEqual([{ index: 0, widths: [400, 200] }]);

    // Drag left far: left clamps to 200, right absorbs up to 400.
    handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: -300 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: -300 }));
    expect(wrapper.emitted('resize')?.at(-1)).toEqual([{ index: 0, widths: [200, 400] }]);
  });

  it('emits collapse from pane slot affordances and from the collapsed expand strip', async () => {
    const expanded = mountInApp(SplitPaneLayout, {
      props: { panes: PANES, widths: [300, 300] },
      slots: {
        'pane-0': (props: { collapse: () => void }) =>
          h('button', { 'data-test-collapse': '', onClick: () => props.collapse() }, 'Collapse'),
      },
    });
    await expanded.vm.$nextTick();
    await expanded.find('[data-test-collapse]').trigger('click');
    expect(expanded.emitted('collapse')?.[0]).toEqual([{ index: 0, collapsed: true }]);

    const collapsed = mountInApp(SplitPaneLayout, {
      props: {
        panes: [PANES[0]!, { ...PANES[1]!, collapsed: true }],
        widths: [300, 300],
      },
    });
    await collapsed.vm.$nextTick();
    const expand = collapsed.find('button[aria-label="Expand Detail"]');
    expect(expand.exists()).toBe(true);
    await expand.trigger('click');
    expect(collapsed.emitted('collapse')?.[0]).toEqual([{ index: 1, collapsed: false }]);
  });

  it('updates separator aria values on parent resizes and hides handles around collapsed panes', async () => {
    const state: { panes: PaneDescriptor[]; widths: number[] } = reactive({
      panes: [
        { id: 'list', title: 'List', minWidth: 200, maxWidth: 400 },
        { id: 'detail', title: 'Detail', minWidth: 200, maxWidth: 400 },
      ],
      widths: [300, 300],
    });
    const Host = defineComponent({
      name: 'SplitPaneHost',
      setup() {
        return () =>
          h(SplitPaneLayout, propsFromState(state), {
            'pane-0': () => h('div', 'List'),
            'pane-1': () => h('div', 'Detail'),
          });
      },
    });
    const wrapper = mountInApp(Host);
    await wrapper.vm.$nextTick();
    const layout = wrapper.findComponent(SplitPaneLayout);
    const handle = () => layout.find('[data-pane-resize]');
    expect(handle().attributes('aria-valuenow')).toBe('300');

    state.widths = [380, 220];
    await wrapper.vm.$nextTick();
    expect(handle().attributes('aria-valuenow')).toBe('380');
    expect(handle().attributes('aria-valuemax')).toBe('400');

    const listId = layout.find('[data-pane-id="list"]').element.id;
    const detailId = layout.find('[data-pane-id="detail"]').element.id;
    expect(handle().attributes('aria-controls')).toBe(`${listId} ${detailId}`);

    // Adjacent collapsed pane hides the boundary separator; expanding restores it.
    state.panes = [state.panes[0]!, { ...state.panes[1]!, collapsed: true }];
    await wrapper.vm.$nextTick();
    expect(handle().exists()).toBe(false);
    state.panes = [
      { id: 'list', title: 'List', minWidth: 200, maxWidth: 400 },
      { id: 'detail', title: 'Detail', minWidth: 200, maxWidth: 400 },
    ];
    await wrapper.vm.$nextTick();
    expect(handle().exists()).toBe(true);
    expect(handle().attributes('aria-valuenow')).toBe('380');
  });

  it('supports a flexible pane with min-width only while other panes stay px-clamped', async () => {
    const flexPanes = [
      { id: 'list', title: 'List', minWidth: 200, maxWidth: 400 },
      { id: 'detail', title: 'Detail', minWidth: 240, flex: true },
    ];
    const wrapper = mountInApp(SplitPaneLayout, {
      props: { panes: flexPanes, widths: [320, 900] },
      slots: {
        'pane-0': () => h('div', { 'data-test-pane': 'list' }, 'List'),
        'pane-1': () => h('div', { 'data-test-pane': 'detail' }, 'Detail'),
      },
    });
    await wrapper.vm.$nextTick();

    const listSection = wrapper.find('[data-pane-id="list"]').element as HTMLElement;
    const detailSection = wrapper.find('[data-pane-id="detail"]').element as HTMLElement;
    expect(listSection.style.width).toBe('320px');
    expect(listSection.style.maxWidth).toBe('100%');
    expect(detailSection.style.width).toBe('');
    expect(detailSection.style.minWidth).toBe('min(240px, 100%)');
    expect(wrapper.find('[data-pane-id="detail"]').attributes('data-flex')).toBe('true');

    // Small drag right: flexible detail keeps its 900px allocation (no 640 max clamp).
    const handle = wrapper.find('[data-pane-resize]').element as HTMLElement;
    handle.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }),
    );
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 110 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 110 }));
    expect(wrapper.emitted('resize')?.at(-1)).toEqual([{ index: 0, widths: [330, 890] }]);

    // Drag right far: list clamps at its 400 max; flex detail takes the rest.
    handle.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }),
    );
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 800 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 800 }));
    expect(wrapper.emitted('resize')?.at(-1)).toEqual([{ index: 0, widths: [400, 820] }]);
  });

  it('nudges widths with unmodified arrows and leaves boundary no-ops unprevented', async () => {
    const wrapper = mountInApp(SplitPaneLayout, {
      props: { panes: PANES, widths: [300, 300] },
      slots: {
        'pane-0': () => h('div', 'List'),
        'pane-1': () => h('div', 'Detail'),
      },
    });
    await wrapper.vm.$nextTick();
    const handle = wrapper.find('[data-pane-resize]').element as HTMLElement;

    const right = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    handle.dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);
    expect(wrapper.emitted('resize')?.at(-1)).toEqual([{ index: 0, widths: [316, 284] }]);

    const ctrlRight = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    handle.dispatchEvent(ctrlRight);
    expect(ctrlRight.defaultPrevented).toBe(false);
    expect(wrapper.emitted('resize')).toHaveLength(1);

    const bounded = mountInApp(SplitPaneLayout, {
      props: { panes: PANES, widths: [400, 200] },
      slots: {
        'pane-0': () => h('div', 'List'),
        'pane-1': () => h('div', 'Detail'),
      },
    });
    await bounded.vm.$nextTick();
    const boundedHandle = bounded.find('[data-pane-resize]').element as HTMLElement;
    const noop = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    boundedHandle.dispatchEvent(noop);
    expect(noop.defaultPrevented).toBe(false);
    expect(bounded.emitted('resize')).toBeUndefined();
  });
});
