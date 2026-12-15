// Composer row 2 (ui-composer-jobs.md C-1, C-6, C-7, P2-11).
// [Mode] [Connection] [Quick actions] [Starred] [Overflow] in C-1 priority
// order. Mode, connection, starred, and overflow stay visible at every width
// (5.13.3 lists four icons plus one chip at 320), so only the quick-action
// chips collapse through the landed `OverflowToolbar`; the trigger is the shell
// primitive's own affordance and the overflow menu below is the C-7 control.
//
// The overflow checkbox renders the profile's `composer.confirm_cancel` (C-7).
// The value and its writer arrive as props: the `GET`/`PATCH /user` pair stays
// with the container, so this row is pure layout and needs no Query client.
//
// Rendering note: `ToolbarItem.onSelect` cannot own a dropdown target, so the
// two menu-shaped controls (mode, connection) are real menu targets instead of
// toolbar items. The toolbar carries the flat, collapsible chips.

import { ActionIcon, Checkbox, Group, Menu, Tooltip } from "@mantine/core";
import { IconDotsVertical, IconSettings, IconStar, IconTerminal2 } from "@tabler/icons-react";
import type { CSSProperties, ReactElement } from "react";
import { OverflowToolbar } from "../../shell/overflow-toolbar";
import { renderMenuItems } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import { ConnectionPicker } from "./connection-picker";
import { CONNECTION_LOCKED_REASON } from "./connection-picker";
import { ModeMenu } from "./mode-menu";
import type { ComposerMode } from "./mode-menu";
import { buildQuickActionItems } from "./quick-actions";
import { SLASH_COMMANDS } from "./slash-menu";
import type { SlashCommand } from "./slash-menu";
import type { ParsedCommand } from "./command-dispatch";
import type { ConnectionOption, QuickReplyOption } from "./use-composer-data";

export const QUICK_REPLIES_HREF = "/settings/quick-replies";

export interface ComposerRow2Props {
  chatId: number;
  mode: ComposerMode;
  command: ParsedCommand | null;
  connections: readonly ConnectionOption[];
  selectedConnectionId: number | null;
  connectionDisabled?: boolean;
  connectionDisabledReason?: string;
  onModeChange(mode: ComposerMode): void;
  onConnectionError?(message: string): void;
  quickReplies: readonly QuickReplyOption[];
  sendImmediately: readonly string[];
  /** C-7: the profile's `composer.confirm_cancel`, owned by the container. */
  confirmCancel: boolean;
  onConfirmCancelChange(value: boolean): void;
  onInsertQuickReply(reply: QuickReplyOption): void;
  onSendQuickReply(reply: QuickReplyOption): void;
  onInsertCommand(command: SlashCommand): void;
  onOpenStarred?(): void;
  /** Icon-only toolbar rendering below the 640 px container width. */
  compact?: boolean;
  onNavigate?(href: string): void;
}

const ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--ui-space-2)",
  minWidth: 0,
  width: "100%",
  flexWrap: "nowrap",
};

const CHIPS_STYLE: CSSProperties = { flex: 2, minWidth: 0, display: "flex" };

function overflowActions(options: {
  onInsertCommand(command: SlashCommand): void;
  navigate(href: string): void;
}): MenuAction[] {
  return [
    {
      id: "composer.manage-quick-replies",
      label: "Manage quick replies",
      icon: <IconSettings size={14} stroke={1.5} />,
      run: () => options.navigate(QUICK_REPLIES_HREF),
    },
    {
      id: "composer.commands",
      label: "Commands and macros",
      icon: <IconTerminal2 size={14} stroke={1.5} />,
      run: () => {},
      children: SLASH_COMMANDS.map((command) => ({
        id: `composer.command.${command.name}`,
        label: command.insert.trim(),
        run: () => options.onInsertCommand(command),
      })),
    },
  ];
}

export function ComposerRow2({
  chatId,
  mode,
  command,
  connections,
  selectedConnectionId,
  connectionDisabled = false,
  connectionDisabledReason = CONNECTION_LOCKED_REASON,
  onModeChange,
  onConnectionError,
  quickReplies,
  sendImmediately,
  confirmCancel,
  onConfirmCancelChange,
  onInsertQuickReply,
  onSendQuickReply,
  onInsertCommand,
  onOpenStarred,
  compact = false,
  onNavigate,
}: ComposerRow2Props): ReactElement {
  const navigate =
    onNavigate ??
    ((href: string) => {
      if (typeof window !== "undefined") window.location.assign(href);
    });

  const quickItems = buildQuickActionItems({
    quickReplies,
    sendImmediately,
    onInsert: onInsertQuickReply,
    onSendNow: onSendQuickReply,
  });
  const actions = overflowActions({
    onInsertCommand,
    navigate,
  });
  const starredTooltip = onOpenStarred
    ? "Starred prompts"
    : "Starred prompts open in the window layer";

  return (
    <Group style={ROW_STYLE} gap={0} data-composer-row="2">
      <ModeMenu mode={mode} command={command} onChange={onModeChange} />
      <ConnectionPicker
        chatId={chatId}
        connections={connections}
        selectedId={selectedConnectionId}
        disabled={connectionDisabled}
        disabledReason={connectionDisabledReason}
        onError={onConnectionError}
      />
      <span style={CHIPS_STYLE} data-composer-control="quick-actions">
        <OverflowToolbar label="Quick replies" compact={compact} items={quickItems} />
      </span>
      <Tooltip label={starredTooltip} withArrow>
        <span style={{ display: "inline-flex" }}>
          <ActionIcon
            aria-label="Starred prompts"
            variant="subtle"
            disabled={!onOpenStarred}
            onClick={() => onOpenStarred?.()}
            data-composer-control="starred"
          >
            <IconStar size={16} stroke={1.5} />
          </ActionIcon>
        </span>
      </Tooltip>
      <Menu withinPortal position="top-end" shadow="md">
        <Menu.Target>
          <ActionIcon aria-label="Composer overflow" variant="subtle" data-composer-control="overflow">
            <IconDotsVertical size={16} stroke={1.5} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          {renderMenuItems(actions, undefined)}
          <Menu.Divider />
          <Menu.Item
            leftSection={
              <Checkbox
                checked={confirmCancel}
                readOnly
                tabIndex={-1}
                aria-hidden
                style={{ pointerEvents: "none" }}
              />
            }
            onClick={() => onConfirmCancelChange(!confirmCancel)}
            data-confirm-cancel={confirmCancel ? "true" : "false"}
            aria-checked={confirmCancel}
            role="menuitemcheckbox"
          >
            Confirm before stopping
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}
