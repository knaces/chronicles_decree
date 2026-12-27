// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Teleport, defineComponent, h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USlideover from '@nuxt/ui/components/Slideover.vue';
import PanelRegion from '../PanelRegion.vue';
import { tabLabelsFit, tabsFit } from '../panel-tabs';
import { mountInApp } from './mount';

// Deterministic dropdown renderer: items (and one level of children groups)
// render as buttons so emits can be asserted without portal pointer timing.
vi.mock('@nuxt/ui/components/DropdownMenu.vue', async () => {
  const { h } = await import('vue');
  const renderItem = (item: any, index: number): any => {
    if (item.type === 'separator') {
      return h('hr', { key: `sep-${index}`, 'data-menu-separator': '' });
    }
    if (item.type === 'label') {
      return h('span', { key: `label-${index}`, 'data-menu-label': '' }, item.label ?? '');
    }
    const children = item.children
      ? h('div', { 'data-menu-children': item.label ?? '' }, item.children.map(renderItem))
      : null;
    return h('div', { key: `${item.label ?? 'item'}-${index}`, 'data-menu-group': item.label ?? '' }, [
      h(
        'button',
        {
          type: 'button',
          disabled: Boolean(item.disabled),
          'data-menu-item': item.label ?? '',
          onClick: (event: Event) => {
            if (!item.disabled) item.onSelect?.(event);
          },
        },
        item.label ?? '',
      ),
      children,
    ]);
  };
  return {
    default: {
      name: 'DropdownMenu',
      props: { items: { type: Array, default: () => [] } },
      setup(props: { items?: any[] }, { slots }: any) {
        return () =>
          h('div', { 'data-dropdown-stub': '' }, [
            slots.default ? slots.default({ open: true }) : null,
            ...(props.items ?? []).flat().map(renderItem),
          ]);
      },
    },
  };
});

enableAutoUnmount(afterEach);
afterEach(() => {
  vi.restoreAllMocks();
});

function rect(width: number): DOMRect {
  return {
    width,
    height: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

function stubPanelWidths(widths: { tab: number; strip: number; more?: number }): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      if (this.hasAttribute('data-panel-tab-id')) return rect(widths.tab);
      if (this.hasAttribute('data-panel-tabs')) return rect(widths.strip);
      if (this.hasAttribute('data-panel-more')) return rect(widths.more ?? 32);
      return rect(0);
    },
  );
}

const TABS = [
  { id: 'party', label: 'Party' },
  { id: 'lore', label: 'Lore' },
  { id: 'notes', label: 'Notes' },
  { id: 'starred', label: 'Starred' },
];

describe('tabLabelsFit', () => {
  it('keeps the labels while every tab fits with its label and the gaps', () => {
    expect(tabLabelsFit([80, 80], 164)).toBe(true);
    expect(tabLabelsFit([80, 80], 160)).toBe(false);
    expect(tabLabelsFit([80], 80)).toBe(true);
    // Before the first layout nothing is measured.
    expect(tabLabelsFit([0, 80], 100)).toBe(true);
    expect(tabLabelsFit([80, 80], 0)).toBe(true);
  });
});

describe('PanelRegion', () => {
  it('titles the header with the active tab, renders an inline switcher, and emits active/popout/collapse', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 3),
        activeId: 'lore',
      },
      slots: { default: () => 'Panel body' },
    });
    await wrapper.vm.$nextTick();

    const region = wrapper.find('[data-panel-region]');
    expect(region.attributes('data-side')).toBe('left');
    expect(region.attributes('data-collapsed')).toBe('false');
    expect(region.attributes('data-popped')).toBe('false');
    // The tab switcher names the active surface; the heading stays in the tree
    // as an sr-only title instead of a clipped 1-3 char visible title.
    expect(wrapper.find('[data-container-header]').attributes('data-title-hidden')).toBe('true');
    expect(wrapper.find('[data-container-header] [data-container-title]').attributes('data-title-hidden')).toBe('true');
    expect(wrapper.find('[data-container-header] h2').text()).toBe('Lore');
    expect(wrapper.find('[data-panel-popped]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Panel body');
    const body = wrapper.find('[data-panel-body-region]');
    expect(body.attributes('hidden')).toBeUndefined();
    expect(body.attributes('aria-hidden')).toBeUndefined();

    const tabButtons = wrapper.findAll('[data-container-header] [aria-pressed]');
    expect(tabButtons).toHaveLength(3);
    expect(tabButtons[2]!.attributes('aria-pressed')).toBe('false');
    expect(tabButtons[1]!.attributes('aria-current')).toBe('page');
    await tabButtons[2]!.trigger('click');
    expect(wrapper.emitted('update:activeId')?.[0]).toEqual(['notes']);

    await wrapper.find('button[aria-label="Collapse panel"]').trigger('click');
    await wrapper.find('button[aria-label="Pop out Lore"]').trigger('click');
    expect(wrapper.emitted('toggle-collapse')).toHaveLength(1);
    expect(wrapper.emitted('popout')).toEqual([['lore']]);
  });

  it('keeps the tab menu entries in place while the tab is popped out', async () => {
    const entries = async (popped: boolean) => {
      const wrapper = mountInApp(PanelRegion, {
        props: { side: 'left', tabs: TABS, activeId: 'party', popped },
      });
      await wrapper.vm.$nextTick();
      const menu = wrapper
        .findAllComponents({ name: 'DropdownMenu' })
        .find((item) => item.find('[data-tab-menu]').exists())!;
      return menu.props('items') as { label: string; disabled?: boolean }[];
    };
    const docked = await entries(false);
    const popped = await entries(true);
    expect(popped.map((item) => item.label)).toEqual(docked.map((item) => item.label));
    const float = (items: typeof docked) => items.find((item) => item.label === 'Float over the chat');
    expect(float(docked)?.disabled).toBe(false);
    expect(float(popped)?.disabled).toBe(true);
  });

  it('an empty side offers the tabs that are not open anywhere', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: { side: 'left', choices: [{ ...TABS[0]!, elsewhere: 'window' }, { ...TABS[1]!, elsewhere: 'other-side' }, TABS[2]!] },
    });
    const offered = wrapper.findAll('[data-panel-empty-add]');
    expect(offered.map((button) => button.text())).toEqual(['Notes']);
    await offered[0]!.trigger('click');
    expect(wrapper.emitted('add-tab')).toEqual([['notes']]);
  });

  it('lists every surface under +, says where it is now, and offers a reset', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
        choices: [TABS[0]!, { ...TABS[1]!, elsewhere: 'other-side' }, TABS[2]!],
      },
    });
    await wrapper.vm.$nextTick();
    const plus = wrapper
      .findAllComponents({ name: 'DropdownMenu' })
      .find((menu) => menu.find('[data-panel-add-tab]').exists())!;
    const [choices, layout] = plus.props('items') as { label: string; description?: string }[][];
    expect(choices!.map((item) => [item.label, item.description])).toEqual([
      ['Party', 'Open here'],
      ['Lore', 'Moves here from the right'],
      ['Notes', undefined],
    ]);
    expect(layout!.map((item) => item.label)).toEqual([
      'Close all tabs here',
      'Use this layout for new chats',
      'Reset to default',
    ]);

    await plus.find('[data-menu-item="Lore"]').trigger('click');
    expect(wrapper.emitted('add-tab')).toEqual([['lore']]);
    await plus.find('[data-menu-item="Reset to default"]').trigger('click');
    expect(wrapper.emitted('reset-layout')).toHaveLength(1);
    await plus.find('[data-menu-item="Use this layout for new chats"]').trigger('click');
    expect(wrapper.emitted('keep-layout')).toHaveLength(1);

    // There is something to forget only once a layout is kept.
    expect(plus.find('[data-menu-item="Forget my default layout"]').exists()).toBe(false);
    const kept = mountInApp(PanelRegion, {
      props: { side: 'left', tabs: TABS.slice(0, 1), activeId: 'party', ownDefault: true },
    });
    await kept.vm.$nextTick();
    await kept.find('[data-menu-item="Forget my default layout"]').trigger('click');
    expect(kept.emitted('forget-layout')).toHaveLength(1);
  });

  it('moves, pops out and closes the open tab from its menu, and only the open tab has an x', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: { side: 'left', tabs: TABS.slice(0, 2), activeId: 'party' },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-tab-menu]').attributes('aria-label')).toBe('More for Party');
    await wrapper.find('[data-menu-item="Move to other side"]').trigger('click');
    expect(wrapper.emitted('move-tab')).toEqual([['party']]);
    await wrapper.find('[data-menu-item="Pop out"]').trigger('click');
    expect(wrapper.emitted('popout')).toEqual([['party']]);
    await wrapper.find('[data-menu-item="Close"]').trigger('click');
    expect(wrapper.find('[data-panel-tab-id="lore"] [data-tab-close]').exists()).toBe(false);
    await wrapper.find('[data-panel-tab-id="party"] [data-tab-close]').trigger('click');
    expect(wrapper.emitted('close-tab')).toEqual([['party'], ['party']]);
  });

  it('keeps header, tabs, and actions visible while the active tab is popped, with body hidden/inert', async () => {
    const popped = mountInApp(PanelRegion, {
      props: {
        side: 'right',
        tabs: TABS.slice(1, 3),
        activeId: 'lore',
        popped: true,
      },
      slots: { default: () => h('div', { 'data-test-body': '' }, 'Popped body') },
    });
    await popped.vm.$nextTick();
    const region = popped.find('[data-panel-region]');
    expect(region.attributes('data-popped')).toBe('true');
    expect(region.attributes('data-collapsed')).toBe('false');

    const header = popped.find('[data-container-header]');
    expect(header.exists()).toBe(true);
    expect(header.find('h2').text()).toBe('Lore');
    expect(header.find('[data-panel-tab-id="lore"] [aria-pressed]').attributes('aria-pressed')).toBe('true');
    expect(header.find('[data-panel-tab-id="notes"]').exists()).toBe(true);
    expect(header.find('button[aria-label="Pop out Lore"]').exists()).toBe(true);
    expect(header.find('button[aria-label="Collapse panel"]').exists()).toBe(true);

    const tile = popped.find('[data-panel-popped]');
    expect(tile.exists()).toBe(true);
    expect(tile.text()).toContain('Lore');
    expect(tile.text()).toContain('Popped out');

    // Popped active tab keeps its body mounted but hidden/inert.
    expect(popped.find('[data-test-body]').exists()).toBe(true);
    const body = popped.find('[data-panel-body-region]');
    expect(body.attributes('hidden')).toBeDefined();
    expect(body.attributes('aria-hidden')).toBe('true');
    expect(body.attributes('inert')).toBeDefined();

    await popped.find('[data-panel-focus]').trigger('click');
    await popped.find('[data-panel-dock]').trigger('click');
    expect(popped.emitted('focus')).toHaveLength(1);
    expect(popped.emitted('dock')).toHaveLength(1);
    // The popped tile owns Focus/Dock only; Close is a header/drawer affordance.
    expect(popped.find('[data-panel-close]').exists()).toBe(false);
  });

  it('lets the user switch to another tab while the active tab is popped and restores the normal body', async () => {
    const props = reactive({
      side: 'left' as const,
      tabs: TABS.slice(0, 2),
      activeId: 'lore' as string | null,
      width: 320,
      popped: true,
    });
    const Host = defineComponent({
      name: 'PanelRegionHost',
      setup() {
        return () =>
          h(PanelRegion, props as never, {
            default: () => h('div', { 'data-test-body': '' }, 'Panel body'),
          });
      },
    });
    const wrapper = mountInApp(Host);
    await wrapper.vm.$nextTick();
    const region = wrapper.findComponent(PanelRegion);
    const header = region.find('[data-container-header]');
    expect(header.exists()).toBe(true);
    expect(header.findAll('[aria-pressed]')).toHaveLength(2);

    await header.find('[data-panel-tab-id="party"] [aria-pressed]').trigger('click');
    expect(region.emitted('update:activeId')?.[0]).toEqual(['party']);

    // Parent selects the other (not popped) tab: tile disappears, body is live.
    props.activeId = 'party';
    props.popped = false;
    await wrapper.vm.$nextTick();
    expect(region.find('[data-panel-popped]').exists()).toBe(false);
    expect(region.find('[data-container-header]').exists()).toBe(true);
    expect(region.find('[data-panel-region]').attributes('data-popped')).toBe('false');
    const body = region.find('[data-panel-body-region]');
    expect(body.attributes('hidden')).toBeUndefined();
    expect(body.attributes('aria-hidden')).toBeUndefined();
    expect(region.find('[data-panel-tab-id="party"] [aria-pressed]').attributes('aria-pressed')).toBe('true');
  });

  it('renders a single visible Close control in drawer mode even when the active tab is popped', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 2),
        activeId: 'party',
        drawer: true,
        popped: true,
      },
      slots: { default: () => h('div', { 'data-test-body': '' }, 'Popped body') },
    });
    await wrapper.vm.$nextTick();

    const header = wrapper.find('[data-container-header]');
    expect(header.exists()).toBe(true);
    expect(header.find('[data-container-title]').text()).toBe('Party');
    expect(header.find('[data-panel-tab-id="party"]').exists()).toBe(true);
    expect(header.find('[data-panel-tab-id="lore"]').exists()).toBe(true);
    expect(header.find('button[aria-label="Collapse panel"]').exists()).toBe(false);

    const tile = wrapper.find('[data-panel-popped]');
    expect(tile.exists()).toBe(true);
    expect(tile.text()).toContain('Popped out');
    expect(tile.find('[data-panel-focus]').exists()).toBe(true);
    expect(tile.find('[data-panel-dock]').exists()).toBe(true);
    expect(tile.find('[data-panel-close]').exists()).toBe(false);
    const closes = wrapper.findAll('button[aria-label="Close panel"]');
    expect(closes).toHaveLength(1);
    expect(header.element.contains(closes[0]!.element)).toBe(true);

    await closes[0]!.trigger('click');
    expect(wrapper.emitted('toggle-collapse')).toHaveLength(1);
  });

  it('renders drawer mode full-size with a Close control, non-heading title, and no resize slider', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 2),
        activeId: 'party',
        drawer: true,
        collapsed: false,
      },
      slots: { default: () => h('div', { 'data-test-body': '' }, 'Drawer body') },
    });
    await wrapper.vm.$nextTick();

    const region = wrapper.find('[data-panel-region]');
    expect(region.attributes('data-side')).toBe('left');
    expect(region.attributes('data-collapsed')).toBe('false');
    expect(region.classes()).toContain('w-full');
    expect(region.classes()).toContain('h-full');
    // The vendor slideover owns the accessible dialog heading; the in-panel
    // visual title is non-heading to avoid a duplicate heading.
    expect(wrapper.find('[data-container-header] h2').exists()).toBe(false);
    const title = wrapper.find('[data-container-title]');
    expect(title.element.tagName).toBe('SPAN');
    expect(title.attributes('aria-hidden')).toBe('true');
    expect(title.text()).toBe('Party');
    expect(wrapper.text()).toContain('Drawer body');
    expect(wrapper.find('button[aria-label="Collapse panel"]').exists()).toBe(false);

    await wrapper.find('button[aria-label="Close panel"]').trigger('click');
    expect(wrapper.emitted('toggle-collapse')).toHaveLength(1);
  });


});

it('counts the gaps between tabs when it asks whether they fit', () => {
  expect(tabsFit([100, 30, 30], 168)).toBe(true);
  expect(tabsFit([100, 30, 30], 167)).toBe(false);
});
