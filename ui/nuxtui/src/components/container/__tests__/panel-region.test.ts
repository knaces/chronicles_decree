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
      },
      slots: { default: () => 'Panel body' },
    });
    await wrapper.vm.$nextTick();

    const region = wrapper.find('[data-panel-region]');
    expect(region.attributes('data-side')).toBe('left');
    expect(region.attributes('data-collapsed')).toBe('false');
    expect(region.attributes('data-popped')).toBe('false');
    expect(region.attributes('data-panel-chrome')).toBe('full');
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
    expect(wrapper.find('button[aria-label="Pop out"]').exists()).toBe(true);
    await wrapper.find('button[aria-label="Pop out"]').trigger('click');
    expect(wrapper.emitted('toggle-collapse')).toHaveLength(1);
    expect(wrapper.emitted('popout')).toHaveLength(1);
  });

  it('offers a + picker for available tabs and emits add-tab (hidden when none are unplaced)', async () => {
    const withAvailable = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 1),
        activeId: 'party',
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
        availableTabs: [],
      },
    });
    await noAvailable.vm.$nextTick();
    expect(noAvailable.find('[data-panel-add-tab]').exists()).toBe(false);

  });

  it('gives each tab an accessible context menu that emits move-tab and close-tab', async () => {
    const wrapper = mountInApp(PanelRegion, {
      props: {
        side: 'left',
        tabs: TABS.slice(0, 2),
        activeId: 'party',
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
    expect(header.find('button[aria-label="Pop out"]').exists()).toBe(true);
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
