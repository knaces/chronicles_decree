// The single menu/context-menu vocabulary (ui-foundation.md F-10). A screen
// registers `MenuAction[]` resolvers per surface kind; the kebab button, the
// pointer context menu, and the overflow menu all render that array through
// `renderMenuItems`, so no surface invents a second menu vocabulary.
//
// `Menu.ContextMenu` (Mantine 9.9.1) ships no keyboard handler: Shift+F10 / the
// ContextMenu key dispatch a synthetic `contextmenu` at the anchor and flip the
// controlled `opened` state, so the menu still opens where synthetic events are
// unsupported. Both paths render the identical list from the same resolution.

import { useRef, useState } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";
import { Kbd, Menu } from "@mantine/core";

export type MenuKind = "turn" | "tab" | "row" | "stream" | "window";

export interface MenuAction {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean | (() => boolean);
  hidden?: boolean | (() => boolean);
  children?: MenuAction[];
  /** Shown as the item title while disabled; the overflow toolbar passes the
   * visible path's reason through here. Not part of the P2 render contract. */
  disabledReason?: string;
  run(target: unknown): void | Promise<void>;
}

export type MenuResolver = (target: unknown) => MenuAction[];

function readFlag(value: boolean | (() => boolean) | undefined): boolean {
  return typeof value === "function" ? value() : value === true;
}

/** Hidden entries are dropped; disabled thunks are resolved once per resolve. */
function normalizeAction(action: MenuAction): MenuAction | null {
  if (readFlag(action.hidden)) return null;
  const children = action.children
    ?.map(normalizeAction)
    .filter((child): child is MenuAction => child !== null);
  return {
    ...action,
    hidden: false,
    disabled: readFlag(action.disabled),
    children: children && children.length > 0 ? children : undefined,
  };
}

export function createMenuRegistry(initial?: Partial<Record<MenuKind, MenuResolver>>) {
  const resolvers = new Map<MenuKind, MenuResolver[]>();

  for (const [kind, resolver] of Object.entries(initial ?? {}) as [
    MenuKind,
    MenuResolver | undefined,
  ][]) {
    if (resolver) resolvers.set(kind, [resolver]);
  }

  return {
    register(kind: MenuKind, resolver: MenuResolver): () => void {
      const list = resolvers.get(kind) ?? [];
      list.push(resolver);
      resolvers.set(kind, list);
      return () => {
        const current = resolvers.get(kind);
        if (!current) return;
        const index = current.indexOf(resolver);
        if (index >= 0) current.splice(index, 1);
      };
    },
    resolve(kind: MenuKind, target: unknown): MenuAction[] {
      const list = resolvers.get(kind);
      if (!list) return [];
      const actions: MenuAction[] = [];
      for (const resolver of list) {
        for (const action of resolver(target)) {
          const normalized = normalizeAction(action);
          if (normalized) actions.push(normalized);
        }
      }
      return actions;
    },
  };
}

export const menuRegistry = createMenuRegistry();

export function registerMenuSource(kind: MenuKind, resolver: MenuResolver): () => void {
  return menuRegistry.register(kind, resolver);
}

export function resolveMenuActions(
  kind: MenuKind,
  target: unknown,
  registry: ReturnType<typeof createMenuRegistry> = menuRegistry,
): MenuAction[] {
  return registry.resolve(kind, target);
}

function renderMenuAction(action: MenuAction, target: unknown): ReactElement {
  const disabled = readFlag(action.disabled);
  const common = {
    color: action.danger ? "red" : undefined,
    leftSection: action.icon,
    rightSection: action.shortcut ? <Kbd size="xs">{action.shortcut}</Kbd> : undefined,
    disabled,
    title: disabled ? action.disabledReason : undefined,
  };

  if (action.children && action.children.length > 0) {
    return (
      <Menu.Sub key={action.id}>
        <Menu.Sub.Item {...common}>{action.label}</Menu.Sub.Item>
        <Menu.Sub.Dropdown>{renderMenuItems(action.children, target)}</Menu.Sub.Dropdown>
      </Menu.Sub>
    );
  }

  return (
    <Menu.Item key={action.id} {...common} onClick={() => void action.run(target)}>
      {action.label}
    </Menu.Item>
  );
}

/** The only renderer for `MenuAction[]`; an empty list renders no dropdown. */
export function renderMenuItems(actions: MenuAction[], target: unknown): ReactNode {
  if (actions.length === 0) return null;
  return actions.map((action) => renderMenuAction(action, target));
}

/** Structural shape of the keyboard event the anchor handles. */
type SurfaceKeyEvent = {
  key: string;
  shiftKey: boolean;
  preventDefault(): void;
  stopPropagation?(): void;
};

interface MenuSurfaceProps {
  actions: MenuAction[];
  target: unknown;
  opened: boolean;
  onChange(opened: boolean): void;
  anchorRef: RefObject<HTMLDivElement | null>;
  onKeyDown(event: SurfaceKeyEvent): void;
  children: ReactNode;
}

/** One `Menu` with the anchor div shared by the pointer and keyboard paths. */
function MenuSurface({
  actions,
  target,
  opened,
  onChange,
  anchorRef,
  onKeyDown,
  children,
}: MenuSurfaceProps): ReactElement {
  return (
    <Menu opened={opened} onChange={onChange} withinPortal>
      <Menu.ContextMenu disabled={actions.length === 0}>
        <div ref={anchorRef} onKeyDown={onKeyDown}>
          {children}
        </div>
      </Menu.ContextMenu>
      <Menu.Dropdown>{renderMenuItems(actions, target)}</Menu.Dropdown>
    </Menu>
  );
}

export function useSurfaceMenu(
  kind: MenuKind,
  target: unknown,
  opts?: { registry?: ReturnType<typeof createMenuRegistry> },
): {
  actions: MenuAction[];
  opened: boolean;
  setOpened(opened: boolean): void;
  anchorRef: RefObject<HTMLDivElement | null>;
  menu: ReactNode;
  onKeyDown(event: {
    key: string;
    shiftKey: boolean;
    preventDefault(): void;
    stopPropagation?(): void;
  }): void;
} {
  const registry = opts?.registry ?? menuRegistry;
  // Resolved per render so disabled/when thunks stay fresh on every open.
  const actions = registry.resolve(kind, target);
  const [opened, setOpened] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);

  const onKeyDown = (event: SurfaceKeyEvent) => {
    const isContextKey =
      event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    if (!isContextKey || actions.length === 0) return;
    event.preventDefault();
    const anchor = anchorRef.current;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      const clientX = rect ? rect.left + rect.width / 2 : 0;
      const clientY = rect ? rect.top + rect.height / 2 : 0;
      anchor.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
        }),
      );
    }
    // Mantine's own handler may not run for synthetic events; open anyway.
    setOpened(true);
  };

  const menu = (
    <MenuSurface
      actions={actions}
      target={target}
      opened={opened}
      onChange={setOpened}
      anchorRef={anchorRef}
      onKeyDown={onKeyDown}
    >
      {null}
    </MenuSurface>
  );

  return { actions, opened, setOpened, anchorRef, menu, onKeyDown };
}

export function SurfaceMenu({
  kind,
  target,
  registry,
  children,
}: {
  kind: MenuKind;
  target: unknown;
  registry?: ReturnType<typeof createMenuRegistry>;
  children: ReactNode;
}): ReactElement {
  const surface = useSurfaceMenu(kind, target, registry ? { registry } : undefined);
  return (
    <MenuSurface
      actions={surface.actions}
      target={target}
      opened={surface.opened}
      onChange={surface.setOpened}
      anchorRef={surface.anchorRef}
      onKeyDown={surface.onKeyDown}
    >
      {children}
    </MenuSurface>
  );
}
