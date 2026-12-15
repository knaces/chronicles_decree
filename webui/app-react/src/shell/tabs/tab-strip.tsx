// Rail tab strip and tab panels (ui-foundation.md 7.5, 8; Phase 2 contract).
//
// `RailTabStrip` renders `Tabs.List` only: the `Tabs` root (controlled value,
// keepMounted={false}, keepMountedMode="display-none") is owned by rail.tsx, so
// a strip mounted outside that root has no Tabs context and is a defect.
// `Tabs.Tab` activates through the root's `onChange`; keyboard response
// (Arrow/Home/End/Enter) is Mantine's roving tabindex, so this module adds no
// key handler. The overflow Menu calls `onActivate` directly because its items
// live outside the Tabs context.
//
// Horizontal overflow never wraps and never scrolls: `OverflowList` collapses
// from the end into a `Menu`. `TabPanels` mounts a panel on first visit and
// keeps it mounted afterwards (`keepMounted={visited(id)}`).

import { useState } from "react";
import type { ReactElement, ReactNode, Ref } from "react";
import { ActionIcon, Menu, OverflowList, Tabs } from "@mantine/core";
import { IconDots, IconX } from "@tabler/icons-react";
import { SurfaceBadgeSlot } from "../../surfaces/badges";
import type { TabDef } from "./registry";

export interface RailTabItem {
  id: string;
  title: string;
  icon?: ReactNode;
  dirty?: boolean;
  count?: number;
  live?: boolean;
}

export interface RailTabStripProps {
  side: "left" | "right";
  tabs: RailTabItem[];
  activeId: string | null;
  coarse?: boolean;
  /** Names the tab list (`aria-label` on `Tabs.List`). */
  label?: string;
  onActivate(id: string): void;
  onClose(id: string): void;
}

const DOT_STYLE = { width: 6, height: 6, borderRadius: "50%", background: "currentColor" } as const;

function TabBadges({ item }: { item: RailTabItem }): ReactElement {
  return (
    <>
      {item.live ? (
        <span data-tab-live="true" aria-hidden="true" style={{ ...DOT_STYLE, background: "var(--ui-accent)" }} />
      ) : null}
      {item.dirty ? (
        <span data-rail-dirty="true" aria-hidden="true" style={{ ...DOT_STYLE, background: "var(--ui-danger)" }} />
      ) : null}
      {typeof item.count === "number" && item.count > 0 ? (
        <span data-rail-count="true">{item.count}</span>
      ) : null}
      {/* The registry badge (surfaces/badges.ts) is the rail's count path: a
          surface declares its own badge and this strip renders it unchanged. */}
      <SurfaceBadgeSlot tabId={item.id} />
    </>
  );
}

/**
 * Pointer-only close chip. Never a nested `<button>` (the tab is the button) and
 * never a second tab stop or an announced control: it is hidden from assistive
 * tech, and `Alt+W` closes the active tab from the keyboard.
 */
function CloseAffordance(props: { item: RailTabItem; onClose(id: string): void }): ReactElement {
  return (
    <span
      aria-hidden="true"
      data-rail-close={props.item.id}
      style={{ display: "inline-flex", alignItems: "center", padding: 2, cursor: "pointer" }}
      onClick={(event) => {
        event.stopPropagation();
        props.onClose(props.item.id);
      }}
    >
      <IconX size={12} />
    </span>
  );
}

/**
 * Overflow trigger. `OverflowList` clones the returned element with the ref it
 * measures, so this component forwards that ref onto the `ActionIcon` inside
 * `Menu.Target` -- the Menu root cannot hold the measurement ref.
 */
function OverflowMenu(props: {
  items: RailTabItem[];
  onActivate(id: string): void;
  ref?: Ref<HTMLButtonElement>;
}): ReactElement {
  const { items, onActivate, ref } = props;
  return (
    <Menu key="overflow" withinPortal position="bottom-end">
      <Menu.Target>
        <ActionIcon
          ref={ref}
          variant="subtle"
          aria-label={`Show ${items.length} hidden tabs`}
          data-rail-overflow="true"
        >
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {items.map((item) => (
          <Menu.Item
            key={item.id}
            leftSection={item.icon}
            data-rail-overflow-item={item.id}
            onClick={() => onActivate(item.id)}
          >
            {item.title}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

export function RailTabStrip(props: RailTabStripProps): ReactElement {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const renderTab = (item: RailTabItem): ReactNode => {
    const showClose = props.coarse === true || item.id === props.activeId || item.id === hoveredId;
    return (
      <Tabs.Tab
        key={item.id}
        value={item.id}
        data-rail-tab={item.id}
        data-rail-side={props.side}
        leftSection={item.icon}
        rightSection={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <TabBadges item={item} />
            {showClose ? <CloseAffordance item={item} onClose={props.onClose} /> : null}
          </span>
        }
        onMouseEnter={() => setHoveredId(item.id)}
        onMouseLeave={() => setHoveredId((current) => (current === item.id ? null : current))}
        onAuxClick={(event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          props.onClose(item.id);
        }}
      >
        {item.title}
      </Tabs.Tab>
    );
  };

  const renderOverflow = (items: RailTabItem[]): ReactNode => (
    <OverflowMenu items={items} onActivate={props.onActivate} />
  );

  return (
    <Tabs.List
      data-rail-strip={props.side}
      aria-label={props.label}
      justify="flex-start"
      style={{ flexWrap: "nowrap", minWidth: 0, overflow: "hidden" }}
    >
      <OverflowList<RailTabItem>
        data={props.tabs}
        maxRows={1}
        collapseFrom="end"
        gap={0}
        getItemKey={(item) => item.id}
        renderItem={renderTab}
        renderOverflow={renderOverflow}
        style={{ flex: 1, minWidth: 0 }}
      />
    </Tabs.List>
  );
}

/**
 * One child component per panel so an unvisited panel never calls `def.render()`
 * (the render prop is invoked when the panel body mounts, not when the list of
 * panels is built).
 */
function PanelBody(props: { render: () => ReactNode }): ReactElement {
  return <>{props.render()}</>;
}

export interface TabPanelsProps {
  tabs: TabDef[];
  visited(id: string): boolean;
}

export function TabPanels(props: TabPanelsProps): ReactElement {
  return (
    <>
      {props.tabs.map((tab) => (
        <Tabs.Panel key={tab.id} value={tab.id} keepMounted={props.visited(tab.id)}>
          <PanelBody render={tab.render} />
        </Tabs.Panel>
      ))}
    </>
  );
}
