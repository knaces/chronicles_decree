// Profile connection defaults on a connection row (ui-collections-guided.md
// 6.2, Lit `state/connections.ts`). The five roles are `PROFILE_DEFAULT_PATHS`:
//
//   chat       connections.chat_connection             new-chat preselect
//   party      connections.party_response_connection   (one role, two keys)
//   party      connections.party_generation_connection
//   universe   universe_generation.party.connection_id
//   image      image.image_connection
//   image_text image.image_text_connection
//
// One toggle writes ONLY that role's leaves through `PATCH /user` with
// `{config, clear}` (a `0` clears the leaves so the inherited value applies);
// the write is optimistic and rolls back on failure. A role the connection
// cannot fill is never listed, and choosing the current value is a no-op so an
// unset default stays absent instead of being stored as `0`.

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { ActionIcon, Checkbox, Popover, Stack, Text, Tooltip } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { IconStar, IconStarFilled } from "@tabler/icons-react";
import type { Connection } from "../../../api/entities";
import { patchProfile } from "../../channels/profile-config";
import { defaultsTitle } from "./rows";

export type ProfileDefaultRole = "chat" | "party" | "universe" | "image" | "image_text";

export type ProfileDefaultValues = Record<ProfileDefaultRole, number>;

/** Display order of the five roles (popover and tooltips). */
export const PROFILE_DEFAULT_ROLE_ORDER: readonly ProfileDefaultRole[] = [
  "chat",
  "party",
  "universe",
  "image",
  "image_text",
];

export const PROFILE_DEFAULT_LABELS: Record<ProfileDefaultRole, string> = {
  chat: "normal chat",
  party: "party text",
  universe: "universe reaction",
  image: "image",
  image_text: "image text",
};

/** The profile leaves each role owns; party writes both keys or neither. */
export const PROFILE_DEFAULT_PATHS: Record<ProfileDefaultRole, readonly string[]> = {
  chat: ["connections.chat_connection"],
  party: [
    "connections.party_response_connection",
    "connections.party_generation_connection",
  ],
  universe: ["universe_generation.party.connection_id"],
  image: ["image.image_connection"],
  image_text: ["image.image_text_connection"],
};

export interface ProfileDefaultPatch {
  config: Record<string, unknown>;
  clear: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordAt(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function positiveId(value: unknown): number {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? Math.trunc(id) : 0;
}

/** Reads the sparse profile defaults; an absent key stays 0 (unset). */
export function profileConnectionDefaults(config: unknown): ProfileDefaultValues {
  const root = recordAt(config);
  const connections = recordAt(root.connections);
  const image = recordAt(root.image);
  const universe = recordAt(recordAt(root.universe_generation).party);
  return {
    chat: positiveId(connections.chat_connection),
    party:
      positiveId(connections.party_generation_connection) ||
      positiveId(connections.party_response_connection),
    universe: positiveId(universe.connection_id),
    image: positiveId(image.image_connection),
    image_text: positiveId(image.image_text_connection),
  };
}

function isChatCapable(connection: Connection): boolean {
  return connection.type === "chat" || connection.type === "multimodal";
}

function isImageCapable(connection: Connection): boolean {
  if (connection.type === "image") return true;
  return connection.type === "multimodal" && connection.config?.multimodal?.image === true;
}

function isImageTextCapable(connection: Connection): boolean {
  return (
    connection.type === "image_textgen" ||
    connection.type === "chat" ||
    connection.type === "multimodal"
  );
}

/** Roles this connection can fill, in display order. */
export function connectionDefaultRoles(connection: Connection): ProfileDefaultRole[] {
  const roles: ProfileDefaultRole[] = [];
  if (isChatCapable(connection)) roles.push("chat", "party", "universe");
  if (isImageCapable(connection)) roles.push("image");
  if (isImageTextCapable(connection)) roles.push("image_text");
  return roles;
}

/** Subset of roles where this connection is the stored profile default. */
export function assignedDefaultRoles(
  connection: Connection,
  defaults: ProfileDefaultValues,
): ProfileDefaultRole[] {
  return connectionDefaultRoles(connection).filter(
    (role) => defaults[role] === connection.id,
  );
}

function setPath(root: Record<string, unknown>, path: string, value: number): void {
  const parts = path.split(".");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (isRecord(next)) {
      current = next;
    } else {
      const created: Record<string, unknown> = {};
      current[part] = created;
      current = created;
    }
  }
  current[parts[parts.length - 1]] = value;
}

/**
 * Sparse write for one profile default. A positive id writes only that role's
 * owner keys; 0 clears only those keys so the inherited value applies. Other
 * roles never appear in the patch or the clear list.
 */
export function profileDefaultPatch(role: ProfileDefaultRole, id: number): ProfileDefaultPatch {
  const value = positiveId(id);
  const patch: ProfileDefaultPatch = { config: {}, clear: [] };
  for (const path of PROFILE_DEFAULT_PATHS[role]) {
    if (value > 0) setPath(patch.config, path, value);
    else patch.clear.push(path);
  }
  return patch;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "The default could not be saved.";
}

export interface DefaultsPopoverProps {
  connection: Connection;
  /** Memoized profile defaults of the current profile row. */
  defaults: ProfileDefaultValues;
}

/**
 * The row's leading default star plus its five-role popover. One role per
 * toggle, optimistic with a rollback on a failed write; the write result is the
 * profile row, so the caller's `["user"]` query is invalidated on success.
 */
export function DefaultsPopover({ connection, defaults }: DefaultsPopoverProps): ReactElement {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [optimistic, setOptimistic] = useState<Partial<Record<ProfileDefaultRole, number>>>({});
  const [pending, setPending] = useState<ProfileDefaultRole | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Drop an optimistic entry once the refetched profile agrees with it.
  useEffect(() => {
    setOptimistic((current) => {
      let changed = false;
      const next = { ...current };
      for (const [role, value] of Object.entries(current)) {
        if (defaults[role as ProfileDefaultRole] === value) {
          delete next[role as ProfileDefaultRole];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [defaults]);

  const effective: ProfileDefaultValues = { ...defaults, ...optimistic };
  const capable = connectionDefaultRoles(connection);
  const assigned = assignedDefaultRoles(connection, effective);

  const toggle = (role: ProfileDefaultRole, checked: boolean): void => {
    if (pending !== null) return;
    const next = checked ? connection.id : 0;
    const previous = optimistic;
    setError(null);
    setOptimistic({ ...optimistic, [role]: next });
    setPending(role);
    void patchProfile(profileDefaultPatch(role, next))
      .then(() => queryClient.invalidateQueries({ queryKey: ["user"] }))
      .catch((failure: unknown) => {
        setOptimistic(previous);
        setError(messageOf(failure));
      })
      .finally(() => {
        setPending(null);
      });
  };

  return (
    <Popover opened={open} onChange={setOpen} position="bottom-end" withinPortal shadow="md">
      <Popover.Target>
        <Tooltip label={defaultsTitle(assigned.map((role) => PROFILE_DEFAULT_LABELS[role]))}>
          <ActionIcon
            aria-label={`Profile defaults for ${connection.name}`}
            aria-haspopup="dialog"
            aria-expanded={open ? "true" : "false"}
            data-ui-default-star
            data-ui-default-assigned={assigned.length > 0 ? "true" : "false"}
            variant="subtle"
            size="sm"
            color={assigned.length > 0 ? "yellow" : "gray"}
            onClick={() => setOpen((current) => !current)}
          >
            {assigned.length > 0 ? (
              <IconStarFilled size={16} aria-hidden />
            ) : (
              <IconStar size={16} aria-hidden />
            )}
          </ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown data-ui-default-menu>
        <Stack gap={4}>
          <Text size="sm" fw={600} truncate>
            {connection.name}
          </Text>
          <Text size="xs" c="dimmed">
            profile defaults
          </Text>
          {capable.map((role) => (
            <Checkbox
              key={role}
              size="xs"
              label={PROFILE_DEFAULT_LABELS[role]}
              checked={effective[role] === connection.id}
              disabled={pending !== null}
              onChange={(event) => toggle(role, event.currentTarget.checked)}
              data-ui-default-role={role}
            />
          ))}
          {error === null ? null : (
            <Text size="xs" c="red" role="alert" data-ui-default-error>
              {error}
            </Text>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
