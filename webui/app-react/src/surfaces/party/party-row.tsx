// One roster member row (ui-remaining-surfaces.md 9.1, Phase 2 P5.2a): avatar,
// name, the badges the panel declares (Party, presence, connection override,
// disabled) and one kebab built from the shared `MenuAction[]` vocabulary.
//
// Every command writes through the roster query's PUT and clears the error on
// the next attempt; a failure lands inline under this row and leaves the roster
// untouched (no optimistic clone). Removal confirms with a body that names the
// member. There is no reorder: the schema has no position column.

import { useState } from "react";
import type { ReactElement } from "react";
import { ActionIcon, Avatar, Badge, Group, Menu, Stack, Text } from "@mantine/core";
import { IconDots } from "@tabler/icons-react";
import type { PartyMemberRow } from "../../chat/data/wire";
import { confirm } from "../../shell/dialogs";
import { renderMenuItems } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import {
  rawConfig,
  triggerSummary,
  withEnabled,
  withPresent,
} from "./party-config";
import { isMemberEnabled, isOnStage, partyErrorMessage } from "./party-config";

export interface PartyRowProps {
  row: PartyMemberRow;
  name: string;
  /** `PUT /chats/{id}/party/{memberID}` for this row's persona. */
  write(config: unknown): Promise<void>;
  /** `DELETE /chats/{id}/party/{memberID}`. */
  remove(): Promise<void>;
  onEdit(): void;
}

export function PartyRow({ row, name, write, remove, onEdit }: PartyRowProps): ReactElement {
  const raw = rawConfig(row.config);
  const enabled = isMemberEnabled(row.config);
  const onStage = isOnStage(row.config);
  const connection = typeof raw.connection_id === "number" ? raw.connection_id : 0;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = (step: () => Promise<void>): void => {
    setBusy(true);
    setError(null);
    void step()
      .catch((failure: unknown) => {
        // Inline, on this row: the roster still shows the server value.
        setError(partyErrorMessage(failure));
      })
      .finally(() => setBusy(false));
  };

  const actions: MenuAction[] = [
    {
      id: "toggle",
      label: enabled ? "Disable" : "Enable",
      disabled: busy,
      run: () => run(() => write(withEnabled(raw, !enabled))),
    },
    {
      id: "stage",
      label: onStage ? "Move offstage" : "Move onstage",
      disabled: busy,
      run: () => run(() => write(withPresent(raw, !onStage))),
    },
    {
      id: "edit",
      label: "Edit config",
      run: () => onEdit(),
    },
    {
      id: "remove",
      label: "Remove",
      danger: true,
      disabled: busy,
      run: () => {
        confirm({
          title: "Remove party member",
          body: `Remove ${name} from this chat's party? Their past replies stay in the transcript.`,
          confirmLabel: "Remove",
          destructive: true,
          onConfirm: () => run(remove),
        });
      },
    },
  ];

  return (
    <Stack gap={2} data-ui-party-row={row.id} style={{ padding: "6px 8px" }}>
      <Group gap={8} wrap="nowrap" align="flex-start">
        <Avatar size="sm" name={name} color="initials" aria-hidden />
        <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={500} truncate>
            {name}
          </Text>
          <Text size="xs" c="dimmed" truncate>
            {triggerSummary(row.config)}
          </Text>
        </Stack>
        <Menu withinPortal position="bottom-end">
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              size="sm"
              aria-label={`Actions for ${name}`}
              data-ui-party-kebab={row.id}
            >
              <IconDots size={14} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>{renderMenuItems(actions, row)}</Menu.Dropdown>
        </Menu>
      </Group>
      <Group gap={4} wrap="wrap">
        <Badge size="xs" variant="light" data-ui-party-badge="party">
          Party
        </Badge>
        <Badge
          size="xs"
          variant="light"
          color={onStage ? "teal" : "gray"}
          data-ui-party-badge="presence"
        >
          {onStage ? "present" : "offstage"}
        </Badge>
        {connection > 0 ? (
          <Badge size="xs" variant="light" color="grape" data-ui-party-badge="connection">
            {`conn #${connection}`}
          </Badge>
        ) : null}
        {enabled ? null : (
          <Badge size="xs" variant="light" color="red" data-ui-party-badge="disabled">
            disabled
          </Badge>
        )}
      </Group>
      {error === null ? null : (
        <Text size="xs" c="red" data-ui-party-error={row.id}>
          {error}
        </Text>
      )}
    </Stack>
  );
}
