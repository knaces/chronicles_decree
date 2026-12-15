// Two action-bar groups, one visual row (ui-foundation.md F-09). `required`
// items are hard-pinned outside `OverflowList` and never become overflow
// candidates; everything else collapses into a `Menu` rendered from the same
// `MenuAction` vocabulary as every other menu in the shell.

import { Fragment } from "react";
import type { ReactNode } from "react";
import { ActionIcon, Button, Group, Menu, OverflowList, Tooltip } from "@mantine/core";
import { IconDotsVertical } from "@tabler/icons-react";
import { renderMenuItems } from "./menu";
import type { MenuAction } from "./menu";

export interface ToolbarItem {
  id: string;
  tier: 0 | 1 | 2;
  required?: boolean;
  icon: ReactNode;
  label: string;
  compactLabel?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  hidden?: boolean;
  /** Disclosure state for a toggle that expands/collapses a region. */
  ariaExpanded?: boolean;
  /** The element the toggle controls (a rail nav). */
  ariaControls?: string;
  /** Overrides the chord advertised from `shortcut` when the chord differs. */
  ariaKeyshortcuts?: string;
  onSelect(): void;
}

/**
 * Hidden items are dropped first. `required` keeps declaration order and
 * ignores `tier`; the rest sort by tier then declaration order (Array.sort is
 * stable), so a required item never appears in `overflow` at any tier.
 */
export function splitToolbarItems(items: ToolbarItem[]): {
  required: ToolbarItem[];
  overflow: ToolbarItem[];
} {
  const visible = items.filter((item) => !item.hidden);
  return {
    required: visible.filter((item) => item.required === true),
    overflow: visible
      .filter((item) => item.required !== true)
      .sort((a, b) => a.tier - b.tier),
  };
}

// A disabled control receives no pointer events, so tooltips wrap a span.
const TOOLTIP_TARGET = { display: "inline-flex" } as const;

function dangerAttributes(item: ToolbarItem) {
  return item.danger ? { "data-toolbar-danger": "true" } : {};
}

/**
 * Disclosure wiring on both toolbar treatments. The chord comes from the item's
 * own `shortcut` unless it names a different advertised one; an undefined value
 * is dropped by React, so a plain action carries no disclosure attributes.
 */
function disclosureAttributes(item: ToolbarItem): {
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
  "aria-keyshortcuts"?: string;
} {
  return {
    "aria-expanded": item.ariaExpanded,
    "aria-controls": item.ariaControls,
    "aria-keyshortcuts": item.ariaKeyshortcuts ?? item.shortcut,
  };
}

function renderToolbarItem(item: ToolbarItem, compact: boolean): ReactNode {
  const color = item.danger ? "red" : undefined;
  const danger = dangerAttributes(item);
  const disclosure = disclosureAttributes(item);

  if (compact) {
    const icon = (
      <ActionIcon
        aria-label={item.label}
        variant="subtle"
        color={color}
        disabled={item.disabled}
        onClick={() => item.onSelect()}
        {...disclosure}
        {...danger}
      >
        {item.icon}
      </ActionIcon>
    );
    if (item.disabled) {
      const reason = item.disabledReason ?? item.label;
      return (
        <Tooltip label={reason} withArrow>
          <span title={reason} style={TOOLTIP_TARGET}>
            {icon}
          </span>
        </Tooltip>
      );
    }
    return (
      <Tooltip label={item.compactLabel ?? item.label} withArrow>
        <span style={TOOLTIP_TARGET}>{icon}</span>
      </Tooltip>
    );
  }

  const button = (
    <Button
      aria-label={item.label}
      variant="subtle"
      size="compact-sm"
      color={color}
      leftSection={item.icon}
      disabled={item.disabled}
      onClick={() => item.onSelect()}
      {...disclosure}
      {...danger}
    >
      {item.label}
    </Button>
  );

  if (item.disabled && item.disabledReason) {
    return (
      <Tooltip label={item.disabledReason} withArrow>
        <span title={item.disabledReason} style={TOOLTIP_TARGET}>
          {button}
        </span>
      </Tooltip>
    );
  }

  return button;
}

function renderOverflow(items: ToolbarItem[]): ReactNode {
  const actions: MenuAction[] = items.map((item) => ({
    id: item.id,
    label: item.label,
    icon: item.icon,
    shortcut: item.shortcut,
    danger: item.danger,
    disabled: item.disabled,
    disabledReason: item.disabledReason,
    run: () => item.onSelect(),
  }));

  return (
    <Menu withinPortal position="bottom-end" shadow="md">
      <Menu.Target>
        <ActionIcon aria-label="More actions" variant="subtle">
          <IconDotsVertical size={16} stroke={1.5} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>{renderMenuItems(actions, undefined)}</Menu.Dropdown>
    </Menu>
  );
}

export function OverflowToolbar({
  items,
  compact = false,
  label,
}: {
  items: ToolbarItem[];
  compact?: boolean;
  label?: string;
}): React.ReactElement {
  const { required, overflow } = splitToolbarItems(items);

  return (
    <Group wrap="nowrap" gap="xs" role="toolbar" aria-label={label}>
      {required.length > 0 ? (
        <Group wrap="nowrap" gap="xs" data-toolbar-group="required">
          {required.map((item) => (
            <Fragment key={item.id}>{renderToolbarItem(item, compact)}</Fragment>
          ))}
        </Group>
      ) : null}
      {overflow.length > 0 ? (
        <OverflowList
          data-toolbar-group="overflow"
          data={overflow}
          maxRows={1}
          collapseFrom="end"
          getItemKey={(item: ToolbarItem) => item.id}
          renderItem={(item: ToolbarItem) => renderToolbarItem(item, compact)}
          renderOverflow={renderOverflow}
        />
      ) : null}
    </Group>
  );
}
