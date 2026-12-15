// The party roster list (ui-remaining-surfaces.md 9.1: pinned user row, then
// member rows). The user placeholder is row 0 from the same server read: it is
// pinned and never removable here (no kebab, no remove), and its only command
// is the persona picker. A filter that hides every member keeps the user row
// and explains itself instead of showing the panel's "no members yet" empty
// state.

import type { ReactElement } from "react";
import { Avatar, Badge, Group, Stack, Text } from "@mantine/core";
import type { PartyMemberRow } from "../../chat/data/wire";
import { PartyRow } from "./party-row";
import { isMemberEnabled, isOnStage } from "./party-config";
import { memberName, membersOf, userRowOf } from "./party-queries";
import type { PartyRosterView } from "./party-queries";
import { UserPersonaPicker } from "./user-persona-picker";

/** Session-only roster filter; never persisted (no durable surface state). */
export type PartyFilter = "all" | "enabled" | "disabled" | "offstage";

export interface PartyRosterProps {
  view: PartyRosterView;
  filter: PartyFilter;
  /** `PUT /chats/{id}/party/0`; preserves the user row's raw config. */
  pickUserPersona(persona: number): Promise<void>;
  write(row: PartyMemberRow, config: unknown): Promise<void>;
  remove(row: PartyMemberRow): Promise<void>;
  onEdit(row: PartyMemberRow): void;
}

export function PartyRoster({
  view,
  filter,
  pickUserPersona,
  write,
  remove,
  onEdit,
}: PartyRosterProps): ReactElement {
  const user = userRowOf(view.party);
  const members = membersOf(view.party);
  const visible = members.filter((row) => matchesFilter(row, filter));

  const userPersona = user !== undefined && user.persona > 0 ? view.names.get(user.persona) : undefined;
  const userMissing = user !== undefined && user.persona > 0 && userPersona === undefined;
  const userName = userMissing ? "Missing persona" : (userPersona ?? "You");

  return (
    <Stack gap={0} data-ui-party-roster="true">
      <Stack gap={2} data-ui-party-row="user" style={{ padding: "6px 8px" }}>
        <Group gap={8} wrap="nowrap">
          <Avatar size="sm" name={userName} color="initials" aria-hidden />
          <Text size="sm" fw={500} truncate style={{ flex: 1, minWidth: 0 }}>
            {userName}
          </Text>
          {userMissing ? (
            <Badge size="xs" variant="light" color="yellow" data-ui-party-badge="missing-persona">
              missing persona
            </Badge>
          ) : null}
          <Badge size="xs" variant="outline" data-ui-party-badge="user">
            user
          </Badge>
        </Group>
        <UserPersonaPicker missing={userMissing} pick={pickUserPersona} />
      </Stack>
      {visible.map((row) => (
        <PartyRow
          key={row.id}
          row={row}
          name={memberName(row, view.names)}
          write={(config) => write(row, config)}
          remove={() => remove(row)}
          onEdit={() => onEdit(row)}
        />
      ))}
      {members.length > 0 && visible.length === 0 ? (
        <Text size="xs" c="dimmed" data-ui-party-filtered="true" style={{ padding: "6px 8px" }}>
          No members match this filter.
        </Text>
      ) : null}
    </Stack>
  );
}

function matchesFilter(row: PartyMemberRow, filter: PartyFilter): boolean {
  switch (filter) {
    case "enabled":
      return isMemberEnabled(row.config);
    case "disabled":
      return !isMemberEnabled(row.config);
    case "offstage":
      return !isOnStage(row.config);
    default:
      return true;
  }
}
