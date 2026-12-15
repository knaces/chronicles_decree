// Party rail panel (ui-remaining-surfaces.md 9.1, Phase 2 P5.2a). One surface
// body: header (title, count, filter, refresh, overflow), the roster through
// `RailPanelBody` (the one scroll owner), and a pinned footer whose only action
// is "Add member".
//
// Data: `['chat', id, 'party']` is the only roster source (`party-queries.ts`).
// The body derives its chat from its own instance key (`party@chat:<id>`), so
// the D-17 rebind (`shell/tabs/rebind.ts`) remounts this body with the new chat
// and there is no way to render the previous chat's roster.
//
// The header carries "Party settings" (opens the chat-settings window at
// `tab=party`, D-8/D-5a-12), refresh, filter, and overflow; party-level
// overrides live in that window, never as a second draft in the rail.

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { ActionIcon, Button, Group, Menu, Text } from "@mantine/core";
import { IconAdjustments, IconDots, IconFilter, IconUsers } from "@tabler/icons-react";
import type { PartyMemberRow } from "../../chat/data/wire";
import { parseSurfaceInstance } from "../instances";
import type { SurfaceProps } from "../types";
import { openSurface } from "../open";
import { EmptyStateBlock, ErrorBlock, ContentBlock, SkeletonBlock } from "../../panels/state-blocks";
import { RailPanelBody, RailPanelHeader } from "../../shell/rail";
import { renderMenuItems } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import { useQueryClient } from "@tanstack/react-query";
import { memberName, membersOf, readCachedPartyRow, usePartyRoster, userRowOf } from "./party-queries";
import { rawConfig, usePartyWrites } from "./party-config";
import type { ChatRef } from "./party-queries";
import { PartyRoster } from "./party-roster";
import type { PartyFilter } from "./party-roster";
import { openMemberDialog } from "./party-member-dialog";
import { openAddMemberDialog } from "./member-picker";

const FILTERS: { id: PartyFilter; label: string }[] = [
  { id: "all", label: "All members" },
  { id: "enabled", label: "Enabled" },
  { id: "disabled", label: "Disabled" },
  { id: "offstage", label: "Offstage" },
];

/** The chat id of this body's instance key; `undefined` for a key with none. */
function chatOf(windowKey: string): ChatRef | undefined {
  const parsed = parseSurfaceInstance(windowKey);
  if (!parsed.ok || parsed.instance.kind !== "party") return undefined;
  return parsed.instance.chatId;
}

export default function PartyPanel({ windowKey }: SurfaceProps): ReactElement {
  const chatId = chatOf(windowKey);
  const roster = usePartyRoster(chatId ?? "");
  const writes = usePartyWrites(chatId ?? "");
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<PartyFilter>("all");
  const [ready, setReady] = useState(false);

  const hasFrame = roster.data !== undefined;
  useEffect(() => {
    if (!hasFrame) return undefined;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [hasFrame]);

  if (chatId === undefined) {
    return (
      <div data-ui-surface="party">
        <RailPanelHeader title="Party" icon={<IconUsers size={14} />} />
        <RailPanelBody>
          <EmptyStateBlock
            icon={<IconUsers size={28} />}
            title="No chat selected"
            description="Open a chat to see its party."
          />
        </RailPanelBody>
      </div>
    );
  }

  const view = roster.data;
  const members = view === undefined ? [] : membersOf(view.party);

  const openAdd = (): void => {
    openAddMemberDialog({
      existing: members.map((row) => row.persona),
      add: (persona) => writes.add(persona),
    });
  };

  const openEdit = (row: PartyMemberRow): void => {
    openMemberDialog({
      memberId: row.id,
      name: view === undefined ? `member ${row.id}` : memberName(row, view.names),
      read: () => readCachedPartyRow(queryClient, chatId, row.id),
      write: (config) => {
        // The persona travels with every PUT (the route takes the whole row).
        const fresh = readCachedPartyRow(queryClient, chatId, row.id);
        return writes.put(row.id, { persona: fresh?.persona ?? row.persona, config });
      },
    });
  };

  const removeRow = (row: PartyMemberRow): Promise<void> => writes.remove(row.id);

  const writeRow = (row: PartyMemberRow, config: unknown): Promise<void> =>
    writes.put(row.id, { persona: row.persona, config });

  const pickUserPersona = (persona: number): Promise<void> => {
    // The user row's config is preserved raw: unknown keys and server-owned
    // `state` travel back untouched, only `persona` changes.
    const cached = readCachedPartyRow(queryClient, chatId, 0);
    const user = view === undefined ? undefined : userRowOf(view.party);
    return writes.put(0, { persona, config: rawConfig(cached?.config ?? user?.config) });
  };

  const overflow: MenuAction[] = [
    {
      id: "window",
      label: "Open in window",
      run: () => void openSurface({ kind: "party", chatId }, "window"),
    },
    {
      id: "reset-filter",
      label: "Show all members",
      disabled: filter === "all",
      run: () => setFilter("all"),
    },
  ];

  const filterMenu = (
    <Menu withinPortal position="bottom-end">
      <Menu.Target>
        <ActionIcon
          variant={filter === "all" ? "subtle" : "light"}
          size="sm"
          aria-label="Filter party members"
          data-ui-party-filter={filter}
        >
          <IconFilter size={14} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Filter</Menu.Label>
        {FILTERS.map((entry) => (
          <Menu.Item
            key={entry.id}
            data-ui-party-filter-option={entry.id}
            onClick={() => setFilter(entry.id)}
          >
            {entry.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );

  const overflowMenu = (
    <Menu withinPortal position="bottom-end">
      <Menu.Target>
        <ActionIcon variant="subtle" size="sm" aria-label="Party options" data-ui-party-overflow="true">
          <IconDots size={14} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>{renderMenuItems(overflow, null)}</Menu.Dropdown>
    </Menu>
  );

  // The one entry point into the chat-settings host from the rail: explicit
  // `window` host and `party` tab, because the host is the only opener (D-5a-12).
  const headerActions = (
    <Group gap={2} wrap="nowrap">
      <ActionIcon
        variant="subtle"
        size="sm"
        aria-label="Party settings"
        title="Party settings"
        data-ui-party-settings="true"
        onClick={() =>
          void openSurface({ kind: "chat-settings", chatId, tab: "party" }, "window")
        }
      >
        <IconAdjustments size={14} />
      </ActionIcon>
      {overflowMenu}
    </Group>
  );

  return (
    <div
      data-ui-surface="party"
      data-ui-ready={ready ? "surface" : undefined}
      style={{ minHeight: 0 }}
    >
      {/* Header and footer are sticky inside `RailPanelBody` (the rail's one
          scroll owner), so the rail chrome never scrolls away with the roster. */}
      <div
        data-ui-party-header="true"
        style={{ position: "sticky", top: 0, zIndex: 1, background: "var(--ui-panel)" }}
      >
        <RailPanelHeader
          title="Party"
          icon={<IconUsers size={14} />}
          count={members.length}
          filter={filterMenu}
          onRefresh={() => void roster.refetch()}
          menu={headerActions}
        />
      </div>
      <RailPanelBody>
        {roster.isPending && view === undefined ? (
          <SkeletonBlock variant="rows" label="Loading party" />
        ) : null}
        {roster.isError && view === undefined ? (
          <ErrorBlock
            title="The party could not be loaded"
            message="The roster request failed. Retry, or check the connection."
            retry={() => void roster.refetch()}
          />
        ) : null}
        {view === undefined ? null : (
          <>
            {roster.isError ? (
              <ErrorBlock
                title="The party is out of date"
                message="Showing the last known roster."
                retry={() => void roster.refetch()}
              />
            ) : null}
            {members.length === 0 ? (
              <EmptyStateBlock
                icon={<IconUsers size={28} />}
                title="No party members yet."
                action={
                  <Button size="xs" onClick={openAdd} data-ui-party-add-empty="true">
                    Add member
                  </Button>
                }
              />
            ) : (
              <ContentBlock>
                <PartyRoster
                  view={view}
                  filter={filter}
                  pickUserPersona={pickUserPersona}
                  write={writeRow}
                  remove={removeRow}
                  onEdit={openEdit}
                />
              </ContentBlock>
            )}
          </>
        )}
      </RailPanelBody>
      <div
        data-ui-party-footer="true"
        style={{
          position: "sticky",
          bottom: 0,
          padding: "6px 8px",
          background: "var(--ui-panel)",
          borderTop: "1px solid var(--ui-border)",
        }}
      >
        <Button size="xs" fullWidth onClick={openAdd} data-ui-party-add="true">
          Add member
        </Button>
        {members.length === 0 ? (
          <Text size="xs" c="dimmed" mt={4}>
            Characters come from the profile library.
          </Text>
        ) : null}
      </div>
    </div>
  );
}
