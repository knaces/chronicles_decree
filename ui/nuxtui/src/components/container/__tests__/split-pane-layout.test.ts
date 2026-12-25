// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, reactive } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USplitter from '@nuxt/ui/components/Splitter.vue';
import SplitPaneLayout from '../SplitPaneLayout.vue';
import type { PaneDescriptor } from '../types';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);
const PANES: PaneDescriptor[] = [
  { id: 'list', title: 'List', minWidth: 280, maxWidth: 340 },
  { id: 'detail', title: 'Detail', minWidth: 300, flex: true },
];

beforeEach(() => {
  // happy-dom has no layout. Give the vendor's real splitter group a
  // deterministic measured size; no replacement resize engine or CSS asserts.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 1000, 600));
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
});
afterEach(() => vi.restoreAllMocks());

function mountHost(panes = PANES, widths = [320, 800]) {
  const state = reactive({ panes, widths, stacked: undefined as number | undefined });
  const host = mountInApp(defineComponent({
    setup: () => () => h(SplitPaneLayout, {
      panes: state.panes,
      widths: state.widths,
      stacked: state.stacked,
      onResize: ({ widths }) => { state.widths = widths; },
      onCollapse: ({ index, collapsed }) => {
        state.panes = state.panes.map((pane, i) => i === index ? { ...pane, collapsed } : pane);
      },
    }, {
      'pane-0': ({ collapse }: { collapse: () => void }) => h('button', { onClick: collapse }, 'Collapse list'),
      'pane-1': () => h('div', 'Detail content'),
    }),
  }));
  return { state, wrapper: host.findComponent(SplitPaneLayout) };
}

describe('SplitPaneLayout', () => {
  it('uses vendor mixed units, accessible separator and a remainder pane without saving mount sizes', async () => {
    const { wrapper, state } = mountHost();
    await nextTick();
    await nextTick();
    const splitter = wrapper.findComponent(USplitter);
    expect(splitter.exists()).toBe(true);
    const handle = wrapper.get('[role="separator"]');
    expect(handle.attributes('aria-label')).toBe('Resize List');
    expect(handle.attributes('aria-orientation')).toBe('vertical');
    expect(handle.attributes('aria-controls')).toBeTruthy();
    expect(document.getElementById(handle.attributes('aria-controls')!)).not.toBeNull();
    expect(handle.attributes('aria-valuenow')).toBe('32');
    expect(wrapper.text()).toContain('Detail content');
    expect(state.widths).toEqual([320, 800]);
    expect(wrapper.emitted('resize')).toBeUndefined();
  });

  it('commits keyboard intent and constrains it to the list bounds', async () => {
    const { state, wrapper } = mountHost(PANES, [300, 800]);
    await nextTick();
    await nextTick();
    const handle = wrapper.get('[role="separator"]');
    await handle.trigger('keydown', { key: 'ArrowRight' });
    expect(state.widths[0]).toBeGreaterThan(300);
    expect(state.widths[0]).toBeLessThan(340);
    await handle.trigger('keydown', { key: 'End' });
    expect(state.widths[0]).toBe(340);
    await handle.trigger('keydown', { key: 'End' });
    expect(state.widths[0]).toBe(340);
    expect(wrapper.emitted('resize')).toHaveLength(2);
  });

  it('uses exposed resize for parent changes without emitting a new user resize', async () => {
    const { state, wrapper } = mountHost();
    await nextTick();
    state.widths = [300, 800];
    await nextTick();
    await nextTick();
    expect(wrapper.get('[role="separator"]').attributes('aria-valuenow')).toBe('30');
    expect(wrapper.emitted('resize')).toBeUndefined();
  });

  it('does not persist layout notifications until a user gesture settles', async () => {
    const { state, wrapper } = mountHost();
    await nextTick();
    const vendor = wrapper.findComponent(USplitter);
    vendor.vm.$emit('layout', [280, 72]);
    expect(state.widths[0]).toBe(320);
    vendor.vm.$emit('dragging', 0, true);
    vendor.vm.$emit('layout', [330, 67]);
    expect(state.widths[0]).toBe(320);
    vendor.vm.$emit('dragging', 0, false);
    expect(state.widths).toEqual([330, 800]);
  });

  it('collapses and expands via the parent flag without losing the expanded width', async () => {
    const { state, wrapper } = mountHost([{ ...PANES[0]!, collapsed: false }, PANES[1]!]);
    await nextTick();
    await wrapper.get('button').trigger('click');
    await nextTick();
    expect(wrapper.get('[data-pane-id="list"]').attributes('data-collapsed')).toBe('true');
    expect(wrapper.get('[role="separator"]').attributes('aria-valuenow')).toBe('4');
    expect(state.widths[0]).toBe(320);
    await wrapper.get('button[aria-label="Expand List"]').trigger('click');
    await nextTick();
    expect(wrapper.get('[role="separator"]').attributes('aria-valuenow')).toBe('32');
    expect(wrapper.emitted('resize')).toBeUndefined();
  });

  it('supports symmetric three-pane rail labels and Enter collapse on the right handle', async () => {
    const panes: PaneDescriptor[] = [
      { id: 'left', title: 'left panel', minWidth: 224, maxWidth: 640, collapsed: false },
      { id: 'center', title: 'Chat', minWidth: 318, flex: true },
      { id: 'right', title: 'right panel', minWidth: 224, maxWidth: 640, collapsed: false },
    ];
    const { state, wrapper } = mountHost(panes, [320, 800, 320]);
    await nextTick();
    await nextTick();
    const handles = wrapper.findAll('[role="separator"]');
    expect(handles.map((handle) => handle.attributes('aria-label'))).toEqual([
      'Resize left panel', 'Resize right panel',
    ]);
    const items = (wrapper.findComponent(USplitter).props() as unknown as { items: {
      sizeUnit: string; maxSize?: number;
    }[] }).items;
    expect(items.map((item) => item.sizeUnit)).toEqual(['px', '%', 'px']);
    expect(items[0]?.maxSize).toBe(640);
    expect(items[2]?.maxSize).toBe(640);
    await handles[1]!.trigger('keydown', { key: 'ArrowLeft' });
    expect(state.widths[2]).toBeGreaterThan(320);
    expect(state.widths[0]).toBe(320);
    await handles[1]!.trigger('keydown', { key: 'Enter' });
    expect(state.panes[2]?.collapsed).toBe(true);
    expect(wrapper.find('button[aria-label="Expand right panel"]').exists()).toBe(true);
  });

  it('stacks and unstacks the same pane elements, covering the panes behind the front one', async () => {
    const { state, wrapper } = mountHost();
    await nextTick();
    const list = wrapper.get('[data-pane-id="list"]');
    const detail = wrapper.get('[data-pane-id="detail"]');
    const content = [wrapper.get('button').element, detail.get('div div').element];
    const sameContent = () => [wrapper.get('button').element, detail.get('div div').element]
      .every((element, index) => element === content[index]);

    state.stacked = 0;
    await nextTick();
    expect(list.attributes('inert')).toBeUndefined();
    expect(detail.classes()).toContain('hidden');
    expect(sameContent()).toBe(true);

    state.stacked = 1;
    await nextTick();
    expect(list.attributes('inert')).toBeDefined();
    expect(list.attributes('aria-hidden')).toBe('true');
    expect(detail.classes()).not.toContain('hidden');
    expect(sameContent()).toBe(true);

    state.stacked = undefined;
    await nextTick();
    expect(list.attributes('inert')).toBeUndefined();
    expect(sameContent()).toBe(true);
    expect(wrapper.emitted('resize')).toBeUndefined();
  });

  it('keeps pane slot content mounted while adapter collapsed chrome is shown', async () => {
    const { state, wrapper } = mountHost([{ ...PANES[0]!, collapsed: false }, PANES[1]!]);
    await nextTick();
    expect(wrapper.text()).toContain('Collapse list');
    state.panes = [{ ...state.panes[0]!, collapsed: true }, state.panes[1]!];
    await nextTick();
    expect(wrapper.text()).toContain('Collapse list');
    expect(wrapper.find('[data-pane-id="list"] button[aria-label="Expand List"]').exists()).toBe(true);
  });
});
