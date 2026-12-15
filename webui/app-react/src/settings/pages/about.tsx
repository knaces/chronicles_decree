// About (ui-editor-shell.md 9.2.5, D-170 5.5). Read-only: the host renders the
// action region with `mode: "readonly"`, so this page declares no channels and
// no Save. Version/build comes from the unauthenticated `GET /ui-version`,
// identity from `GET /auth/status`, and the operator rows (`listen`, `port`,
// `auth_mode`, `sqlite`, `spaces`) only for admins: `GET /system` is admin-only,
// so a non-admin must not issue it at all (this fixes the Lit leak where the
// page read `/system`, got a 403, and rendered empty rows).
//
// `buildDiagnostics` is the one client-built bundle (identity + build + client
// context, never a secret). Lit's bundle also folded in client stores (log,
// capture, jobs, context) that have no React equivalent yet; this keeps the
// same shape without inventing a log store. The Debug page reuses it.

import { useState } from "react";
import type { ReactElement } from "react";
import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";

/** `GET /ui-version` (server/src/httpapi/version.go). */
export interface VersionInfo {
  apiVersion?: number;
  version?: string;
}

/** `GET /system` tuning block (defaults/app.json `app.sqlite`). */
export interface SqliteInfo {
  synchronous?: string;
  busy_timeout_ms?: number;
  cache_size_kib?: number;
  temp_store?: string;
  mmap_size_mb?: number;
}

/** `GET /system` profile-space block (defaults/app.json `app.spaces`). */
export interface SpacesInfo {
  idle_minutes?: number;
}

/** The `GET /system` body this page reads (server/src/httpapi/admin_routes.go). */
export interface SystemInfo {
  version?: string;
  auth_mode?: string;
  listen?: string;
  port?: string | number;
  sqlite?: SqliteInfo;
  spaces?: SpacesInfo;
}

/** `GET /auth/status` (server/src/httpapi/auth_routes.go). */
export interface AuthStatus {
  mode?: string;
  setup_required?: boolean;
  authenticated?: boolean;
  autologin?: boolean;
  user?: { username?: string; role?: string; password_set?: boolean } | null;
  risk?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `key=value · key=value`; an absent object reads as an empty string. */
function describeObject(value: unknown): string {
  if (!isRecord(value)) return "";
  return Object.entries(value)
    .map(([key, entry]) => `${key}=${String(entry)}`)
    .join(" · ");
}

export interface DiagnosticsInput {
  uiId: string;
  isAdmin: boolean;
  chatId: string | null;
}

/**
 * One JSON document describing this client and build. Every read is a route the
 * caller may already read; a failure propagates so the caller reports it inline
 * instead of writing a half-empty file.
 */
export async function buildDiagnostics(input: DiagnosticsInput): Promise<string> {
  const app = await apiJSON<VersionInfo>("/ui-version");
  const auth = await apiJSON<AuthStatus>("/auth/status");
  const system = input.isAdmin ? await apiJSON<SystemInfo>("/system") : null;
  const client =
    typeof window === "undefined"
      ? { ui_id: input.uiId, chat_id: input.chatId }
      : {
          ui_id: input.uiId,
          chat_id: input.chatId,
          url: window.location.href,
          user_agent: window.navigator.userAgent,
        };
  return JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      app,
      auth,
      system,
      client,
    },
    null,
    2,
  );
}

function errorText(failure: unknown): string | null {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return null;
}

function AboutRow({
  id,
  label,
  value,
}: {
  id: string;
  label: string;
  value: string;
}): ReactElement {
  return (
    <Group gap="sm" wrap="nowrap" align="baseline" data-ui-about-row={id}>
      <Text size="xs" c="dimmed" w={150} style={{ flex: "none" }}>
        {label}
      </Text>
      <Text size="sm" style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
        {value === "" ? "-" : value}
      </Text>
    </Group>
  );
}

function AboutBody({ ctx }: { ctx: SettingsPageContext }): ReactElement {
  const version = useQuery({
    queryKey: ["ui-version"],
    queryFn: () => apiJSON<VersionInfo>("/ui-version"),
    staleTime: Infinity,
  });
  // A non-admin never issues this request: the route answers 403 for them.
  const system = useQuery({
    queryKey: ["system"],
    queryFn: () => apiJSON<SystemInfo>("/system"),
    enabled: ctx.isAdmin,
    staleTime: Infinity,
  });
  const auth = useQuery({
    queryKey: ["auth", "status"],
    queryFn: () => apiJSON<AuthStatus>("/auth/status"),
    staleTime: Infinity,
  });
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const queryClient = useQueryClient();

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ["ui-version"] });
    if (ctx.isAdmin) void queryClient.invalidateQueries({ queryKey: ["system"] });
    void queryClient.invalidateQueries({ queryKey: ["auth", "status"] });
  };

  const copyDiagnostics = (): void => {
    setCopyError(null);
    setCopied(false);
    void (async () => {
      try {
        const text = await buildDiagnostics({
          uiId: ctx.uiId,
          isAdmin: ctx.isAdmin,
          chatId: ctx.host.chatId,
        });
        const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
        if (!clipboard) {
          setCopyError("The clipboard is unavailable in this browser.");
          return;
        }
        await clipboard.writeText(text);
        setCopied(true);
      } catch (failure) {
        setCopyError(errorText(failure) ?? "The diagnostics could not be copied.");
      }
    })();
  };

  const info = system.data;
  const user = auth.data?.user ?? null;
  const readError = version.error ?? auth.error ?? (ctx.isAdmin ? system.error : null);

  return (
    <Stack gap="xl" data-ui-page="about">
      <Stack gap="xs" data-ui-section="build">
        <Text fw={600} size="sm">
          Build
        </Text>
        <AboutRow
          id="version"
          label="version"
          value={typeof version.data?.version === "string" ? version.data.version : ""}
        />
        <AboutRow
          id="api-version"
          label="API version"
          value={
            typeof version.data?.apiVersion === "number"
              ? String(version.data.apiVersion)
              : ""
          }
        />
        <AboutRow
          id="identity"
          label="signed in as"
          value={user ? `${user.username ?? ""} (${user.role ?? ""})` : ""}
        />
        {ctx.isAdmin && info ? (
          <>
            <AboutRow id="system-auth-mode" label="auth mode" value={info.auth_mode ?? ""} />
            <AboutRow
              id="system-listen"
              label="listening"
              value={`${info.listen ?? "?"}:${String(info.port ?? "?")}`}
            />
            <AboutRow id="system-sqlite" label="sqlite" value={describeObject(info.sqlite)} />
            <AboutRow id="system-spaces" label="spaces" value={describeObject(info.spaces)} />
          </>
        ) : null}
        {readError ? (
          <Alert color="red" variant="light" title="Build information" data-ui-about-error>
            {errorText(readError) ?? "The build information could not be read."}
          </Alert>
        ) : null}
      </Stack>

      <Stack gap="xs" data-ui-section="support">
        <Text fw={600} size="sm">
          Support
        </Text>
        <Text size="xs" c="dimmed">
          One JSON document with the build identity, the account, and the client
          context. Auth headers and secrets are never included.
        </Text>
        <Group gap="sm">
          <Button size="compact-sm" variant="default" data-ui-about-refresh onClick={refresh}>
            Refresh
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            data-ui-about-copy
            onClick={copyDiagnostics}
          >
            Copy diagnostics
          </Button>
          {copied ? (
            <Text size="xs" c="teal" role="status" data-ui-about-copied>
              Copied to the clipboard.
            </Text>
          ) : null}
        </Group>
        {copyError ? (
          <Alert color="red" variant="light" title="Copy" data-ui-about-copy-error>
            {copyError}
          </Alert>
        ) : null}
      </Stack>
    </Stack>
  );
}

export const page: SettingsPageDef = {
  id: "about",
  title: "About",
  render(ctx) {
    return <AboutBody ctx={ctx} />;
  },
};
