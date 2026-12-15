// The always-visible T0 turn action row (ui-composer-jobs.md C-13 5.13.1,
// 5.13.3, C-17; P2-9/P2-10). It renders the T0 slice of the same
// `MenuAction[]` the kebab and the pointer context menu use, plus one kebab
// whose dropdown is the remainder of that array -- no second vocabulary.
//
// Load-bearing rules:
// - Every control carries `aria-label`; `compact` drops the visible label but
//   never the name (spec 2.11 forbids unlabeled icon buttons).
// - `data-ui-state` is `idle|blocked` from the caller's `live` (the
//   `selectCoverage(chatId).live` value), never a per-button flag.
// - The bar authors no confirm copy, no stop action, and no disabled reason:
//   B2's `buildMenu` supplies all three, so a blocked entry keeps its label,
//   its `disabled` flag, and its `disabledReason`.
// - No regenerate entry is a filled primary: every tier renders `subtle`.

import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ActionIcon, Button, Group, Menu, Tooltip } from "@mantine/core";
import {
  IconChevronLeft,
  IconChevronRight,
  IconCode,
  IconCopy,
  IconDots,
  IconDotsVertical,
  IconGitBranch,
  IconInfoCircle,
  IconList,
  IconPencil,
  IconPlayerStop,
  IconRefresh,
  IconReload,
  IconTrash,
  IconUsers,
} from "@tabler/icons-react";
import { renderMenuItems } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import { isDisabledAction, restActions, t0Actions } from "./action-groups";
import type { TurnActionMenuTarget, TurnActionVariant } from "./action-groups";

export interface TurnActionBarProps {
  /** B2's resolved list for this target; the bar selects, it never builds. */
  actions: MenuAction[];
  variant: TurnActionVariant;
  /** `selectCoverage(chatId).live`: the only `data-ui-state` input (C-17). */
  live?: boolean;
  /** Icon-only 28-44 px targets, the 320-479 column of 5.13.3. */
  compact?: boolean;
}

const ROOT_STYLE: CSSProperties = { minWidth: 0 };

// A disabled control receives no pointer events, so tooltips wrap a span.
const TOOLTIP_TARGET = { display: "inline-flex" } as const;

/**
 * Fallback icons by stable id: B2's actions carry no icon, and 5.13.3 requires
 * an icon-only row. An unmapped id keeps the generic dots icon and its label,
 * so the control is never icon-only without a name.
 */
const ICON_BY_ID: Record<string, (size: number) => ReactElement> = {
  copy: (size) => <IconCopy size={size} aria-hidden />,
  edit: (size) => <IconPencil size={size} aria-hidden />,
  "r1.prev": (size) => <IconChevronLeft size={size} aria-hidden />,
  "r1.next": (size) => <IconChevronRight size={size} aria-hidden />,
  "r1.select": (size) => <IconList size={size} aria-hidden />,
  r2: (size) => <IconRefresh size={size} aria-hidden />,
  "regenerate-party": (size) => <IconUsers size={size} aria-hidden />,
  r4: (size) => <IconReload size={size} aria-hidden />,
  r5: (size) => <IconRefresh size={size} aria-hidden />,
  r6: (size) => <IconTrash size={size} aria-hidden />,
  "delete-turn": (size) => <IconTrash size={size} aria-hidden />,
  branch: (size) => <IconGitBranch size={size} aria-hidden />,
  details: (size) => <IconInfoCircle size={size} aria-hidden />,
  raw: (size) => <IconCode size={size} aria-hidden />,
  stop: (size) => <IconPlayerStop size={size} aria-hidden />,
};

function iconFor(action: MenuAction, size: number): ReactNode {
  if (action.icon) return action.icon;
  const build = ICON_BY_ID[action.id];
  return build ? build(size) : <IconDots size={size} aria-hidden />;
}

function TurnActionButton({
  action,
  target,
  compact,
}: {
  action: MenuAction;
  target: TurnActionMenuTarget;
  compact: boolean;
}): ReactElement {
  const disabled = isDisabledAction(action);
  const reason = action.disabledReason ?? action.label;
  const color = action.danger ? "red" : undefined;
  const run = (): void => {
    void action.run(target);
  };

  const control = compact ? (
    <ActionIcon
      aria-label={action.label}
      variant="subtle"
      size="md"
      color={color}
      disabled={disabled}
      onClick={run}
    >
      {iconFor(action, 16)}
    </ActionIcon>
  ) : (
    <Button
      aria-label={action.label}
      variant="subtle"
      size="compact-sm"
      color={color}
      leftSection={iconFor(action, 14)}
      disabled={disabled}
      onClick={run}
    >
      {action.label}
    </Button>
  );

  if (disabled) {
    return (
      <Tooltip label={reason} withArrow>
        <span title={reason} style={TOOLTIP_TARGET}>
          {control}
        </span>
      </Tooltip>
    );
  }
  if (compact) {
    return (
      <Tooltip label={action.label} withArrow>
        <span style={TOOLTIP_TARGET}>{control}</span>
      </Tooltip>
    );
  }
  return control;
}

export function TurnActionBar({
  actions,
  variant,
  live = false,
  compact = false,
}: TurnActionBarProps): ReactElement {
  const target: TurnActionMenuTarget = { actions, variant, live };
  const t0 = t0Actions(actions, variant);
  const rest = restActions(actions, variant);
  const noRest = rest.length === 0;

  return (
    <Group
      data-ui-surface="turn-actions"
      data-ui-state={live ? "blocked" : "idle"}
      gap="xs"
      wrap="nowrap"
      role="toolbar"
      aria-label="Turn actions"
      style={ROOT_STYLE}
    >
      {t0.map((action) => (
        <TurnActionButton
          key={action.id}
          action={action}
          target={target}
          compact={compact}
        />
      ))}
      <Menu withinPortal position="bottom-end" shadow="md">
        <Menu.Target>
          <ActionIcon
            aria-label="More turn actions"
            title={noRest ? "No further actions" : "More actions"}
            variant="subtle"
            size={compact ? "md" : "sm"}
            disabled={noRest}
          >
            <IconDotsVertical size={16} aria-hidden />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>{renderMenuItems(rest, target)}</Menu.Dropdown>
      </Menu>
    </Group>
  );
}
