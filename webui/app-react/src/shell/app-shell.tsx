// Shell frame (ui-foundation.md 7, F-06, F-07; Phase 2 interface lock).
//
// One `AppShell` header, one context bar, one `SplitWorkspace`; no Navbar/Aside
// and no AppShell `resizeHandle` (F-06), so the Splitter is the only resize
// owner. Reads go through `state/rows.ts`; the only writers are the debounced
// `layout` writer and the tab registry (rails payload). A missing row renders
// class defaults with zero writes, and a class change never calls `apply`:
// `lastClass` stays read-only until the migration owner lands.
//
// `overlay` has no Splitter, so the rail toggles open one `Drawer` at a time
// instead. That open state is session-local (`useState`), never persisted.
//
// Rail headers narrow below 280px inside `rail.tsx` (it derives the flag from
// `width`); the shell's single `useShellMetrics` observer is the one source of
// that width, so no component here creates an observer of its own.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { AppShell as MantineAppShell, Drawer, Group, Text } from "@mantine/core";
import { spotlight } from "@mantine/spotlight";
import {
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLayoutSidebarRightCollapse,
  IconLayoutSidebarRightExpand,
} from "@tabler/icons-react";
import type { RowStore } from "../host/ui-state-row";
import { findRowStore, useRowValue } from "../state/rows";
import { bindLayoutLifecycle, createLayoutWriter, resolveRailSizes } from "./layout-state";
import type { ClassLayout, LayoutRow } from "./layout-state";
import { CLASS_DEFAULTS, RAIL_BOUNDS, RAIL_COLLAPSED, useShellMetrics } from "./responsive";
import type { RailSide, ShellClass } from "./responsive";
import { guardSizes } from "./split-guard";
import { SplitWorkspace } from "./split-workspace";
import { Rail } from "./rail";
import { OverflowToolbar } from "./overflow-toolbar";
import type { ToolbarItem } from "./overflow-toolbar";
import { createTabRegistry } from "./tabs/registry";
import type { TabRegistry, TabRegistrySnapshot } from "./tabs/registry";
import { KeyScope, createKeyRegistry, shellBindings } from "./key-scope";

export interface ShellContext {
  rows: Map<string, RowStore>;
  uiId?: string;
}

export interface AppShellProps {
  context: ShellContext;
  registry?: TabRegistry;
}

const EMPTY_SNAPSHOT: TabRegistrySnapshot = {
  rails: {
    left: { order: [], active: null, pinned: [] },
    right: { order: [], active: null, pinned: [] },
  },
  hosts: {},
  visited: [],
};

/**
 * Read-only registry for a shell with no `tabs/rails` row: both rails still
 * render their empty state and every mutation is a no-op, so a click can never
 * create the missing row.
 */
const EMPTY_REGISTRY: TabRegistry = {
  register: () => () => {},
  defs: () => [],
  def: () => undefined,
  snapshot: () => EMPTY_SNAPSHOT,
  subscribe: () => () => {},
  open: () => {},
  activate: () => {},
  close: async () => {},
  move: async () => {},
  isOpen: () => false,
  hasVisited: () => false,
};

export function AppShell(props: AppShellProps): ReactElement {
  const rootRef = useRef<HTMLDivElement>(null);
  const { shellClass, width } = useShellMetrics(rootRef);
  const overlay = shellClass === "overlay";

  const layoutStore = findRowStore(props.context, "layout", "shell");
  const railsStore = findRowStore(props.context, "tabs", "rails");
  const layout = useRowValue<LayoutRow>(layoutStore as RowStore<LayoutRow> | undefined);

  const createdRegistry = useMemo(
    () => (railsStore ? createTabRegistry({ store: railsStore }) : undefined),
    [railsStore],
  );
  const registry = props.registry ?? createdRegistry ?? EMPTY_REGISTRY;
  const snapshot = useSyncExternalStore(registry.subscribe, registry.snapshot);

  const writer = useMemo(
    () => (layoutStore ? createLayoutWriter({ store: layoutStore }) : undefined),
    [layoutStore],
  );
  useEffect(() => (writer ? bindLayoutLifecycle(writer) : undefined), [writer]);

  const [ready, setReady] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const [drawer, setDrawer] = useState<RailSide | null>(null);

  const resolved = resolveRailSizes(layout, shellClass);

  /** The drawer always shows an expanded rail, never the 56px icon column. */
  const drawerWidth = (side: RailSide): number =>
    resolved[side] > RAIL_COLLAPSED
      ? resolved[side]
      : (resolved.lastExpanded[side] ?? RAIL_BOUNDS[side].min);

  const setRailCollapsed = useCallback(
    (side: RailSide) => {
      if (overlay) {
        setDrawer((current) => (current === side ? null : side));
        return;
      }
      const current = resolved[side];
      const collapsed = current <= RAIL_COLLAPSED;
      const target = collapsed
        ? (resolved.lastExpanded[side] ?? CLASS_DEFAULTS[shellClass][side])
        : RAIL_COLLAPSED;
      const guarded = guardSizes(
        {
          left: side === "left" ? target : resolved.left,
          right: side === "right" ? target : resolved.right,
        },
        {
          containerWidth: width,
          shellClass,
          side,
          // Collapsing records the width to restore; expanding keeps the record.
          lastExpanded: collapsed
            ? resolved.lastExpanded
            : { ...resolved.lastExpanded, [side]: current },
        },
      );
      const patch: ClassLayout = {};
      if (guarded.left !== resolved.left) patch.left = guarded.left;
      if (guarded.right !== resolved.right) patch.right = guarded.right;
      if (Object.keys(guarded.lastExpanded).length > 0) patch.lastExpanded = guarded.lastExpanded;
      if (Object.keys(patch).length === 0) return;
      writer?.apply(shellClass, patch);
    },
    [overlay, resolved, shellClass, width, writer],
  );

  const onResize = useCallback(
    (cls: ShellClass, _side: RailSide, patch: ClassLayout) => {
      // `cls` is SplitWorkspace's latched drag class, so a mid-drag breakpoint
      // crossing never lands a write on the class the shell just left.
      writer?.apply(cls, patch);
    },
    [writer],
  );

  // The active tab of the last activated rail is the Alt+W target.
  const lastRail = useRef<RailSide | null>(null);

  const onActivate = useCallback(
    (id: string) => {
      const host = registry.snapshot().hosts[id];
      if (host === "left" || host === "right") lastRail.current = host;
      registry.activate(id);
    },
    [registry],
  );

  const closeActiveTab = useCallback(() => {
    const side = lastRail.current;
    if (!side) return;
    const active = registry.snapshot().rails[side].active;
    if (active !== null) void registry.close(active);
  }, [registry]);

  const keys = useMemo(
    () =>
      createKeyRegistry(
        shellBindings({
          toggleRail: setRailCollapsed,
          toggleSpotlight: () => spotlight.open(),
          closeActiveTab,
        }),
      ),
    [setRailCollapsed, closeActiveTab],
  );

  const railToggle = (side: RailSide): ToolbarItem => {
    const collapsed = overlay ? drawer !== side : resolved[side] <= RAIL_COLLAPSED;
    const verb = overlay ? (collapsed ? "Open" : "Close") : collapsed ? "Expand" : "Collapse";
    const icon =
      side === "left" ? (
        collapsed ? (
          <IconLayoutSidebarLeftExpand size={16} />
        ) : (
          <IconLayoutSidebarLeftCollapse size={16} />
        )
      ) : collapsed ? (
        <IconLayoutSidebarRightExpand size={16} />
      ) : (
        <IconLayoutSidebarRightCollapse size={16} />
      );
    return {
      id: `rail.${side}`,
      tier: 0,
      required: true,
      icon,
      label: `${verb} ${side} rail`,
      shortcut: side === "left" ? "Ctrl+B" : "Ctrl+Shift+B",
      onSelect: () => setRailCollapsed(side),
    };
  };

  const rail = (side: RailSide, railWidth: number): ReactElement => (
    <Rail
      side={side}
      width={railWidth}
      collapsed={railWidth <= RAIL_COLLAPSED}
      snapshot={snapshot}
      registry={registry}
      onToggleCollapse={() => setRailCollapsed(side)}
      onActivate={onActivate}
      onClose={(id) => void registry.close(id)}
      onOpenTab={(id) => registry.open(id, side)}
      title={side === "left" ? "Left rail" : "Right rail"}
    />
  );

  return (
    <MantineAppShell
      ref={rootRef}
      header={{ height: 52 }}
      padding={0}
      styles={{
        header: { height: "var(--ui-main-bar-h)" },
        main: { display: "flex", flexDirection: "column", minHeight: 0 },
      }}
      data-ui-surface="shell"
      data-shell-class={shellClass}
      data-ui-ready={ready ? "surface" : undefined}
    >
      <MantineAppShell.Header>
        <Group h="100%" px="sm" justify="space-between" wrap="nowrap">
          <Text size="sm" fw={600} truncate>
            Chronicles Decree
          </Text>
          <OverflowToolbar
            items={[railToggle("left"), railToggle("right")]}
            label="Main bar"
            compact={shellClass === "compact" || overlay}
          />
        </Group>
      </MantineAppShell.Header>
      <MantineAppShell.Main>
        <div
          data-ui-surface="context-bar"
          style={{
            height: "var(--ui-context-bar-h)",
            flex: "0 0 auto",
            minWidth: 0,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        />
        <SplitWorkspace
          shellClass={shellClass}
          containerWidth={width}
          row={layout}
          onResize={onResize}
          left={rail("left", resolved.left)}
          center={<div style={{ height: "100%", minWidth: 0, minHeight: 0 }} />}
          right={rail("right", resolved.right)}
        />
        <Drawer
          opened={overlay && drawer !== null}
          onClose={() => setDrawer(null)}
          position={drawer ?? "left"}
          size="var(--ui-drawer-w)"
          title={`${drawer === "right" ? "Right" : "Left"} rail`}
        >
          {drawer ? rail(drawer, drawerWidth(drawer)) : null}
        </Drawer>
      </MantineAppShell.Main>
      <KeyScope registry={keys} />
    </MantineAppShell>
  );
}
