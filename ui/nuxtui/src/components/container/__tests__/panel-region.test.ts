// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Teleport, defineComponent, h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USlideover from '@nuxt/ui/components/Slideover.vue';
import PanelRegion from '../PanelRegion.vue';
import { computeTabOverflow } from '../panel-tabs';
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
            ...(props.items ?? []).map(renderItem),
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

describe('computeTabOverflow', () => {
  it('returns the leading count that fits beside the More trigger and falls back when unmeasured', () => {
    // All fit: two 80px tabs + 4px gap = 164 <= 200.
    expect(computeTabOverflow([80, 80], 200, 32)).toBe(2);
    // Three 80px tabs with 32px More + 4px gaps: one fits (80 + 4 + 32 = 116 <= 136),
    // two do not (80 + 4 + 80 + 4 + 32 = 200 > 136).
    expect(computeTabOverflow([80, 80, 80], 136, 32)).toBe(1);
    // Four 40px tabs, 144px available: two prefix (84) + gap + More = 120 fits; three (128) does not (164).
    expect(computeTabOverflow([40, 40, 40, 40], 144, 32)).toBe(2);
    // Nothing fits beside More.
    expect(computeTabOverflow([140, 140], 100, 32)).toBe(0);
    // Single tab that does not fit collapses into More.
    expect(computeTabOverflow([50], 40, 32)).toBe(0);
    expect(computeTabOverflow([50], 50, 32)).toBe(1);
    // Unmeasured widths or available width show every tab (safe fallback).
    expect(computeTabOverflow([], 100, 32)).toBe(0);
    expect(computeTabOverflow([0, 80, 0], 136, 32)).toBe(3);
    expect(computeTabOverflow([80, 80], 0, 32)).toBe(2);
    expect(computeTabOverflow([80, Number.NaN, 80], 136, 32)).toBe(3);
    // Missing More width uses the fallback trigger width.
    expect(computeTabOverflow([80, 80, 80], 136, 0)).toBe(1);
  });
});

describe('PanelRegion', () => {
  it('titles the header with the active tab, renders an inline switcher, and emits active/popout/collapse', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 3),
        activeId: 'lore',
        width: 320,
      },
      slots: { default: () => 'Panel body' },
    });
    await wrapper.vm.$nextTick();

    const region = wrapper.find('[data-panel-region]');
    expect(region.attributes('data-side')).toBe('left');
    expect(region.attributes('data-collapsed')).toBe('false');
    expect(region.attributes('data-popped')).toBe('false');
    expect(region.attributes('data-panel-chrome')).toBe('compact');
    // The tab switcher names the active surface; the heading stays in the tree
    // as an sr-only title instead of a clipped 1-3 char visible title.
    expect(wrapper.find('[data-container-header]').attributes('data-title-hidden')).toBe('true');
    expect(wrapper.find('[data-container-header] [data-container-title]').attributes('data-title-hidden')).toBe('true');
    expect(wrapper.find('[data-container-header] h2').text()).toBe('Lore');
    const handle = wrapper.find('[data-pane-resize]');
    expect(handle.attributes('aria-orientation')).toBe('vertical');
    expect(handle.attributes('aria-controls')).toBe(region.attributes('id'));
    expect(region.attributes('id')).toBeTruthy();
    expect(handle.attributes('aria-valuemin')).toBe('224');
    expect(handle.attributes('aria-valuemax')).toBe('640');
    expect(handle.attributes('aria-valuenow')).toBe('320');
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
    // Compact chrome keeps Collapse direct and overflows Pop out into More tabs.
    expect(wrapper.find('button[aria-label="Pop out"]').exists()).toBe(false);
    expect(wrapper.find('[data-panel-more]').attributes('aria-label')).toBe('More tabs');
    await wrapper.find('[data-menu-item="Pop out"]').trigger('click');
    expect(wrapper.emitted('toggle-collapse')).toHaveLength(1);
    expect(wrapper.emitted('popout')).toHaveLength(1);
  });

  it('offers a + picker for available tabs and emits add-tab (hidden when none are unplaced)', async () => {
    const withAvailable = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
        width: 420,
        availableTabs: TABS.slice(1),
      },
    });
    await withAvailable.vm.$nextTick();
    expect(withAvailable.find('[data-panel-region]').attributes('data-panel-chrome')).toBe('full');
    expect(withAvailable.find('[data-panel-add-tab]').exists()).toBe(true);
    const loreOption = withAvailable.find(
      '[data-dropdown-stub] [data-menu-group="Lore"] > [data-menu-item="Lore"]',
    );
    expect(loreOption.exists()).toBe(true);
    await loreOption.trigger('click');
    expect(withAvailable.emitted('add-tab')?.[0]).toEqual(['lore']);

    const noAvailable = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
        width: 420,
        availableTabs: [],
      },
    });
    await noAvailable.vm.$nextTick();
    expect(noAvailable.find('[data-panel-add-tab]').exists()).toBe(false);

    // Compact chrome moves the add picker into the More tabs menu.
    const compact = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
        width: 320,
        availableTabs: TABS.slice(1),
      },
    });
    await compact.vm.$nextTick();
    expect(compact.find('[data-panel-add-tab]').exists()).toBe(false);
    await compact.find('[data-menu-item="Add Lore"]').trigger('click');
    expect(compact.emitted('add-tab')?.[0]).toEqual(['lore']);
  });

  it('gives each tab an accessible context menu that emits move-tab and close-tab', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 2),
        activeId: 'party',
        width: 420,
      },
    });
    await wrapper.vm.$nextTick();
    const partyTab = wrapper.find('[data-panel-tab-id="party"]');
    expect(partyTab.find('[data-tab-menu]').attributes('aria-label')).toBe('Tab actions: Party');

    await partyTab
      .find('[data-menu-item="Move to other side"]')
      .trigger('click');
    expect(wrapper.emitted('move-tab')?.[0]).toEqual(['party']);

    await partyTab.find('[data-menu-item="Close"]').trigger('click');
    expect(wrapper.emitted('close-tab')?.[0]).toEqual(['party']);

    const loreTab = wrapper.find('[data-panel-tab-id="lore"]');
    await loreTab.find('[data-menu-item="Close"]').trigger('click');
    expect(wrapper.emitted('close-tab')?.[1]).toEqual(['lore']);
  });

  it('collapses per-tab menus into the More tabs menu in compact chrome while tabs stay switchable', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 2),
        activeId: 'party',
        width: 320,
      },
    });
    await wrapper.vm.$nextTick();
    const header = wrapper.find('[data-container-header]');
    expect(header.find('[data-tab-menu]').exists()).toBe(false);
    const tabButtons = header.findAll('[aria-pressed]');
    expect(tabButtons).toHaveLength(2);
    await tabButtons[1]!.trigger('click');
    expect(wrapper.emitted('update:activeId')?.[0]).toEqual(['lore']);

    const partyGroup = header.find('[data-menu-group="Party"]');
    expect(partyGroup.exists()).toBe(true);
    await partyGroup.find('[data-menu-item="Move to other side"]').trigger('click');
    expect(wrapper.emitted('move-tab')?.[0]).toEqual(['party']);
    await partyGroup.find('[data-menu-item="Close"]').trigger('click');
    expect(wrapper.emitted('close-tab')?.[0]).toEqual(['party']);
  });

  it('moves tabs that exceed the measured tab-strip width into the More tabs menu with activate/move/close actions', async () => {
    stubPanelWidths({ tab: 80, strip: 136, more: 32 });
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 3),
        activeId: 'party',
        width: 320,
      },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    // Measured strip 136px; 80px tabs + 4px gaps + 32px More -> 1 visible.
    const visibleButtons = wrapper.findAll('[data-container-header] [aria-pressed]');
    expect(visibleButtons).toHaveLength(1);
    expect(visibleButtons[0]!.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[data-panel-tab-id="lore"]').exists()).toBe(false);

    const moreTrigger = wrapper.find('button[aria-label="More tabs"]');
    expect(moreTrigger.exists()).toBe(true);
    const moreMenu = wrapper.find('[data-panel-tabs] [data-panel-more]').element.closest('[data-dropdown-stub]');
    expect(moreMenu).not.toBeNull();

    const loreGroup = wrapper.find('[data-menu-group="Lore"]');
    expect(loreGroup.exists()).toBe(true);
    await loreGroup.find('[data-menu-item="Lore"]').trigger('click');
    expect(wrapper.emitted('update:activeId')?.[0]).toEqual(['lore']);
    await loreGroup.find('[data-menu-children="Lore"] [data-menu-item="Move to other side"]').trigger('click');
    expect(wrapper.emitted('move-tab')?.[0]).toEqual(['lore']);
    await loreGroup.find('[data-menu-children="Lore"] [data-menu-item="Close"]').trigger('click');
    expect(wrapper.emitted('close-tab')?.[0]).toEqual(['lore']);
  });

  it('derives tab overflow from the measured strip width instead of a fixed chrome constant', async () => {
    stubPanelWidths({ tab: 80, strip: 220, more: 32 });
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 3),
        activeId: 'party',
        width: 420,
      },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    // 220px strip: two 80px tabs (164) + gap + More (32) = 200 fit; three do not.
    const visibleButtons = wrapper.findAll('[data-container-header] [aria-pressed]');
    expect(visibleButtons).toHaveLength(2);
    expect(wrapper.find('[data-panel-tab-id="notes"]').exists()).toBe(false);
    expect(wrapper.find('[data-panel-more]').exists()).toBe(true);
  });

  it('clamps drag-slider resizes to default 224 min / 640 max and explicit bounds', async () => {
    const defaultBounds = mountInApp(PanelRegion, {
      props: { side: 'left', tabs: TABS.slice(0, 1), activeId: 'party', width: 300 },
    });
    await defaultBounds.vm.$nextTick();
    const defaultHandle = defaultBounds.find('[data-pane-resize]').element as HTMLElement;
    defaultHandle.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }),
    );
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: -400 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: -400 }));
    expect(defaultBounds.emitted('update:width')?.at(-1)).toEqual([224]);

    defaultHandle.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }),
    );
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 900 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 900 }));
    expect(defaultBounds.emitted('update:width')?.at(-1)).toEqual([640]);

    const bounded = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
        width: 300,
        minWidth: 240,
        maxWidth: 420,
      },
    });
    await bounded.vm.$nextTick();
    const handle = bounded.find('[data-pane-resize]').element as HTMLElement;
    handle.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }),
    );
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 900 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 900 }));
    expect(bounded.emitted('update:width')?.at(-1)).toEqual([420]);

    handle.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, button: 0 }),
    );
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: -400 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: -400 }));
    expect(bounded.emitted('update:width')?.at(-1)).toEqual([240]);
  });

  it('updates separator aria value/range with the width prop and hides it when collapsed', async () => {
    const state = reactive({ width: 300, collapsed: false });
    const Host = defineComponent({
      name: 'PanelRegionAriaHost',
      setup() {
        return () =>
          h(PanelRegion, {
            side: 'left',
            tabs: TABS.slice(0, 1),
            activeId: 'party',
            width: state.width,
            minWidth: 240,
            maxWidth: 420,
            collapsed: state.collapsed,
            'onUpdate:width': (width: number) => {
              state.width = width;
            },
          });
      },
    });
    const wrapper = mountInApp(Host);
    await wrapper.vm.$nextTick();
    const region = wrapper.findComponent(PanelRegion);
    const regionId = region.find('[data-panel-region]').attributes('id');
    expect(regionId).toBeTruthy();
    const handle = () => region.find('[data-pane-resize]');
    expect(handle().attributes('aria-controls')).toBe(regionId);
    expect(handle().attributes('aria-valuemin')).toBe('240');
    expect(handle().attributes('aria-valuemax')).toBe('420');
    expect(handle().attributes('aria-valuenow')).toBe('300');

    state.width = 360;
    await wrapper.vm.$nextTick();
    expect(handle().attributes('aria-valuenow')).toBe('360');

    state.width = 999;
    await wrapper.vm.$nextTick();
    expect(handle().attributes('aria-valuenow')).toBe('420');
    state.width = 10;
    await wrapper.vm.$nextTick();
    expect(handle().attributes('aria-valuenow')).toBe('240');

    state.collapsed = true;
    await wrapper.vm.$nextTick();
    expect(handle().exists()).toBe(false);
    state.collapsed = false;
    await wrapper.vm.$nextTick();
    expect(handle().exists()).toBe(true);
    expect(handle().attributes('aria-valuenow')).toBe('240');
  });

  it('gives sibling PanelRegions distinct ids referenced by their separators', async () => {
    const wrapper = mountInApp(defineComponent({
      name: 'TwoPanels',
      setup() {
        return () => [
          h(PanelRegion, { side: 'left', tabs: TABS.slice(0, 1), activeId: 'party', width: 300 }),
          h(PanelRegion, { side: 'right', tabs: TABS.slice(1, 2), activeId: 'lore', width: 300 }),
        ];
      },
    }));
    await wrapper.vm.$nextTick();
    const regions = wrapper.findAll('[data-panel-region]');
    expect(regions).toHaveLength(2);
    const ids = regions.map((region) => region.attributes('id'));
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    const handles = wrapper.findAll('[data-pane-resize]');
    expect(handles).toHaveLength(2);
    expect(handles.map((handle) => handle.attributes('aria-controls'))).toEqual(ids);
  });

  it('keeps the body mounted but hidden/inert while collapsed', async () => {
    const collapsed = mountInApp(PanelRegion, {
      props: { side: 'left', tabs: TABS.slice(0, 1), activeId: 'party', width: 320, collapsed: true },
      slots: { default: () => h('div', { 'data-test-body': '' }, 'Hidden body') },
    });
    await collapsed.vm.$nextTick();
    const region = collapsed.find('[data-panel-region]');
    expect(region.attributes('data-collapsed')).toBe('true');
    expect(region.attributes('aria-hidden')).toBe('true');
    expect(collapsed.find('[data-container-header]').exists()).toBe(false);
    expect(collapsed.find('[data-pane-resize]').exists()).toBe(false);

    // Slot content stays mounted for state preservation, hidden from view/a11y.
    expect(collapsed.find('[data-test-body]').exists()).toBe(true);
    const body = collapsed.find('[data-panel-body-region]');
    expect(body.exists()).toBe(true);
    expect(body.attributes('hidden')).toBeDefined();
    expect(body.attributes('aria-hidden')).toBe('true');
    expect(body.attributes('inert')).toBeDefined();
  });

  it('keeps header, tabs, and actions visible while the active tab is popped, with body hidden/inert', async () => {
    const popped = mountInApp(PanelRegion, {
      props: {
        side: 'right',
        tabs: TABS.slice(1, 3),
        activeId: 'lore',
        width: 320,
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
    // Compact width: Pop out stays reachable through the More tabs menu.
    expect(header.find('button[aria-label="Pop out"]').exists()).toBe(false);
    expect(header.find('[data-menu-item="Pop out"]').exists()).toBe(true);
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
        width: 320,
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
        width: 320,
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
    // No drag-resize slider inside an ephemeral drawer.
    expect(wrapper.find('[data-pane-resize]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label="Collapse panel"]').exists()).toBe(false);

    await wrapper.find('button[aria-label="Close panel"]').trigger('click');
    expect(wrapper.emitted('toggle-collapse')).toHaveLength(1);
  });

  it('nudges width with arrows and leaves clamped boundary nudges unprevented', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
        width: 300,
        minWidth: 240,
        maxWidth: 420,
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
    expect(wrapper.emitted('update:width')?.at(-1)).toEqual([316]);

    const bounded = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
        width: 420,
        minWidth: 240,
        maxWidth: 420,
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
    expect(bounded.emitted('update:width')).toBeUndefined();

    const modified = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    boundedHandle.dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);
    expect(bounded.emitted('update:width')).toBeUndefined();
  });

  it('keeps direct chrome (pop out, add, per-tab menus) at full panel width', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 2),
        activeId: 'party',
        width: 420,
        availableTabs: TABS.slice(2),
      },
    });
    await wrapper.vm.$nextTick();
    const header = wrapper.find('[data-container-header]');
    expect(wrapper.find('[data-panel-region]').attributes('data-panel-chrome')).toBe('full');
    expect(header.attributes('data-title-hidden')).toBe('true');
    expect(header.find('button[aria-label="Pop out"]').exists()).toBe(true);
    expect(header.find('[data-panel-add-tab]').exists()).toBe(true);
    expect(header.find('[data-panel-tab-id="party"] [data-tab-menu]').exists()).toBe(true);
  });

  it('renders the footer target below the body slot outside the scrolling content', async () => {
    const { useOverlayDialogFooter } = await import('@/composables/overlay-dialog-footer');
    const FooterProbe = defineComponent({
      name: 'PanelFooterProbe',
      setup() {
        const { target } = useOverlayDialogFooter();
        return () =>
          target.value
            ? h(Teleport, { to: target.value }, [h('div', { 'data-panel-footer-probe': '' }, 'Footer')])
            : null;
      },
    });
    const wrapper = mountInApp(PanelRegion, {
      props: { side: 'left', tabs: TABS.slice(0, 1), activeId: 'party', width: 320 },
      slots: {
        default: () =>
          h('div', { 'data-panel-scroll-body': '', class: 'min-h-0 flex-1 overflow-y-auto' }, [
            h(FooterProbe),
          ]),
      },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    const target = wrapper.find('[data-panel-footer-target]');
    expect(target.exists()).toBe(true);
    expect(target.find('[data-panel-footer-probe]').exists()).toBe(true);
    expect(wrapper.find('[data-panel-scroll-body] [data-panel-footer-probe]').exists()).toBe(false);
    expect(
      wrapper.find('[data-panel-body-region] > [data-panel-footer-target]').exists(),
    ).toBe(true);
  });

  it('keeps a closed slideover drawer mounted hidden, names it once, and restores trigger focus', async () => {
    const state = reactive({ open: false });
    const app = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(
            USlideover,
            {
              open: state.open,
              side: 'left',
              title: 'Party',
              'unmount-on-hide': false,
              'onUpdate:open': (value: boolean) => {
                state.open = value;
              },
            },
            {
              default: () =>
                h(
                  'button',
                  {
                    type: 'button',
                    'data-drawer-trigger': '',
                    onClick: () => {
                      state.open = true;
                    },
                  },
                  'Open drawer',
                ),
              content: () =>
                h(
                  PanelRegion,
                  {
                    drawer: true,
                    side: 'left',
                    tabs: TABS.slice(0, 2),
                    activeId: 'party',
                    width: 320,
                    collapsed: false,
                    onToggleCollapse: () => {
                      state.open = false;
                    },
                  },
                  { default: () => h('div', { 'data-drawer-body': '' }, 'Drawer body') },
                ),
            },
          ),
      },
      attachTo: document.body,
    });
    await flushPromises();

    const trigger = document.body.querySelector<HTMLButtonElement>('[data-drawer-trigger]');
    expect(trigger).not.toBeNull();
    trigger!.focus();
    trigger!.click();
    await nextTick();
    await flushPromises();
    await nextTick();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.contains(document.activeElement)).toBe(true);
    // Vendor hidden DialogTitle is the sole accessible name and heading.
    const labelledBy = dialog!.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const vendorTitle = document.getElementById(labelledBy!);
    expect(vendorTitle?.tagName).toBe('H2');
    expect(vendorTitle?.textContent?.trim()).toBe('Party');
    const headings = dialog!.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toBe(vendorTitle);
    const visibleTitle = dialog!.querySelector('[data-container-header] [data-container-title]');
    expect(visibleTitle?.tagName).toBe('SPAN');
    expect(visibleTitle?.getAttribute('aria-hidden')).toBe('true');
    expect(visibleTitle?.textContent).toBe('Party');
    expect(dialog!.querySelector('[data-container-header] h2')).toBeNull();
    expect(dialog!.querySelector('[data-pane-resize]')).toBeNull();

    dialog!.querySelector<HTMLButtonElement>('button[aria-label="Close panel"]')?.click();
    await nextTick();
    await flushPromises();
    await nextTick();

    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    const closed = document.body.querySelector<HTMLElement>('[role="dialog"][data-state="closed"]');
    expect(closed).not.toBeNull();
    expect(closed!.style.display).toBe('none');
    expect(document.activeElement).toBe(trigger);

    // Reopening the kept-mounted drawer restores it and still names it once.
    trigger!.click();
    await nextTick();
    await flushPromises();
    await nextTick();
    const reopened = document.body.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
    expect(reopened).not.toBeNull();
    expect(reopened!.style.display).not.toBe('none');
    expect(reopened!.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')).toHaveLength(1);
    app.unmount();
  });
});
