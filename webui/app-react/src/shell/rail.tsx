// Shell rail composition (ui-foundation.md 7.5, Phase 2 contract table).
//
// The rail root is the only scroll boundary owner: `RailPanelBody` is the one
// element with `flex:1; min-height:0; overflow:auto`, and the root carries
// `data-ui-surface={"rail-" + side}` plus `data-rail-side`. Other styling hooks
// are `data-rail-*` attributes; no new `data-ui-*` selector exists here.
//
// Landmarks and names (a11y, P5 Phase 6): the root is a `<nav id="rail-<side>">`
// named by the rail title, its panel body is a named region when the rail passes
// a label (the active surface title), and the tab list carries the rail title as
// its `aria-label`. The wide header's chevron collapses the rail and names the
// nav it controls; the collapsed icon rail already has its own toggle.
//
// The expanded rail owns the `Tabs` root that `RailTabStrip`/`TabPanels`
// (tabs/tab-strip.tsx) render into: keepMounted={false} plus per-panel
// `keepMounted={visited}` gives lazy first mount and keep-alive afterwards,
// and `keepMountedMode="display-none"` preserves scroll and focus in a hidden
// panel. `narrow` is computed from `width` here -- the shell's single
// ResizeObserver is the only measurement source, so this module never creates
// an observer (or a second pointer/width probe) of its own.

import type { ReactElement, ReactNode } from "react";
import { ActionIcon, Badge, Button, Menu, Tabs, Text, Tooltip } from "@mantine/core";
import {
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarRightCollapse,
  IconPlus,
  IconRefresh,
} from "@tabler/icons-react";
import { SurfaceBadgeSlot } from "../surfaces/badges";
import { RAIL_COLLAPSED } from "./responsive";
import type { RailSide } from "./responsive";
import { isTabDirty } from "./tabs/dirty-guard";
import { RailTabStrip, TabPanels } from "./tabs/tab-strip";
import type { RailTabItem } from "./tabs/tab-strip";
import type { TabDef, TabRegistry, TabRegistrySnapshot } from "./tabs/registry";

/** Below this width the panel header collapses to icon + count (7.5). */
const RAIL_NARROW_WIDTH = 280;

export interface RailProps {
  side: RailSide;
  width: number;
  collapsed: boolean;
  snapshot: TabRegistrySnapshot;
  registry: TabRegistry;
  onToggleCollapse(): void;
  onActivate(id: string): void;
  onClose(id: string): void;
  onOpenTab(id: string): void;
  title?: string;
  menu?: ReactNode;
}

function railItems(
  snapshot: TabRegistrySnapshot,
  side: RailSide,
  registry: TabRegistry,
): RailTabItem[] {
  const items: RailTabItem[] = [];
  for (const id of snapshot.rails[side].order) {
    const def = registry.def(id);
    // A persisted id with no live definition (its screen is not mounted) is
    // kept in the row but not rendered.
    if (!def) continue;
    items.push({ id, title: def.title, icon: def.icon, dirty: isTabDirty(id) });
  }
  return items;
}

function EmptyRail(props: {
  side: RailSide;
  registry: TabRegistry;
  onOpenTab(id: string): void;
}): ReactElement {
  const candidates = props.registry.defs().filter((def) => def.defaultHost === props.side);
  return (
    <div
      data-rail-empty="true"
      style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 8, padding: 8 }}
    >
      <Text size="sm" c="dimmed">
        No tabs open
      </Text>
      {candidates.length > 0 ? (
        <Menu withinPortal position="bottom-start">
          <Menu.Target>
            <Button
              variant="subtle"
              size="xs"
              leftSection={<IconPlus size={14} />}
              data-rail-tab-picker="true"
            >
              Open a tab
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            {candidates.map((def) => (
              <Menu.Item key={def.id} leftSection={def.icon} onClick={() => props.onOpenTab(def.id)}>
                {def.title}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      ) : null}
    </div>
  );
}

export function Rail(props: RailProps): ReactElement {
  const { side, width, collapsed, snapshot, registry } = props;
  const rail = snapshot.rails[side];
  const isCollapsed = collapsed || width <= RAIL_COLLAPSED;
  const items = railItems(snapshot, side, registry);
  const defs = rail.order
    .map((id) => registry.def(id))
    .filter((def): def is TabDef => def !== undefined);
  const activeDef = rail.active === null ? undefined : registry.def(rail.active);
  const title = props.title ?? (side === "left" ? "Left rail" : "Right rail");

  return (
    <nav
      id={`rail-${side}`}
      aria-label={title}
      data-ui-surface={`rail-${side}`}
      data-rail-side={side}
      data-rail-collapsed={isCollapsed ? "true" : undefined}
      style={{
        height: "100%",
        width: "100%",
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        background: "var(--ui-panel)",
      }}
    >
      {isCollapsed ? (
        <IconRail
          side={side}
          items={items}
          activeId={rail.active}
          onActivate={props.onActivate}
          onToggleCollapse={props.onToggleCollapse}
        />
      ) : (
        <>
          <RailPanelHeader
            title={title}
            icon={activeDef?.icon}
            count={rail.order.length}
            narrow={width < RAIL_NARROW_WIDTH}
            menu={props.menu}
            onToggleCollapse={props.onToggleCollapse}
            controlsId={`rail-${side}`}
            collapseIcon={
              side === "left" ? (
                <IconLayoutSidebarLeftCollapse size={14} aria-hidden />
              ) : (
                <IconLayoutSidebarRightCollapse size={14} aria-hidden />
              )
            }
          />
          <Tabs
            keepMounted={false}
            keepMountedMode="display-none"
            activateTabWithKeyboard={false}
            value={rail.active}
            onChange={(value) => {
              if (value) props.onActivate(value);
            }}
            style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, minWidth: 0 }}
          >
            <RailTabStrip
              side={side}
              tabs={items}
              activeId={rail.active}
              label={title}
              onActivate={props.onActivate}
              onClose={props.onClose}
            />
            <RailPanelBody label={activeDef?.title ?? title}>
              {rail.order.length === 0 ? (
                <EmptyRail side={side} registry={registry} onOpenTab={props.onOpenTab} />
              ) : (
                <TabPanels tabs={defs} visited={(id) => registry.hasVisited(id)} />
              )}
            </RailPanelBody>
          </Tabs>
        </>
      )}
    </nav>
  );
}

export interface IconRailProps {
  side: RailSide;
  items: RailTabItem[];
  activeId: string | null;
  onActivate(id: string): void;
  onToggleCollapse(): void;
}

/** The 56px collapsed rail: 44px targets, tooltips, count badges, active mark. */
export function IconRail(props: IconRailProps): ReactElement {
  return (
    <div
      data-rail-stack={props.side}
      style={{
        width: RAIL_COLLAPSED,
        flex: "0 0 auto",
        alignSelf: "flex-start",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 4,
        paddingBlock: 4,
        minHeight: 0,
        overflowY: "auto",
      }}
    >
      {props.items.map((item) => (
        <Tooltip
          key={item.id}
          label={item.title}
          position={props.side === "left" ? "right" : "left"}
          withinPortal
        >
          <ActionIcon
            variant={item.id === props.activeId ? "light" : "subtle"}
            size={44}
            aria-label={item.title}
            aria-pressed={item.id === props.activeId}
            data-rail-icon={item.id}
            data-rail-active={item.id === props.activeId ? "true" : undefined}
            onClick={() => {
              props.onToggleCollapse();
              props.onActivate(item.id);
            }}
          >
            {item.icon}
            {typeof item.count === "number" && item.count > 0 ? (
              <span data-rail-count="true">{item.count}</span>
            ) : null}
            {/* Collapsed rail: the same registry badge the tab strip renders. */}
            <SurfaceBadgeSlot tabId={item.id} />
          </ActionIcon>
        </Tooltip>
      ))}
    </div>
  );
}

export interface RailPanelHeaderProps {
  title: string;
  icon?: ReactNode;
  count?: number;
  narrow?: boolean;
  menu?: ReactNode;
  search?: ReactNode;
  filter?: ReactNode;
  onRefresh?(): void;
  /** Collapses the rail from the header chevron; absent renders no chevron. */
  onToggleCollapse?(): void;
  /** The element the chevron controls (the rail nav). */
  controlsId?: string;
  /** Glyph for the collapse chevron; the shell passes the side's own icon. */
  collapseIcon?: ReactNode;
}

/**
 * Panel chrome. `narrow` (the shell passes `width < 280`) collapses it to icon
 * plus count as specified in 7.5; the title stays available as a native hint.
 * The wide header's collapse chevron is a disclosure that stays expanded while
 * it is visible (it collapses the rail, which unmounts it).
 */
export function RailPanelHeader(props: RailPanelHeaderProps): ReactElement {
  const {
    title,
    icon,
    count,
    narrow,
    menu,
    search,
    filter,
    onRefresh,
    onToggleCollapse,
    controlsId,
    collapseIcon,
  } = props;

  if (narrow) {
    return (
      <div
        data-rail-header="true"
        data-rail-narrow="true"
        title={title}
        style={headerStyle}
      >
        {icon}
        <span data-rail-header-count="true">{count ?? 0}</span>
      </div>
    );
  }

  return (
    <div data-rail-header="true" style={headerStyle}>
      {icon}
      <span data-rail-header-title="true">{title}</span>
      {typeof count === "number" ? (
        <Badge data-rail-header-count="true" size="xs" variant="light">
          {count}
        </Badge>
      ) : null}
      <span style={{ flex: 1 }} />
      {search}
      {filter}
      {onRefresh ? (
        <ActionIcon variant="subtle" size="sm" aria-label={`Refresh ${title}`} onClick={onRefresh}>
          <IconRefresh size={14} />
        </ActionIcon>
      ) : null}
      {menu}
      {onToggleCollapse ? (
        <ActionIcon
          variant="subtle"
          size="sm"
          aria-label={`Collapse ${title}`}
          aria-expanded="true"
          aria-controls={controlsId}
          onClick={onToggleCollapse}
        >
          {collapseIcon}
        </ActionIcon>
      ) : null}
    </div>
  );
}

const headerStyle = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "6px 8px",
  minWidth: 0,
  flex: "0 0 auto",
  borderBottom: "1px solid var(--ui-border)",
} as const;

export interface RailPanelBodyProps {
  children: ReactNode;
  /** Names the region; a panel that owns a heading passes its title. */
  label?: string;
}

/** The only scroll owner inside the rail; a region when it has a name. */
export function RailPanelBody({ children, label }: RailPanelBodyProps): ReactElement {
  return (
    <div
      data-rail-body="true"
      role={label === undefined ? undefined : "region"}
      aria-label={label}
      style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: "auto" }}
    >
      {children}
    </div>
  );
}
