// The collection detail pane (ui-editor-shell.md 6; A-20/RM-5). One editor:
// header (title, badges, an optional menu of non-region commands, Back when
// compact), a body that owns its own scroll, and a footer slot. The footer
// renders exactly the node it is given -- no Save, no second bar, and no action
// region of its own; the consumer passes the one `ActionRegion`. While the
// workspace holds a bulk selection the bulk bar replaces this footer, so two
// bars never stack.
//
// A surface with an action region puts its Test/Duplicate/Export/Reset commands
// in `ActionRegion.secondary`, never here; `rowActions` survives only for
// commands that are not region commands (the users collection's account
// commands).
//
// The body resets scroll on `selectionKey` only: a save, a keystroke, or any
// unrelated re-render must not move the reader.

import { useContext, useEffect, useRef } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ActionIcon, Badge, Group, Menu, Text, Tooltip } from "@mantine/core";
import { IconArrowLeft, IconDotsVertical } from "@tabler/icons-react";
import type { CollectionRowAction } from "./collection-row";
import { CollectionWorkspaceBulkContext } from "./collection-workspace";

export interface CollectionDetailProps {
  title: string;
  badges?: string[];
  /** Non-region commands only: a surface with an action region uses `secondary`. */
  rowActions?: CollectionRowAction[];
  onBack?(): void;
  /** Renders the Back affordance; a width-driven host owns Back on the workspace. */
  compact: boolean;
  footer?: ReactNode;
  children: ReactNode;
  /** Changing this (not `children`) resets the body scroll to the top. */
  selectionKey: string | null;
}

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minHeight: 0,
  minWidth: 0,
};

const HEADER_STYLE: CSSProperties = {
  flex: "0 0 auto",
  minWidth: 0,
  minHeight: 56,
  borderBottom: "1px solid var(--ui-border)",
  paddingInline: "var(--ui-space-4)",
};

const BODY_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  minWidth: 0,
  overflowY: "auto",
  padding: "var(--ui-space-4)",
};

const FOOTER_STYLE: CSSProperties = {
  flex: "0 0 auto",
  borderTop: "1px solid var(--ui-border)",
};

export function CollectionDetail({
  title,
  badges,
  rowActions,
  onBack,
  compact,
  footer,
  children,
  selectionKey,
}: CollectionDetailProps): ReactElement {
  const bulk = useContext(CollectionWorkspaceBulkContext);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = bodyRef.current;
    if (node !== null) node.scrollTop = 0;
  }, [selectionKey]);

  const actions = rowActions ?? [];
  const shownBadges = badges ?? [];

  return (
    <div data-ui-collection-detail style={ROOT_STYLE}>
      <Group data-collection-detail-header gap="xs" wrap="nowrap" style={HEADER_STYLE} align="center">
        {compact && onBack !== undefined ? (
          <Tooltip label="Back to list">
            <ActionIcon
              aria-label="Back to list"
              data-collection-detail-back
              variant="subtle"
              size="sm"
              onClick={onBack}
            >
              <IconArrowLeft size={16} aria-hidden />
            </ActionIcon>
          </Tooltip>
        ) : null}
        <Text size="sm" fw={600} truncate style={{ flex: "1 1 auto", minWidth: 0 }}>
          {title}
        </Text>
        {shownBadges.map((badge) => (
          <Badge key={badge} size="xs" variant="light" data-collection-detail-badge>
            {badge}
          </Badge>
        ))}
        {actions.length === 0 ? null : (
          <Menu withinPortal position="bottom-end" shadow="md">
            <Menu.Target>
              <ActionIcon
                aria-label="Detail actions"
                data-collection-detail-actions
                variant="subtle"
                size="sm"
              >
                <IconDotsVertical size={16} aria-hidden />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {actions.map((action) => (
                <Menu.Item key={action.label} onClick={action.onClick}>
                  {action.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>

      <div ref={bodyRef} data-collection-detail-body tabIndex={0} style={BODY_STYLE}>
        {children}
      </div>

      {footer !== undefined && footer !== null && bulk?.bulkActive !== true ? (
        <div data-collection-detail-footer style={FOOTER_STYLE}>
          {footer}
        </div>
      ) : null}
    </div>
  );
}
