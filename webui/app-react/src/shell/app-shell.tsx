// Shell frame (ui-foundation.md 7, F-06, F-07; Phase 2 interface lock).
//
// One `AppShell` header (global menu + toolbar), one context bar (chat-scoped
// History/Context openers), one `SplitWorkspace`; no Navbar/Aside and no
// AppShell `resizeHandle` (F-06), so the Splitter is the only resize owner.
// Reads go through `state/rows.ts`; the only writers are the debounced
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
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { AppShell as MantineAppShell, Drawer, Group } from "@mantine/core";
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
import { KeyScope, registerBindings, shellBindings, shellKeyRegistry } from "./key-scope";
import { ShortcutHelp, openShortcutHelp } from "./shortcut-help";
import { GlobalMenu } from "./global-menu";
import { ContextBar } from "./context-bar";
import { SkipLinks } from "../a11y/skip-links";

export interface ShellContext {
  rows: Map<string, RowStore>;
  uiId?: string;
  /**
   * The chat the workspace route resolved (`chat/$chatId`), or null on the
   * landing route. The shell surfaces it for the chat host (P3); it never
   * writes a row.
   */
  chatId?: string | null;
}

export interface AppShellProps {
  context: ShellContext;
  registry?: TabRegistry;
  /**
   * The route body the layout supplies for the centre pane (ui-remaining-
   * surfaces.md Phase 2c). The shell owns the region: the centre div stays the
   * one sizing and scroll host, and an absent slot renders the empty workspace
   * (`/` and the settings/library overlay branch). Optional so a shell-only
   * mount is still valid.
   */
  center?: ReactNode;
  /**
   * Main-bar entries the route supplies (P5.5 D-5a-11). They render in the one
   * header `OverflowToolbar` beside the rail toggles, so a route action never
   * creates a second bar; an absent list is the shell-only toolbar.
   */
  actions?: ToolbarItem[];
}

// The shell is a flex child of `[data-ui-surface="shell-frame"]` (height 100dvh,
// display flex). Its root fills that frame as a bounded column, so `Main` owns
// the remaining height and the split workspace / chat stream get a definite
// height to scroll inside. Without these the AppShell root shrink-wraps and
// `main` is content-sized, leaving `#chat-stream` with no scroll range.
const SHELL_STYLES: {
  root: CSSProperties;
  header: CSSProperties;
  main: CSSProperties;
} = {
  root: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    height: "100%",
  },
  // Absolute, z-auto (not Mantine's z-indexed fixed header): the header stays
  // below the settings/library route overlay like the shell, while a single
  // elevated trigger can sit above `Z.routeSurface` on those routes.
  header: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: "var(--ui-main-bar-h)",
    zIndex: "auto",
  },
  main: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
};

const CENTER_STYLE: CSSProperties = {
  flex: 1,
  display: "flex",
  flexDirection: "column",
  width: "100%",
  height: "100%",
  minWidth: 0,
  minHeight: 0,
};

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
 * create the missing row. Exported because the popout window route renders the
 * same layer without a shell.
 */
export const EMPTY_REGISTRY: TabRegistry = {
  register: () => () => {},
  defs: () => [],
  def: () => undefined,
  snapshot: () => EMPTY_SNAPSHOT,
  subscribe: () => () => {},
  open: () => {},
  activate: () => {},
  close: async () => {},
  move: async () => {},
  rekeyRailTabs: () => {},
  isOpen: () => false,
  hasVisited: () => false,
};

export function AppShell(props: AppShellProps): ReactElement {
  const rootRef = useRef<HTMLDivElement>(null);
  const { shellClass, width } = useShellMetrics(rootRef);
  const overlay = shellClass === "overlay";
  // The router leaves `center` absent only when a route surface (settings /
  // library) paints above the workspace.
  const overlayRoute = props.center === undefined;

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
      shellBindings({
        toggleRail: setRailCollapsed,
        toggleSpotlight: () => spotlight.open(),
        closeActiveTab,
        openShortcutHelp,
      }),
    [setRailCollapsed, closeActiveTab],
  );
  useEffect(() => registerBindings(keys), [keys]);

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
      ariaExpanded: !collapsed,
      ariaControls: `rail-${side}`,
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
      styles={SHELL_STYLES}
      data-ui-surface="shell"
      data-shell-class={shellClass}
      data-ui-chat-id={props.context.chatId ?? undefined}
      data-ui-ready={ready ? "surface" : undefined}
    >
      {/* The chat route mounts the two skip links as the page's first tab stops;
          every other route has no stream/composer pair to skip to. */}
      {props.center !== undefined ? <SkipLinks /> : null}
      <MantineAppShell.Header>
        <Group h="100%" px="sm" justify="space-between" wrap="nowrap">
          <GlobalMenu chatId={props.context.chatId} elevated={overlayRoute} />
          <OverflowToolbar
            items={[railToggle("left"), railToggle("right"), ...(props.actions ?? [])]}
            label="Main bar"
            compact={shellClass === "compact" || overlay}
          />
        </Group>
      </MantineAppShell.Header>
      <MantineAppShell.Main>
        <ContextBar chatId={props.context.chatId} />
        <SplitWorkspace
          shellClass={shellClass}
          containerWidth={width}
          row={layout}
          onResize={onResize}
          left={rail("left", resolved.left)}
          center={<div style={CENTER_STYLE}>{props.center}</div>}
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
      <KeyScope registry={shellKeyRegistry} />
      <ShortcutHelp />
    </MantineAppShell>
  );
}
