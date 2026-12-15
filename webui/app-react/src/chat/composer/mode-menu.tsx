// Send mode (ui-composer-jobs.md C-6, A-1).
// Exactly two modes consume the draft text: Chat and Image. Party takes no
// text (`/party` is a command), `continue` is a turn action, and impersonate
// has no engine. A leading command token owns the send instead, so the chip
// becomes read-only for that send; selecting a mode never rewrites the text.

import { Menu, Tooltip } from "@mantine/core";
import { IconCheck, IconMessage, IconPhoto } from "@tabler/icons-react";
import type { ReactElement, ReactNode } from "react";
import type { ParsedCommand } from "./command-dispatch";

export type ComposerMode = "chat" | "image";

export interface ComposerModeOption {
  mode: ComposerMode;
  label: string;
  description: string;
  icon: ReactNode;
}

export const COMPOSER_MODES: readonly ComposerModeOption[] = [
  {
    mode: "chat",
    label: "Chat",
    description: "Send the draft as a reply",
    icon: <IconMessage size={16} stroke={1.5} />,
  },
  {
    mode: "image",
    label: "Image",
    description: "Send the draft as an image prompt",
    icon: <IconPhoto size={16} stroke={1.5} />,
  },
];

export interface ModeMenuProps {
  mode: ComposerMode;
  /** Set when the draft starts with a command token; selection is locked. */
  command: ParsedCommand | null;
  disabled?: boolean;
  disabledReason?: string;
  onChange(mode: ComposerMode): void;
}

export function ModeMenu({
  mode,
  command,
  disabled = false,
  disabledReason,
  onChange,
}: ModeMenuProps): ReactElement {
  const commandOwnsSend = command !== null;
  const current = COMPOSER_MODES.find((option) => option.mode === mode) ?? COMPOSER_MODES[0];
  const locked = disabled || commandOwnsSend;
  const label = commandOwnsSend ? `Command: ${command.token}` : `Mode: ${current.label}`;
  const tooltip = commandOwnsSend
    ? `${command.token} decides the send; the mode chip is read-only for it`
    : (disabled && disabledReason) || current.description;

  return (
    <Menu withinPortal position="top-start" shadow="md">
      <Tooltip label={tooltip} withArrow>
        <Menu.Target>
          <button
            type="button"
            aria-label={label}
            title={tooltip}
            disabled={locked}
            data-composer-control="mode"
            data-composer-mode={commandOwnsSend ? "command" : mode}
            style={TARGET_STYLE}
          >
            {current.icon}
            <span style={LABEL_STYLE}>{commandOwnsSend ? command.token : current.label}</span>
          </button>
        </Menu.Target>
      </Tooltip>
      <Menu.Dropdown>
        {COMPOSER_MODES.map((option) => (
          <Menu.Item
            key={option.mode}
            leftSection={option.icon}
            rightSection={option.mode === mode ? <IconCheck size={14} /> : null}
            onClick={() => onChange(option.mode)}
          >
            {option.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

const TARGET_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  maxWidth: "20rem",
  minWidth: 0,
  border: "none",
  borderRadius: "var(--ui-radius-sm)",
  background: "transparent",
  color: "var(--ui-text)",
  cursor: "pointer",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  padding: "var(--ui-space-1)",
} as const;

const LABEL_STYLE = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;
