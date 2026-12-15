// The one editor shell (ui-editor-shell.md 4.1, E-01/E-02/E-05). Layout only:
// it imports no page, channel, or writer, and it exports no header or footer
// slot. A page receives the body; the shell owns the header, the optional
// section strip, the optional nav column, the content bound, and the only
// action region. Two action bars for one surface are structurally impossible.
//
// Presentational exception: `leave-guard.ts` and `overlay-stack.ts` are imported
// for the two close entry points (4.7 rows 1-2). The shell calls `requestLeave`
// and reads `overlayStack.size()`; it owns no writer and pushes no layer.
//
// Grid: `auto auto minmax(0,1fr) auto` (header, section tabs, body, footer) so
// a missing header or strip collapses its track rather than moving the footer.
// `host="window"` renders body + footer only: the P2 window title bar replaces
// the shell header, so the window host has no duplicate title and no duplicate
// controls. `host="dialog"` renders no header and no transfer either.
//
// `Ctrl/Cmd+S` is NOT bound here. The leave-guard/draft owner binds it through
// P2 `KeyScope`, so this file adds no save key listener. `Esc` is bound only
// for the `page` and `popout` hosts and only while no overlay layer is open.

import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Menu,
  Tabs,
  Text,
  Tooltip,
} from "@mantine/core";
import { IconDotsVertical, IconX } from "@tabler/icons-react";
import { overlayStack } from "../shell/overlay-stack";
import { ActionRegion, destructiveOverflowItems } from "./action-region";
import type { ActionRegionProps } from "./action-region";
import { boundProps, ensureEditorStyles } from "./bounds";
import { requestLeave } from "./leave-guard";
import type { EditorBound, EditorHost, EditorScope } from "./types";

export interface EditorSection {
  id: string;
  label: string;
}

export interface EditorShellTransfer {
  onOpenInWindow?(): void;
  onExpand?(): void;
  onPopOut?(): void;
  onClose(): void;
  /** Set while dirty (E-06): Pop out renders disabled with this reason. */
  popOutDisabledReason?: string;
}

export interface EditorShellOverflowItem {
  label: string;
  onClick(): void;
  /** Marks the entry that closes the surface: it runs the same leave guard as
   * the header Close instead of calling `onClick` directly (4.7 row 1). Other
   * entries are immediate commands and write without a guard (4.11). */
  closes?: boolean;
}

export interface EditorShellProps {
  host: EditorHost;
  title: string;
  scope: EditorScope;
  bounds: EditorBound;
  sections?: EditorSection[];
  activeSection?: string;
  onSectionChange?(id: string): void;
  nav?: ReactNode;
  width?: "full" | "compact" | "auto";
  scroll?: "body" | "panes";
  actions: ActionRegionProps;
  transfer?: EditorShellTransfer;
  overflow?: EditorShellOverflowItem[];
  /** Leave-guard identity (4.7). When present, Close and `Esc` resolve through
   * `requestLeave(surfaceId, perform)`; when absent, the host owns the close. */
  surfaceId?: string;
  children: ReactNode;
}

const SCOPE_LABELS: Record<EditorScope, string> = {
  profile: "Profile",
  chat: "Chat",
  admin: "Admin",
};

const POPOUT_FALLBACK_REASON = "Pop out is unavailable";

export interface TransferActionsProps {
  host: EditorHost;
  transfer?: EditorShellTransfer;
}

/**
 * Transfer controls per host. `EditorShell` mounts this in its header for the
 * `page` and `popout` hosts; the P2 window title bar consumes the same
 * component for `window` (Expand to page / Pop out / Close, never Dock)
 * because the shell itself renders no header there.
 */
export function TransferActions({
  host,
  transfer,
}: TransferActionsProps): ReactElement | null {
  if (!transfer || host === "dialog") return null;

  const close = (
    <ActionIcon
      aria-label="Close"
      variant="subtle"
      size="sm"
      onClick={transfer.onClose}
      data-ui-transfer="close"
    >
      <IconX size={16} />
    </ActionIcon>
  );

  if (host === "popout") {
    return (
      <Group gap="xs" wrap="nowrap">
        {close}
      </Group>
    );
  }

  if (host === "page") {
    return (
      <Group gap="xs" wrap="nowrap">
        {transfer.onOpenInWindow ? (
          <Button
            size="compact-sm"
            variant="default"
            onClick={transfer.onOpenInWindow}
            data-ui-transfer="open-window"
          >
            Open in window
          </Button>
        ) : null}
        {close}
      </Group>
    );
  }

  // window: the title bar's control set. No Dock for editors (E-05).
  const popOutDisabled =
    transfer.popOutDisabledReason !== undefined || transfer.onPopOut === undefined;
  return (
    <Group gap="xs" wrap="nowrap" data-ui-transfer-actions="window">
      {transfer.onExpand ? (
        <Button
          size="compact-sm"
          variant="default"
          onClick={transfer.onExpand}
          data-ui-transfer="expand"
        >
          Expand to page
        </Button>
      ) : null}
      <Tooltip
        label={transfer.popOutDisabledReason ?? POPOUT_FALLBACK_REASON}
        disabled={!popOutDisabled}
        withArrow
      >
        <span style={{ display: "inline-flex" }}>
          <Button
            size="compact-sm"
            variant="default"
            disabled={popOutDisabled}
            title={transfer.popOutDisabledReason}
            onClick={transfer.onPopOut}
            data-ui-transfer="popout"
          >
            Pop out
          </Button>
        </span>
      </Tooltip>
      {close}
    </Group>
  );
}

function HeaderOverflow({
  overflow,
}: {
  overflow: EditorShellOverflowItem[];
}): ReactElement {
  return (
    <Menu withinPortal position="bottom-end" shadow="md">
      <Menu.Target>
        <ActionIcon aria-label="More actions" variant="subtle" size="sm">
          <IconDotsVertical size={16} stroke={1.5} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {overflow.map((item) => (
          <Menu.Item key={item.label} onClick={item.onClick} data-ui-overflow-item>
            {item.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

function CompactDestructive({
  destructive,
}: {
  destructive: ActionRegionProps["destructive"];
}): ReactElement | null {
  if (!destructive) return null;
  return (
    <Menu withinPortal position="bottom-end" shadow="md">
      <Menu.Target>
        <ActionIcon
          aria-label="Destructive actions"
          variant="subtle"
          color="red"
          size="sm"
          data-ui-editor-compact-destructive
        >
          <IconDotsVertical size={16} stroke={1.5} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>{destructiveOverflowItems(destructive)}</Menu.Dropdown>
    </Menu>
  );
}

export function EditorShell({
  host,
  title,
  scope,
  bounds,
  sections,
  activeSection,
  onSectionChange,
  nav,
  width = "auto",
  scroll = "body",
  actions,
  transfer,
  overflow,
  surfaceId,
  children,
}: EditorShellProps): ReactElement {
  useLayoutEffect(() => {
    ensureEditorStyles();
  }, []);

  // The one close path (4.7 rows 1-2). A close request performs the caller's
  // action only after `requestLeave` answers leave; without a surface id the
  // host owns the close and the action runs directly.
  const closeActionRef = useRef<() => void>(() => {});
  const closeSurface = (perform: () => void): void => {
    if (surfaceId === undefined) {
      perform();
      return;
    }
    void requestLeave(surfaceId, perform);
  };
  // Keep the Esc listener bound once per host while it still reads the latest
  // callbacks.
  useEffect(() => {
    closeActionRef.current = () => {
      if (transfer) closeSurface(transfer.onClose);
    };
  });

  const ownsEscape =
    surfaceId !== undefined &&
    transfer !== undefined &&
    (host === "page" || host === "popout");

  // Row 2: the editor surface is not an overlay layer, so the shell reads the
  // stack instead of pushing an entry. Any open dialog/window/spotlight keeps
  // Esc; a window-hosted editor leaves Esc to the P2 window chrome.
  useEffect(() => {
    if (!ownsEscape || typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (overlayStack.size() !== 0) return;
      event.preventDefault();
      closeActionRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ownsEscape]);

  const guardedTransfer: EditorShellTransfer | undefined =
    transfer === undefined
      ? undefined
      : { ...transfer, onClose: () => closeSurface(transfer.onClose) };

  const resolvedOverflow: EditorShellOverflowItem[] =
    overflow === undefined
      ? []
      : overflow.map((item) => ({
          ...item,
          onClick: item.closes ? () => closeSurface(item.onClick) : item.onClick,
        }));

  const hasSections = sections !== undefined && sections.length > 0;
  const hasNav = nav !== undefined && nav !== null && nav !== false;

  // A-13: a `command`/`readonly` row renders no Save, so an empty action strip
  // would be the "meaningless bar" D-166 removes. The footer track exists only
  // for a draft surface or one that still declares a destructive action; an
  // absent child collapses the grid track to zero.
  const footerMode = actions.mode ?? "draft";
  const showFooter = footerMode === "draft" || actions.destructive !== undefined;

  // One strip, one nav, never both: the strip is a section switch inside a
  // single entity editor, the nav is the settings page list.
  if (hasSections && hasNav) {
    console.warn(
      "editor-shell: sections and nav are mutually exclusive; the section strip is not rendered",
    );
  }
  const showSections = hasSections && !hasNav;

  const showHeader = host === "page" || host === "popout";
  const compactWidth = width === "compact" || host === "popout";
  const effectiveWidth = compactWidth ? "compact" : width;
  const hasOverflow = resolvedOverflow.length > 0;
  const hasCompactDestructive = showHeader && Boolean(actions.destructive);

  return (
    <div
      data-ui-editor-root
      data-ui-surface="editor"
      data-ui-editor-host={host}
      data-ui-editor-width={effectiveWidth}
      data-ui-editor-scroll={scroll}
      data-ui-editor-compact-actions={hasCompactDestructive ? "true" : undefined}
      style={{
        display: "grid",
        gridTemplateRows: "auto auto minmax(0, 1fr) auto",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
        overflow: "hidden",
      }}
    >
      {showHeader ? (
        <header data-ui-editor-header style={{ gridRow: 1 }}>
          <Group gap="xs" wrap="nowrap" style={{ flex: "1 1 auto", minWidth: 0 }} data-ui-editor-heading>
            <Text
              fw={600}
              size="sm"
              truncate
              style={{ minWidth: 0 }}
              data-ui-editor-title
            >
              {title}
            </Text>
            <Badge size="sm" variant="light" data-ui-editor-scope={scope}>
              {SCOPE_LABELS[scope]}
            </Badge>
          </Group>
          <Group gap="xs" wrap="nowrap" data-ui-editor-chrome>
            <CompactDestructive destructive={actions.destructive} />
            {hasOverflow ? <HeaderOverflow overflow={resolvedOverflow} /> : null}
            <TransferActions host={host} transfer={guardedTransfer} />
          </Group>
        </header>
      ) : null}

      {showSections ? (
        <Tabs
          value={activeSection ?? sections[0].id}
          onChange={(value) => {
            if (value !== null) onSectionChange?.(value);
          }}
          data-ui-editor-tabs
          style={{ gridRow: 2 }}
        >
          <Tabs.List style={{ height: "100%", flexWrap: "nowrap", overflowX: "auto" }}>
            {sections.map((section) => (
              <Tabs.Tab key={section.id} value={section.id}>
                {section.label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
      ) : null}

      <div
        data-ui-editor-body
        style={{
          gridRow: 3,
          display: "grid",
          gridTemplateColumns: hasNav
            ? "clamp(180px, 16vw, 240px) minmax(0, 1fr)"
            : "minmax(0, 1fr)",
          minHeight: 0,
          minWidth: 0,
          overflow: "hidden",
        }}
      >
        {hasNav ? (
          <nav
            data-ui-editor-nav
            aria-label="Sections"
            style={{ minHeight: 0, minWidth: 0, overflow: "auto" }}
          >
            {nav}
          </nav>
        ) : null}
        <div
          data-ui-editor-body-pane
          style={{
            minHeight: 0,
            minWidth: 0,
            overflow: scroll === "body" ? "auto" : "hidden",
          }}
        >
          <div data-ui-editor-content {...boundProps(bounds)}>
            {children}
          </div>
        </div>
      </div>

      <div style={{ gridRow: 4, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
        {showFooter ? <ActionRegion {...actions} /> : null}
      </div>
    </div>
  );
}
