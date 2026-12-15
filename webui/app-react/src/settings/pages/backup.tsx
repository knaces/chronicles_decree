// Backup (ui-editor-shell.md 9.2.5, 5.1; admin, `saveModel: "command"`). No
// channels and no Save: the host renders the footer with `mode: "command"`.
// List (`GET /system/backups`), staged restore (`GET /system/backups/pending`),
// create (`POST /system/backups`), details on demand (`GET
// /system/backups/{name}`), download (an anchor to the download route), restore
// (`POST /system/backups/{name}/restore`, 202 + a pending marker the next start
// applies), and delete (`DELETE /system/backups/{name}`).
//
// Every command is disabled while its own request is in flight (E-13: one
// command, one write) and a failure stays inline; nothing here is a draft.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  Stack,
  Text,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { confirm } from "../../shell/dialogs";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";

interface BackupSummary {
  name: string;
  created_at: string;
  files: number;
}

interface BackupManifest {
  format?: string;
  version?: number;
  created_at?: string;
  files?: string[];
}

interface PendingRestore {
  source?: string;
  staged?: string;
  created_at?: string;
}

const LIST_KEY = ["system", "backups"] as const;
const PENDING_KEY = ["system", "backups", "pending"] as const;

function errorText(failure: unknown): string | null {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatWhen(value: string | undefined): string {
  if (value === undefined || value === "") return "unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function readBackups(body: unknown): BackupSummary[] {
  if (!isRecord(body) || !Array.isArray(body.backups)) return [];
  return body.backups.filter(isRecord).map((row) => ({
    name: typeof row.name === "string" ? row.name : "",
    created_at: typeof row.created_at === "string" ? row.created_at : "",
    files: typeof row.files === "number" ? row.files : 0,
  }));
}

function readPending(body: unknown): PendingRestore | null {
  if (!isRecord(body) || body.staged !== true) return null;
  return isRecord(body.pending) ? (body.pending as PendingRestore) : null;
}

function BackupBody(): ReactElement {
  const list = useQuery({
    queryKey: LIST_KEY,
    queryFn: async () => readBackups(await apiJSON<unknown>("/system/backups")),
  });
  const pending = useQuery({
    queryKey: PENDING_KEY,
    queryFn: async () => readPending(await apiJSON<unknown>("/system/backups/pending")),
  });

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [manifests, setManifests] = useState<Record<string, BackupManifest>>({});

  const refresh = async (): Promise<void> => {
    await Promise.all([list.refetch(), pending.refetch()]);
  };

  const create = (): void => {
    if (busy !== null) return;
    setBusy("create");
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        const created = await apiJSON<BackupSummary>("/system/backups", { method: "POST" });
        setNotice(`Backup ${created.name} created.`);
        await refresh();
      } catch (failure) {
        setError(errorText(failure) ?? "The backup could not be created.");
      } finally {
        setBusy(null);
      }
    })();
  };

  const loadDetails = (name: string): void => {
    if (busy !== null) return;
    setBusy(`details:${name}`);
    setError(null);
    void (async () => {
      try {
        const body = await apiJSON<{ manifest?: unknown }>(
          `/system/backups/${encodeURIComponent(name)}`,
        );
        const manifest = isRecord(body.manifest) ? (body.manifest as BackupManifest) : {};
        setManifests((current) => ({ ...current, [name]: manifest }));
      } catch (failure) {
        setError(errorText(failure) ?? "The backup details could not be read.");
      } finally {
        setBusy(null);
      }
    })();
  };

  const toggleDetails = (name: string): void => {
    if (open === name) {
      setOpen(null);
      return;
    }
    setOpen(name);
    if (manifests[name] === undefined) loadDetails(name);
  };

  const restore = (backup: BackupSummary): void => {
    if (busy !== null) return;
    confirm({
      title: "Stage this backup for restore?",
      destructive: true,
      confirmLabel: "Stage restore",
      body: `The live data stays unchanged until the server restarts. On the next start, "${backup.name}" replaces the databases, users, and the shared folder. Download a current backup first if you are unsure.`,
      onConfirm: () => {
        setBusy(`restore:${backup.name}`);
        setError(null);
        setNotice(null);
        void (async () => {
          try {
            await apiJSON<unknown>(
              `/system/backups/${encodeURIComponent(backup.name)}/restore`,
              { method: "POST" },
            );
            setNotice("Restore staged. Restart the server to apply it.");
            await refresh();
          } catch (failure) {
            setError(errorText(failure) ?? "The restore could not be staged.");
          } finally {
            setBusy(null);
          }
        })();
      },
    });
  };

  const remove = (backup: BackupSummary): void => {
    if (busy !== null) return;
    confirm({
      title: "Delete this backup?",
      destructive: true,
      confirmLabel: "Delete",
      requireText: backup.name,
      body: `"${backup.name}" (${backup.files} file${backup.files === 1 ? "" : "s"}, ${formatWhen(
        backup.created_at,
      )}) is removed from the backup folder. The live data is not touched.`,
      onConfirm: () => {
        setBusy(`delete:${backup.name}`);
        setError(null);
        setNotice(null);
        void (async () => {
          try {
            await apiJSON<unknown>(`/system/backups/${encodeURIComponent(backup.name)}`, {
              method: "DELETE",
            });
            if (open === backup.name) setOpen(null);
            setNotice("Backup deleted.");
            await refresh();
          } catch (failure) {
            setError(errorText(failure) ?? "The backup could not be deleted.");
          } finally {
            setBusy(null);
          }
        })();
      },
    });
  };

  const backups = list.data ?? [];
  const staged = pending.data ?? null;

  return (
    <Stack gap="md" data-ui-page="backup">
      <Text size="xs" c="dimmed">
        Backups live in the data directory's backups folder. A backup copies every
        system, profile, and chat database plus secrets, universes, images, and the
        shared folder. A restore is staged and applied on the next start.
      </Text>

      {staged ? (
        <Alert color="yellow" variant="light" title="Restore staged" data-ui-backup-pending>
          {`${staged.source ?? staged.staged ?? "backup"} (${formatWhen(
            staged.created_at,
          )}). Restart the server to apply it; until then the live data is unchanged.`}
        </Alert>
      ) : null}

      <Group gap="sm">
        <Button
          size="compact-sm"
          variant="default"
          loading={busy === "create"}
          disabled={busy !== null}
          data-ui-backup-create
          onClick={create}
        >
          Create backup
        </Button>
        <Button
          size="compact-sm"
          variant="default"
          disabled={busy !== null}
          data-ui-backup-refresh
          onClick={() => {
            void refresh();
          }}
        >
          Refresh
        </Button>
      </Group>

      {notice ? (
        <Text size="xs" c="teal" role="status" data-ui-backup-notice>
          {notice}
        </Text>
      ) : null}
      {error ? (
        <Alert color="red" variant="light" title="Backup" data-ui-backup-error>
          {error}
        </Alert>
      ) : null}
      {list.isError || pending.isError ? (
        <Alert color="red" variant="light" title="Backups unavailable" data-ui-backup-list-error>
          {errorText(list.error ?? pending.error) ?? "The backup list could not be read."}
        </Alert>
      ) : null}

      {list.isPending ? (
        <Text size="xs" c="dimmed">
          Loading backups...
        </Text>
      ) : backups.length === 0 ? (
        <Text size="xs" c="dimmed" data-ui-backup-empty>
          No backups yet.
        </Text>
      ) : (
        <Stack gap="xs">
          {backups.map((backup) => {
            const manifest = manifests[backup.name];
            return (
              <Card key={backup.name} withBorder padding="sm" data-ui-backup={backup.name}>
                <Stack gap={6}>
                  <Group gap="sm" wrap="nowrap">
                    <Text size="sm" style={{ fontFamily: "var(--mantine-font-family-monospace)" }}>
                      {backup.name}
                    </Text>
                    <Badge size="xs" variant="light">
                      {backup.files} file{backup.files === 1 ? "" : "s"}
                    </Badge>
                    <Text size="xs" c="dimmed">
                      {formatWhen(backup.created_at)}
                    </Text>
                  </Group>
                  <Group gap="xs">
                    <a
                      href={`/system/backups/${encodeURIComponent(backup.name)}/download`}
                      download
                      data-ui-backup-download={backup.name}
                    >
                      Download
                    </a>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      disabled={busy !== null}
                      loading={busy === `details:${backup.name}`}
                      data-ui-backup-details={backup.name}
                      onClick={() => toggleDetails(backup.name)}
                    >
                      {open === backup.name ? "Hide details" : "Details"}
                    </Button>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      disabled={busy !== null}
                      loading={busy === `restore:${backup.name}`}
                      data-ui-backup-restore={backup.name}
                      onClick={() => restore(backup)}
                    >
                      Restore
                    </Button>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="red"
                      disabled={busy !== null}
                      loading={busy === `delete:${backup.name}`}
                      data-ui-backup-delete={backup.name}
                      onClick={() => remove(backup)}
                    >
                      Delete
                    </Button>
                  </Group>
                  {open === backup.name && manifest ? (
                    <Code
                      block
                      data-ui-backup-manifest={backup.name}
                      style={{ maxHeight: 180, overflow: "auto" }}
                    >
                      {(manifest.files ?? []).join("\n")}
                    </Code>
                  ) : null}
                </Stack>
              </Card>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}

export const page: SettingsPageDef = {
  id: "backup",
  title: "Backup",
  render(_ctx: SettingsPageContext) {
    return <BackupBody />;
  },
};
