// Connection picker (ui-composer-jobs.md C-6, P2-1, P2-4, A-9).
// Shows the chat connection's name, model, and context size; writes
// `PATCH /chats/{id} {connection_id}` and invalidates the session query. A
// missing/invalid connection is never swapped silently: the trigger shows a
// warning and a Settings link, and the composer blocks send inline.
//
// Disabled while a text job is `queued`/`running` (image jobs do not disable
// it): a connection change mid-generation cannot be serialized.

import { Anchor, Group, Menu, Text, Tooltip } from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconChevronDown } from "@tabler/icons-react";
import type { CSSProperties, ReactElement } from "react";
import { useChatConnectionWriter } from "./use-composer-data";
import type { ConnectionOption } from "./use-composer-data";

export const CONNECTION_SETTINGS_HREF = "/settings/connections";
export const CONNECTION_LOCKED_REASON = "Stop generation to change connection";

function connectionSummary(option: ConnectionOption): string {
  const parts: string[] = [];
  if (option.model !== "") parts.push(option.model);
  if (option.contextSize !== undefined) parts.push(`${option.contextSize.toLocaleString()} ctx`);
  return parts.join(" · ");
}

export interface ConnectionPickerProps {
  chatId: number;
  connections: readonly ConnectionOption[];
  selectedId: number | null;
  disabled?: boolean;
  disabledReason?: string;
  onSelected?(connectionId: number): void;
  onError?(message: string): void;
}

export function ConnectionPicker({
  chatId,
  connections,
  selectedId,
  disabled = false,
  disabledReason = CONNECTION_LOCKED_REASON,
  onSelected,
  onError,
}: ConnectionPickerProps): ReactElement {
  const write = useChatConnectionWriter(chatId);
  const selected = connections.find((option) => option.id === selectedId) ?? null;
  const missing = selected === null;

  const choose = (connectionId: number): void => {
    if (connectionId === selectedId) return;
    void write(connectionId)
      .then(() => onSelected?.(connectionId))
      .catch((error: unknown) => {
        onError?.(error instanceof Error ? error.message : String(error));
      });
  };

  const target = (
    <Menu.Target>
      <button
        type="button"
        disabled={disabled}
        aria-label={missing ? "Choose connection" : `Connection: ${selected.name}`}
        title={disabled ? disabledReason : undefined}
        data-composer-control="connection"
        data-connection-state={missing ? "missing" : "ok"}
        data-connection-id={selectedId ?? undefined}
        style={TARGET_STYLE}
      >
        {missing ? (
          <IconAlertTriangle size={16} stroke={1.5} aria-hidden />
        ) : (
          <IconCheck size={14} stroke={1.5} aria-hidden />
        )}
        <span style={LABEL_STYLE}>
          {missing ? "Choose connection" : selected.name}
          {!missing && connectionSummary(selected) !== "" ? (
            <Text component="span" size="xs" c="dimmed" style={SUMMARY_STYLE}>
              {connectionSummary(selected)}
            </Text>
          ) : null}
        </span>
        <IconChevronDown size={14} stroke={1.5} aria-hidden />
      </button>
    </Menu.Target>
  );

  return (
    <Group gap={4} wrap="nowrap" style={GROUP_STYLE}>
      <Menu withinPortal position="top-start" shadow="md">
        {disabled ? <Tooltip label={disabledReason} withArrow>{target}</Tooltip> : target}
        <Menu.Dropdown>
          {connections.length === 0 ? (
            <Menu.Item disabled>No chat-capable connections</Menu.Item>
          ) : (
            connections.map((option) => (
              <Menu.Item
                key={option.id}
                onClick={() => choose(option.id)}
                rightSection={option.id === selectedId ? <IconCheck size={14} /> : null}
                data-connection-option={option.id}
              >
                <Group gap={6} wrap="nowrap">
                  <Text size="sm">{option.name}</Text>
                  {connectionSummary(option) !== "" ? (
                    <Text size="xs" c="dimmed">
                      {connectionSummary(option)}
                    </Text>
                  ) : null}
                </Group>
              </Menu.Item>
            ))
          )}
        </Menu.Dropdown>
      </Menu>
      {missing ? (
        <Anchor href={CONNECTION_SETTINGS_HREF} size="xs" data-connection-settings-link>
          Settings - Connections
        </Anchor>
      ) : null}
    </Group>
  );
}

const GROUP_STYLE: CSSProperties = { minWidth: 0, maxWidth: "20rem" };

const TARGET_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  minWidth: 0,
  maxWidth: "20rem",
  border: "none",
  borderRadius: "var(--ui-radius-sm)",
  background: "transparent",
  color: "var(--ui-text)",
  cursor: "pointer",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  padding: "var(--ui-space-1)",
};

const LABEL_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "baseline",
  gap: 4,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const SUMMARY_STYLE: CSSProperties = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
