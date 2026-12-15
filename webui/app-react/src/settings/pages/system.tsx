// Server settings (ui-editor-shell.md 9.2.5, D-170 5.1). Admin-only: the tab map
// hides the row and rejects the route for a non-admin. Three draft fields
// (`auth_mode`, `listen`, `port` over `PUT /system`) plus the read-only operator
// summary (`version`, `sqlite`, `spaces`). `PUT /system` answers
// `{restart_required}` only, so the channel re-reads its leaves; this page adds
// the field rules the transport cannot know (port range, non-empty host) and
// trims the host as it is typed, so the server echo matches the draft value and
// a saved surface actually returns to clean.
//
// The restart notice is derived from the draft (`channelStatus("system") ===
// "saved"`), never from page-local state, so a host transfer cannot leave a
// stale banner behind.

import { useEffect } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  Group,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import type { DraftChannel } from "../../editor/draft-controller";
import type { DraftController } from "../../editor/draft-controller";
import { createSystemChannel } from "../channels/system";
import type { SystemSettings } from "../channels/system";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";
import type { SystemInfo } from "./about";

const AUTH_MODES = [
  { value: "single", label: "Single-user autologin" },
  { value: "multi", label: "Multiuser login" },
];

const PORT_MIN = 1;
const PORT_MAX = 65535;

/**
 * The transport channel plus this page's rules: `PUT /system` stores whatever
 * it is given (an empty listen keeps the old value and a 0 port is ignored), so
 * an invalid draft would otherwise "save" with no effect.
 */
function createServerChannel(): DraftChannel<SystemSettings> {
  const channel = createSystemChannel();
  return {
    ...channel,
    async writer(next, token, options) {
      return channel.writer({ ...next, listen: next.listen.trim() }, token, options);
    },
    validate(next) {
      const errors: Record<string, string> = {};
      if (next.auth_mode !== "single" && next.auth_mode !== "multi") {
        errors.auth_mode = "Choose single-user or multiuser.";
      }
      if (next.listen.trim() === "") {
        errors.listen = "Listen host is required.";
      }
      if (
        typeof next.port !== "number" ||
        !Number.isInteger(next.port) ||
        next.port < PORT_MIN ||
        next.port > PORT_MAX
      ) {
        errors.port = `Port must be a whole number between ${PORT_MIN} and ${PORT_MAX}.`;
      }
      return Object.keys(errors).length > 0 ? errors : null;
    },
  };
}

function errorText(failure: unknown): string | null {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return null;
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readString(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

/**
 * The read-only tuning summary the Lit page printed (settings-system.ts): the
 * server owns these defaults; the page only reports them.
 */
function sqliteSummary(info: SystemInfo | undefined): string {
  const sqlite = info?.sqlite;
  const spaces = info?.spaces;
  const cacheKiB = readNumber(sqlite?.cache_size_kib, 8000);
  const cacheMiB = Math.max(1, Math.round(cacheKiB / 1024));
  const mmap = sqlite?.mmap_size_mb;
  const idle = readNumber(spaces?.idle_minutes, 30);
  const reserveMiB = 1024;
  const maxDbs = Math.floor((reserveMiB * 1024) / cacheKiB);
  return [
    `journal WAL · synchronous ${readString(sqlite?.synchronous, "normal")}`,
    `busy timeout ${readNumber(sqlite?.busy_timeout_ms, 5000)} ms`,
    `cache ${cacheMiB} MiB/connection`,
    `temp_store ${readString(sqlite?.temp_store, "memory")}`,
    `mmap ${mmap === undefined ? 16 : mmap < 0 ? "off" : `${mmap} MB`}`,
    `idle profiles ${idle > 0 ? `${idle} min` : "never (reaper off)"}`,
    `a ${reserveMiB} MiB cache reserve fits ~${maxDbs} open DBs`,
  ].join(" · ");
}

function ServerBody({ draft }: { draft: DraftController }): ReactElement {
  const info = useQuery({
    queryKey: ["system"],
    queryFn: () => apiJSON<SystemInfo>("/system"),
    staleTime: Infinity,
  });
  const queryClient = useQueryClient();
  const values = (draft.values.system ?? {}) as Partial<SystemSettings>;
  const errors = draft.fieldErrors.system ?? {};
  const status = draft.channelStatus("system");

  // A save changes which database files and ports the server reports, so the
  // read-only summary follows the draft's own verdict instead of local state.
  useEffect(() => {
    if (status !== "saved") return;
    void queryClient.invalidateQueries({ queryKey: ["system"] });
  }, [status, queryClient]);

  const listen = typeof values.listen === "string" ? values.listen : "";

  return (
    <Stack gap="xl" data-ui-page="system">
      <Stack gap="sm" data-ui-section="system-fields">
        <Select
          label="Auth mode"
          description="Switch to multiuser only after every account has a password."
          data={AUTH_MODES}
          allowDeselect={false}
          value={typeof values.auth_mode === "string" ? values.auth_mode : null}
          error={errors.auth_mode}
          data-ui-system-field="auth_mode"
          onChange={(value) => draft.setValue("system", "auth_mode", value ?? "")}
        />
        <TextInput
          label="Listen host"
          description="127.0.0.1 for local-only, 0.0.0.0 for LAN. Secure remote access with a tunnel or VPN."
          value={listen}
          error={errors.listen}
          data-ui-system-field="listen"
          onChange={(event) =>
            draft.setValue("system", "listen", event.currentTarget.value.trim())
          }
        />
        <NumberInput
          label="Port"
          description="TCP port for the web UI and API. Changing it requires a server restart."
          min={PORT_MIN}
          max={PORT_MAX}
          allowDecimal={false}
          allowNegative={false}
          clampBehavior="strict"
          value={typeof values.port === "number" ? values.port : ""}
          error={errors.port}
          data-ui-system-field="port"
          onChange={(value) => draft.setValue("system", "port", value)}
        />
        {status === "saved" ? (
          <Alert color="yellow" variant="light" title="Restart required" data-ui-system-restart>
            The server settings were saved. Restart the server to apply the listen
            host, port, and auth mode.
          </Alert>
        ) : null}
      </Stack>

      <Stack gap="xs" data-ui-section="system-summary">
        <Text fw={600} size="sm">
          Server
        </Text>
        {info.isError ? (
          <Alert color="red" variant="light" title="Server summary" data-ui-system-summary-error>
            {errorText(info.error) ?? "The server summary could not be read."}
          </Alert>
        ) : (
          <SimpleGrid cols={1} spacing={4}>
            <Group gap="sm" wrap="nowrap" data-ui-system-row="version">
              <Text size="xs" c="dimmed" w={150} style={{ flex: "none" }}>
                version
              </Text>
              <Text size="sm">{readString(info.data?.version, "dev")}</Text>
            </Group>
            <Group gap="sm" wrap="nowrap" align="baseline" data-ui-system-row="sqlite">
              <Text size="xs" c="dimmed" w={150} style={{ flex: "none" }}>
                sqlite
              </Text>
              <Text size="xs">{sqliteSummary(info.data)}</Text>
            </Group>
            <Group gap="sm" wrap="nowrap" align="baseline" data-ui-system-row="spaces">
              <Text size="xs" c="dimmed" w={150} style={{ flex: "none" }}>
                spaces
              </Text>
              <Text size="xs">
                {info.data?.spaces === undefined
                  ? "-"
                  : Object.entries(info.data.spaces)
                      .map(([key, value]) => `${key}=${String(value)}`)
                      .join(" · ")}
              </Text>
            </Group>
          </SimpleGrid>
        )}
        <Text size="xs" c="dimmed">
          Adjust `app.sqlite` and `app.spaces` in the shipped app config (or the
          data-dir override) and restart. The cache is per open database.
        </Text>
      </Stack>
    </Stack>
  );
}

export const page: SettingsPageDef = {
  id: "system",
  title: "Server",
  channels: () => [createServerChannel()],
  render(_ctx: SettingsPageContext, draft: DraftController) {
    return <ServerBody draft={draft} />;
  },
};
