// One collection row (ui-editor-shell.md 6). Data in, one activation out: the
// row owns no selection, no routing, and no data. Selected state is a 2px accent
// start border plus a check icon -- never color alone. The kebab is always
// mounted (there is no hover-only affordance, so coarse pointers see it too) and
// its click never activates the row.

import type { CSSProperties, ReactElement } from "react";
import { ActionIcon, Badge, Group, Menu, Text } from "@mantine/core";
import { IconCheck, IconDotsVertical } from "@tabler/icons-react";

/** Fixed height per collection; 56 for one-line rows, 64 for title + meta. */
export type CollectionRowHeight = 56 | 64;

export interface CollectionRowAction {
  label: string;
  onClick(): void;
}

export const ROW_BADGE_LIMIT = 2;

export interface CollectionRowProps {
  id: string;
  title: string;
  meta?: string;
  badges?: string[];
  selected: boolean;
  rowHeight: CollectionRowHeight;
  /** Roving tab stop: the list passes 0 for the selected row, -1 elsewhere. */
  tabIndex: number;
  onActivate(): void;
  actions?: CollectionRowAction[];
}

const KEBAB_STOP = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

export function CollectionRow({
  id,
  title,
  meta,
  badges,
  selected,
  rowHeight,
  tabIndex,
  onActivate,
  actions,
}: CollectionRowProps): ReactElement {
  const shown = (badges ?? []).slice(0, ROW_BADGE_LIMIT);
  const overflow = (badges ?? []).length - shown.length;
  const rowActions = actions ?? [];

  const style: CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "var(--ui-space-2)",
    height: rowHeight,
    minHeight: rowHeight,
    minWidth: 0,
    paddingInlineEnd: "var(--ui-space-1)",
    paddingInlineStart: "var(--ui-space-2)",
    borderInlineStartWidth: 2,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: selected ? "var(--ui-accent)" : "transparent",
    background: selected ? "var(--ui-accent-soft)" : "transparent",
    cursor: "pointer",
  };

  return (
    <div
      role="option"
      aria-selected={selected}
      data-ui-collection-row
      data-ui-row-key={id}
      data-ui-selected={selected ? "true" : "false"}
      tabIndex={tabIndex}
      style={style}
      onClick={onActivate}
    >
      <span
        aria-hidden
        data-ui-row-check
        style={{
          display: "inline-flex",
          width: 16,
          minWidth: 16,
          justifyContent: "center",
          color: "var(--ui-accent)",
        }}
      >
        {selected ? <IconCheck size={14} /> : null}
      </span>

      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: "1 1 auto" }}>
        <Text size="sm" fw={selected ? 600 : 500} truncate>
          {title}
        </Text>
        {meta !== undefined || shown.length > 0 ? (
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            {meta !== undefined ? (
              <Text size="xs" c="dimmed" truncate data-ui-row-meta>
                {meta}
              </Text>
            ) : null}
            {shown.map((badge) => (
              <Badge key={badge} size="xs" variant="light" data-ui-row-badge>
                {badge}
              </Badge>
            ))}
            {overflow > 0 ? (
              <Text size="xs" c="dimmed" data-ui-row-badge-overflow>{`+${overflow}`}</Text>
            ) : null}
          </Group>
        ) : null}
      </div>

      {rowActions.length > 0 ? (
        <span onClick={KEBAB_STOP} data-ui-row-actions style={{ display: "inline-flex" }}>
          <Menu withinPortal position="bottom-end" shadow="md">
            <Menu.Target>
              <ActionIcon
                aria-label={`Actions for ${title}`}
                variant="subtle"
                size="sm"
                data-ui-row-kebab
              >
                <IconDotsVertical size={16} aria-hidden />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {rowActions.map((action) => (
                <Menu.Item key={action.label} onClick={action.onClick}>
                  {action.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        </span>
      ) : null}
    </div>
  );
}
