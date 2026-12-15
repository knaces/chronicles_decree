// Connection roles (ui-editor-shell.md 9.2.5, D-170 5.1; renamed from the old
// "Generation -> Defaults" tab). The five profile connection defaults, one
// `roles` config channel over the leaves the Lit pane owns
// (`webui/app/src/state/connections.ts` `PROFILE_DEFAULT_PATHS`):
//
//   connections.chat_connection                new-chat preselect
//   connections.party_response_connection      party text (one picker, two keys)
//   connections.party_generation_connection
//   universe_generation.party.connection_id    universe reaction override
//   image.image_connection                     image generation
//   image.image_text_connection                image description writer
//
// `chat_connection` is read by the client preselect (`state/last-connection.ts`)
// and the party pair by `chat.connectionDefaults` (`party_settings.go`); the
// image pair is the profile image layer (`image_settings.go`). `0`/absent means
// "no default", so choosing it clears that role's leaves instead of writing a
// zero: `clear` runs on the same PATCH, and the role falls back to its inherited
// value. The party picker writes both keys in one handler because the two are a
// single user-facing role; a write that touched one and not the other would
// desynchronize response and generation.
//
// Labels, zero labels, and hints come from `settings-defaults.ts` (the parity
// source): the zero label names what happens when the role is unset.

import type { ReactElement } from "react";
import { Select, Stack, Text } from "@mantine/core";
import type { DraftChannel, DraftController } from "../../editor/draft-controller";
import { ErrorBlock } from "../../panels/state-blocks";
import { createConfigChannel, readConfigPath } from "../channels/profile-config";
import { useConnections } from "../page-kit";
import type { ConnectionRow, SettingsPageDef } from "../page-kit";

/** The six profile leaves this page owns (A-18). */
export const ROLE_PATHS = [
  "connections.chat_connection",
  "connections.party_response_connection",
  "connections.party_generation_connection",
  "universe_generation.party.connection_id",
  "image.image_connection",
  "image.image_text_connection",
] as const;

const PARTY_PATHS = [
  "connections.party_response_connection",
  "connections.party_generation_connection",
] as const;

type RoleId = "chat" | "party" | "universe" | "image" | "image_text";
type RoleNeed = "chat" | "image" | "image_text";

interface RoleSpec {
  id: RoleId;
  label: string;
  /** What happens when the role is unset (the zero label / hint). */
  zeroLabel: string;
  help: string;
  need: RoleNeed;
  read(value: unknown): number;
  write(draft: DraftController, connectionId: number): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Stored ids are positive integers; anything else reads as "unset" (0). */
function idOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : 0;
}

/**
 * Capability filter, mirrored from `state/connections.ts`
 * (`isChatCapable`/`isImageCapable`/`isImageTextCapable`): a chat role needs a
 * chat or multimodal connection, an image role needs an image connection (or a
 * multimodal one flagged for images), and an image-text role needs a text
 * generator.
 */
function canServe(connection: ConnectionRow, need: RoleNeed): boolean {
  const type = typeof connection.type === "string" ? connection.type : "";
  if (need === "image") {
    if (type === "image") return true;
    const config = connection.config;
    return (
      type === "multimodal" &&
      isRecord(config) &&
      isRecord(config.multimodal) &&
      config.multimodal.image === true
    );
  }
  if (need === "image_text") {
    return type === "image_textgen" || type === "chat" || type === "multimodal";
  }
  return type === "chat" || type === "multimodal";
}

const ROLES: readonly RoleSpec[] = [
  {
    id: "chat",
    label: "normal chat",
    zeroLabel: "no default (choose per chat)",
    help: "Preselected connection for new chats and their main universe replies. Each chat can switch it later.",
    need: "chat",
    read: (value) => idOf(isRecord(value) ? value.chat_connection : undefined),
    write: (draft, connectionId) => draft.setValue("roles", "chat_connection", connectionId),
  },
  {
    id: "party",
    label: "party text",
    zeroLabel: "chat connection",
    help: "Connection for party replies. One connection covers single and grouped calls; unset uses the chat connection.",
    need: "chat",
    read: (value) => {
      const record = isRecord(value) ? value : {};
      // Generation wins over response, the same precedence the profile read uses.
      return idOf(record.party_generation_connection) || idOf(record.party_response_connection);
    },
    write: (draft, connectionId) => {
      // One role, two stored keys: write both or neither.
      draft.setValue("roles", "party_response_connection", connectionId);
      draft.setValue("roles", "party_generation_connection", connectionId);
    },
  },
  {
    id: "universe",
    label: "universe reaction",
    zeroLabel: "inherit chat connection",
    help: "Optional override for universe reaction calls; unset inherits the chat connection, which keeps the prompt cache warm.",
    need: "chat",
    read: (value) => idOf(readConfigPath(value, "party.connection_id")),
    write: (draft, connectionId) =>
      draft.setValue("roles", "party.connection_id", connectionId),
  },
  {
    id: "image",
    label: "image",
    zeroLabel: "none (disabled)",
    help: "Image-capable connection for /image requests and regex image commands; unset disables images.",
    need: "image",
    read: (value) => idOf(isRecord(value) ? value.image_connection : undefined),
    write: (draft, connectionId) => draft.setValue("roles", "image_connection", connectionId),
  },
  {
    id: "image_text",
    label: "image text",
    zeroLabel: "chat/universe connection",
    help: "Connection that writes the image description; unset uses the chat or universe connection.",
    need: "image_text",
    read: (value) => idOf(isRecord(value) ? value.image_text_connection : undefined),
    write: (draft, connectionId) =>
      draft.setValue("roles", "image_text_connection", connectionId),
  },
];

/**
 * A `0` pick means "no default": drop the role's leaves instead of storing a
 * zero, so the inherited value applies and the profile stays sparse.
 */
function clearedRoles(next: Record<string, unknown>): readonly string[] {
  const cleared: string[] = [];
  if (next.chat_connection === 0) cleared.push("connections.chat_connection");
  if (next.party_response_connection === 0 || next.party_generation_connection === 0) {
    cleared.push(...PARTY_PATHS);
  }
  if (readConfigPath(next, "party.connection_id") === 0) {
    cleared.push("universe_generation.party.connection_id");
  }
  if (next.image_connection === 0) cleared.push("image.image_connection");
  if (next.image_text_connection === 0) cleared.push("image.image_text_connection");
  return cleared;
}

export const page: SettingsPageDef = {
  id: "connection-roles",
  title: "Connection roles",
  channels: (): DraftChannel<unknown>[] => [
    createConfigChannel({
      id: "roles",
      paths: ROLE_PATHS,
      clear: clearedRoles,
      validate(next) {
        const errors: Record<string, string> = {};
        for (const path of [
          "chat_connection",
          "party_response_connection",
          "party_generation_connection",
          "party.connection_id",
          "image_connection",
          "image_text_connection",
        ]) {
          const value = readConfigPath(next, path);
          if (value === undefined) continue;
          if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
            errors[path] = "Choose a connection or no default.";
          }
        }
        return Object.keys(errors).length > 0 ? errors : null;
      },
    }),
  ],
  render(_ctx, draft: DraftController): ReactElement {
    const loadError = draft.loadError;
    if (loadError !== null) {
      return (
        <ErrorBlock
          title="Connection roles unavailable"
          message={loadError.message}
          retry={() => {
            void draft.reload(loadError.channelId);
          }}
        />
      );
    }
    return <RolesForm draft={draft} />;
  },
};

function RolesForm({ draft }: { draft: DraftController }): ReactElement {
  const connections = useConnections();
  if (connections.isError) {
    return (
      <ErrorBlock
        title="Connections unavailable"
        message={
          connections.error instanceof Error && connections.error.message !== ""
            ? connections.error.message
            : "The connection list could not be read."
        }
        retry={() => {
          void connections.refetch();
        }}
      />
    );
  }
  if (connections.data === undefined) {
    return (
      <Text size="sm" c="dimmed" data-ui-page="connection-roles">
        Loading connections...
      </Text>
    );
  }

  const rows = connections.data;
  const value = draft.values.roles;

  return (
    <Stack gap="md" data-ui-page="connection-roles">
      <div>
        <Text fw={600} size="sm">
          Connection defaults
        </Text>
        <Text size="xs" c="dimmed">
          Normal chat preselects the connection for new chats; the other roles are fallbacks used
          when a chat or scenario does not choose its own connection.
        </Text>
      </div>
      <Stack gap="sm">
        {ROLES.map((role) => {
          const current = role.read(value);
          const options = rows
            .filter((connection) => canServe(connection, role.need))
            .map((connection) => ({ value: String(connection.id), label: connection.name }));
          return (
            <div key={role.id} data-ui-role-picker={role.id}>
              <Select
                label={role.label}
                description={role.help}
                placeholder={role.zeroLabel}
                data={[{ value: "0", label: role.zeroLabel }, ...options]}
                value={String(current)}
                allowDeselect={false}
                searchable
                nothingFoundMessage="No matching connection"
                onChange={(next) => {
                  if (next === null) return;
                  const parsed = Number.parseInt(next, 10);
                  if (!Number.isFinite(parsed) || parsed < 0) return;
                  role.write(draft, parsed);
                }}
              />
            </div>
          );
        })}
      </Stack>
    </Stack>
  );
}
