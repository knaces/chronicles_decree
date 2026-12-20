// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, ref, shallowRef } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import ListPane from '../ListPane.vue';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

afterEach(() => {
  vi.restoreAllMocks();
});

interface Row {
  id: string;
  label: string;
}

function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_value, index) => ({
    id: `r${index}`,
    label: `Row ${index}`,
  }));
}

function mountList(
  initialRows: readonly Row[],
  options: {
    threshold?: number;
    resetKey?: string | number;
    rowHeight?: number;
    viewportHeight?: number;
    rowKey?: (item: unknown, index: number) => string | number;
  } = {},
) {
  const rowsRef = shallowRef<readonly Row[]>([...initialRows]);
  const resetKey = ref<string | number>(options.resetKey ?? 'a');
  const wrapper = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(
          ListPane,
          {
            title: 'Records',
            rows: rowsRef.value,
            rowHeight: options.rowHeight ?? 40,
            overscan: 2,
            virtualViewportHeight: options.viewportHeight ?? 160,
            virtualizationThreshold: options.threshold ?? 5,
            rowKey: options.rowKey,
            scrollResetKey: resetKey.value,
          },
          {
            row: (scope: { item: Row; index: number; setsize: number; posinset: number }) =>
              h(
                'button',
                {
                  'data-test-row': scope.item.id,
                  'data-test-posinset': String(scope.posinset),
                  'data-test-setsize': String(scope.setsize),
                },
                scope.item.label,
              ),
          },
        ),
    },
    attachTo: document.body,
  });
  return { wrapper, rowsRef, resetKey };
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
}

/**
 * Synthetic ResizeObserver for happy-dom (no layout engine): records observed
 * row elements and delivers border-box block sizes, either one size for all
 * rows or per-target via a callback. Restore in `finally`.
 */
function installFakeResizeObserver() {
  const originalResizeObserver = window.ResizeObserver;
  type FakeEntry = { target: Element; borderBoxSize: Array<{ blockSize: number }> };
  class FakeResizeObserver {
    static instances: FakeResizeObserver[] = [];
    private readonly observed = new Set<Element>();
    constructor(private readonly callback: (entries: ResizeObserverEntry[]) => void) {
      FakeResizeObserver.instances.push(this);
    }
    observe(target: Element): void {
      this.observed.add(target);
    }
    unobserve(target: Element): void {
      this.observed.delete(target);
    }
    disconnect(): void {
      this.observed.clear();
    }
    static notify(blockSize: number | ((target: Element) => number)): void {
      for (const instance of FakeResizeObserver.instances) {
        const entries: FakeEntry[] = [...instance.observed]
          .filter((target) => target.hasAttribute('data-list-pane-row'))
          .map((target) => ({
            target,
            borderBoxSize: [
              { blockSize: typeof blockSize === 'function' ? blockSize(target) : blockSize },
            ],
          }));
        if (entries.length === 0) continue;
        instance.callback(entries as unknown as ResizeObserverEntry[]);
      }
    }
  }
  Object.defineProperty(window, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: FakeResizeObserver,
  });
  return {
    notify: (blockSize: number | ((target: Element) => number)) =>
      FakeResizeObserver.notify(blockSize),
    restore: () =>
      Object.defineProperty(window, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: originalResizeObserver,
      }),
  };
}

describe('ListPane virtualized rows', () => {
  it('renders a plain accessible list below the threshold and updates aria positions on filter changes', async () => {
    const { wrapper, rowsRef, resetKey } = mountList(makeRows(3), { threshold: 5 });
    await settle();

    expect(wrapper.find('[data-list-pane-virtual]').exists()).toBe(false);
    expect(wrapper.find('[data-list-pane-list]').exists()).toBe(true);
    expect(wrapper.find('[data-list-pane-list]').attributes('role')).toBe('list');

    let rowNodes = wrapper.findAll('[data-list-pane-row]');
    expect(rowNodes).toHaveLength(3);
    for (let i = 0; i < rowNodes.length; i++) {
      expect(rowNodes[i]!.attributes('role')).toBe('listitem');
      expect(rowNodes[i]!.attributes('aria-setsize')).toBe('3');
      expect(rowNodes[i]!.attributes('aria-posinset')).toBe(String(i + 1));
      // Non-virtual rows share the virtualized minimum row geometry.
      expect((rowNodes[i]!.element as HTMLElement).style.minHeight).toBe('40px');
      expect(rowNodes[i]!.classes()).toContain('grid');
      expect(rowNodes[i]!.classes()).toContain('w-full');
      expect(rowNodes[i]!.find('[data-test-row]').attributes('data-test-setsize')).toBe('3');
      expect(rowNodes[i]!.find('[data-test-row]').attributes('data-test-posinset')).toBe(String(i + 1));
    }
    expect(wrapper.findAll('[data-test-row]').map((node) => node.text())).toEqual([
      'Row 0',
      'Row 1',
      'Row 2',
    ]);

    // Filtering changes rows; the pane re-indexes setsize/posinset.
    rowsRef.value = makeRows(3).slice(1);
    await settle();
    rowNodes = wrapper.findAll('[data-list-pane-row]');
    expect(rowNodes).toHaveLength(2);
    expect(rowNodes.map((node) => node.attributes('aria-setsize'))).toEqual(['2', '2']);
    expect(rowNodes.map((node) => node.attributes('aria-posinset'))).toEqual(['1', '2']);
    expect(wrapper.findAll('[data-test-row]').map((node) => node.text())).toEqual([
      'Row 1',
      'Row 2',
    ]);

    const rowsElement = wrapper.find('[data-list-pane-rows]').element as HTMLElement;
    rowsElement.scrollTop = 120;
    resetKey.value = 'b';
    await settle();
    expect(rowsElement.scrollTop).toBe(0);
  });

  it('keeps non-full-width panes shrinkable inside narrow parents while full-width stretches edge-to-edge', async () => {
    const plain = mountInApp(ListPane, { props: { title: 'Records' } });
    await plain.vm.$nextTick();
    const root = plain.find('[data-list-pane]');
    expect(root.classes()).toContain('min-w-0');
    expect(root.classes()).not.toContain('min-w-56');
    expect(root.classes()).toContain('max-w-88');

    const wide = mountInApp(ListPane, { props: { title: 'Records', fullWidth: true } });
    await wide.vm.$nextTick();
    const wideRoot = wide.find('[data-list-pane]');
    expect(wideRoot.attributes('data-list-pane-full-width')).toBe('true');
    expect(wideRoot.classes()).toContain('min-w-0');
    expect(wideRoot.classes()).toContain('max-w-none');
  });

  it('virtualizes large row sets with accessible setsize/posinset on each rendered row', async () => {
    // happy-dom has no layout engine; provide the measured viewport height.
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(160);
    const { wrapper } = mountList(makeRows(20), {
      threshold: 5,
      rowHeight: 40,
      viewportHeight: 160,
    });
    await settle();

    const virtual = wrapper.find('[data-list-pane-virtual]');
    expect(virtual.exists()).toBe(true);
    expect(virtual.attributes('role')).toBe('list');
    // Top/bottom 8px gutters are virtualizer padding: 8 + 20 * 40 + 8.
    expect((virtual.element as HTMLElement).style.height).toBe('816px');
    expect(wrapper.find('[data-list-pane-list]').exists()).toBe(false);

    const rowNodes = wrapper.findAll('[data-list-pane-row]');
    expect(rowNodes.length).toBeGreaterThan(0);
    expect(rowNodes.length).toBeLessThan(20);
    for (const node of rowNodes) {
      const index = Number(node.attributes('data-index'));
      expect(Number.isInteger(index)).toBe(true);
      expect(node.attributes('role')).toBe('listitem');
      expect(node.attributes('aria-setsize')).toBe('20');
      expect(node.attributes('aria-posinset')).toBe(String(index + 1));
      // Rows start after the 8px top gutter, then each row's estimated height.
      expect((node.element as HTMLElement).style.transform).toContain(
        `translateY(${8 + index * 40}px)`,
      );
      // Rows keep the estimate as min-height and never clamp a measured height.
      expect((node.element as HTMLElement).style.height).toBe('');
      expect((node.element as HTMLElement).style.minHeight).toBe('40px');
      const button = node.find('[data-test-row]');
      expect(button.exists()).toBe(true);
      expect(button.attributes('data-test-setsize')).toBe('20');
      expect(button.attributes('data-test-posinset')).toBe(String(index + 1));
      expect(button.text()).toBe(`Row ${index}`);
    }
    expect(rowNodes[0]!.attributes('data-index')).toBe('0');
  });

  it('re-measures virtual rows dynamically so wrapped rows expand the total size and shift later starts', async () => {
    // happy-dom has no layout engine, so simulate the browser path: rows are
    // observed by ResizeObserver and report 80px border boxes (200% zoom wrap)
    // after mount instead of the 40px estimate.
    const fake = installFakeResizeObserver();
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(160);
    try {
      const { wrapper } = mountList(makeRows(20), {
        threshold: 5,
        rowHeight: 40,
        viewportHeight: 160,
      });
      await settle();
      fake.notify(80);
      await settle();
      await settle();

      const virtual = wrapper.find('[data-list-pane-virtual]');
      expect(virtual.exists()).toBe(true);
      const totalHeight = Number.parseInt((virtual.element as HTMLElement).style.height, 10);
      expect(totalHeight).toBeGreaterThan(816);

      const rowNodes = wrapper.findAll('[data-list-pane-row]');
      expect(rowNodes.length).toBeGreaterThan(1);
      for (const node of rowNodes) {
        expect((node.element as HTMLElement).style.height).toBe('');
        expect((node.element as HTMLElement).style.minHeight).toBe('40px');
      }
      const first = wrapper.find('[data-list-pane-row][data-index="0"]');
      expect(first.exists()).toBe(true);
      expect((first.element as HTMLElement).style.transform).toContain('translateY(8px)');
      const second = wrapper.find('[data-list-pane-row][data-index="1"]');
      expect(second.exists()).toBe(true);
      expect((second.element as HTMLElement).style.transform).toContain('translateY(88px)');
      const third = wrapper.find('[data-list-pane-row][data-index="2"]');
      expect(third.exists()).toBe(true);
      expect((third.element as HTMLElement).style.transform).toContain('translateY(168px)');

      // A shrink is a valid positive re-measurement; later starts follow it.
      fake.notify(60);
      await settle();
      await settle();
      const shrunkSecond = wrapper.find('[data-list-pane-row][data-index="1"]');
      expect(shrunkSecond.exists()).toBe(true);
      expect((shrunkSecond.element as HTMLElement).style.transform).toContain('translateY(68px)');
    } finally {
      fake.restore();
    }
  });

  it('preserves positive cached row sizes when a 0, NaN, or negative height report arrives', async () => {
    const fake = installFakeResizeObserver();
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(160);
    try {
      const { wrapper } = mountList(makeRows(20), {
        threshold: 5,
        rowHeight: 40,
        viewportHeight: 160,
      });
      await settle();
      // Index 0 wraps to 80px; every other row keeps the 40px height.
      fake.notify((target) => (target.getAttribute('data-index') === '0' ? 80 : 40));
      await settle();
      await settle();

      // Padding round-trip: 8px top + 80px + 19 * 40px + 8px bottom.
      const virtual = wrapper.find('[data-list-pane-virtual]');
      expect((virtual.element as HTMLElement).style.height).toBe('856px');
      const measuredSecond = wrapper.find('[data-list-pane-row][data-index="1"]');
      expect(measuredSecond.exists()).toBe(true);
      expect((measuredSecond.element as HTMLElement).style.transform).toContain('translateY(88px)');

      for (const report of [0, Number.NaN, -24]) {
        fake.notify(report);
        await settle();
        await settle();
        const second = wrapper.find('[data-list-pane-row][data-index="1"]');
        expect(second.exists()).toBe(true);
        expect((second.element as HTMLElement).style.transform).toContain('translateY(88px)');
        expect((wrapper.find('[data-list-pane-virtual]').element as HTMLElement).style.height).toBe(
          '856px',
        );
      }
    } finally {
      fake.restore();
    }
  });

  it('falls back to rowHeight on a first 0-height report and accepts a later positive measurement', async () => {
    const fake = installFakeResizeObserver();
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(160);
    try {
      const { wrapper } = mountList(makeRows(20), {
        threshold: 5,
        rowHeight: 40,
        viewportHeight: 160,
      });
      await settle();
      fake.notify(0);
      await settle();
      await settle();

      // No positive measurement exists, so rows use the 40px estimate fallback
      // instead of collapsing to zero height.
      const virtual = wrapper.find('[data-list-pane-virtual]');
      expect((virtual.element as HTMLElement).style.height).toBe('816px');
      const first = wrapper.find('[data-list-pane-row][data-index="0"]');
      expect(first.exists()).toBe(true);
      expect((first.element as HTMLElement).style.transform).toContain('translateY(8px)');
      const second = wrapper.find('[data-list-pane-row][data-index="1"]');
      expect(second.exists()).toBe(true);
      expect((second.element as HTMLElement).style.transform).toContain('translateY(48px)');

      // A positive measurement after the fallback still replaces it.
      fake.notify(80);
      await settle();
      await settle();
      const expandedSecond = wrapper.find('[data-list-pane-row][data-index="1"]');
      expect(expandedSecond.exists()).toBe(true);
      expect((expandedSecond.element as HTMLElement).style.transform).toContain('translateY(88px)');
      expect(
        Number.parseInt(
          (wrapper.find('[data-list-pane-virtual]').element as HTMLElement).style.height,
          10,
        ),
      ).toBeGreaterThan(816);
    } finally {
      fake.restore();
    }
  });

  it('keeps measured sizes keyed by rowKey when rows are removed from the front', async () => {
    const fake = installFakeResizeObserver();
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(160);
    try {
      const { wrapper, rowsRef } = mountList(makeRows(20), {
        threshold: 5,
        rowHeight: 40,
        viewportHeight: 160,
        rowKey: (item) => (item as Row).id,
      });
      await settle();
      // r0 wraps to 80px; r1..r19 measure 40px under their stable id keys.
      fake.notify((target) => (target.getAttribute('data-index') === '0' ? 80 : 40));
      await settle();
      await settle();
      expect((wrapper.find('[data-list-pane-virtual]').element as HTMLElement).style.height).toBe(
        '856px',
      );
      const secondBefore = wrapper.find('[data-list-pane-row][data-index="1"]');
      expect(secondBefore.find('[data-test-row]').attributes('data-test-row')).toBe('r1');
      expect((secondBefore.element as HTMLElement).style.transform).toContain('translateY(88px)');

      // Drop r0: r1 now occupies index 0 with its own cached 40px, and r2 starts at 8 + 40.
      rowsRef.value = rowsRef.value.slice(1);
      await settle();
      await settle();

      expect(wrapper.find('[data-list-pane-row][data-index="0"] [data-test-row]').attributes('data-test-row')).toBe('r1');
      const firstAfter = wrapper.find('[data-list-pane-row][data-index="0"]');
      expect((firstAfter.element as HTMLElement).style.transform).toContain('translateY(8px)');
      const secondAfter = wrapper.find('[data-list-pane-row][data-index="1"]');
      expect(secondAfter.find('[data-test-row]').attributes('data-test-row')).toBe('r2');
      expect((secondAfter.element as HTMLElement).style.transform).toContain('translateY(48px)');
      expect((wrapper.find('[data-list-pane-virtual]').element as HTMLElement).style.height).toBe(
        '776px',
      );
      expect(wrapper.findAll('[data-list-pane-row]').length).toBeGreaterThan(0);
      for (const node of wrapper.findAll('[data-list-pane-row]')) {
        expect(node.attributes('aria-setsize')).toBe('19');
      }
    } finally {
      fake.restore();
    }
  });
});
