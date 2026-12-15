// Shared folders (ui-editor-shell.md 9.2.5, 5.4; `saveModel: "command"`). No
// channels and no Save. The profile folder belongs to everyone; the public folder
// is a section-level admin gate (5.4), so a non-admin never renders it and never
// issues its request. Commands: upload (`POST /shared[/private]?name=`), download
// (an anchor to the same GET the server serves), delete (confirm by name), import
// one shared file, and import a local `.json` bundle or `.tar.zst` archive with
// the `skip|overwrite|copy` mode.
//
// Route correction against the Lit flow: the JSON bundle import is
// `POST /import?mode=` while a tar.zst archive is `POST /import/bundle?mode=`
// with a raw `application/zstd` body (server/src/httpapi/share_routes.go,
// bundle_routes.go). The archive is uploaded through `apiUpload`, so it gets the
// same 401 refresh/retry as every other write.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  Button,
  Card,
  FileButton,
  Group,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJSON, apiUpload } from "../../api/http";
import { confirm } from "../../shell/dialogs";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";

type ImportMode = "skip" | "overwrite" | "copy";

const IMPORT_MODES: ReadonlyArray<{ value: ImportMode; label: string }> = [
  { value: "skip", label: "Skip duplicates" },
  { value: "overwrite", label: "Overwrite" },
  { value: "copy", label: "Copy (rename the import)" },
];

interface SharedFile {
  name: string;
  size: number;
  modified: number;
}

interface ArchiveImportReport {
  items?: Array<{ name?: string; action?: string }>;
  added?: number;
  overwritten?: number;
  renamed?: number;
  skipped?: number;
  duplicates?: number;
  updated?: number;
}

interface BundleImportResult {
  imported?: number;
  skipped?: number;
  renamed?: number;
  duplicates?: number;
  updated?: number;
}

interface FolderScope {
  key: "profile" | "public";
  title: string;
  description: string;
  /** Listing + upload collection (`GET`/`POST /shared[/private]`). */
  listPath: "/shared" | "/shared/private";
  /** One file (`GET`/`DELETE /shared[/private]/{name}`). */
  fileUrl(name: string): string;
}

const PROFILE_SCOPE: FolderScope = {
  key: "profile",
  title: "Profile shared folder",
  description:
    "Private to this profile: JSON bundles, .tar.zst archives, and small .md/.txt notes. Never listed by another account.",
  listPath: "/shared/private",
  fileUrl: (name) => `/shared/private/${encodeURIComponent(name)}`,
};

const PUBLIC_SCOPE: FolderScope = {
  key: "public",
  title: "Public shared folder",
  description:
    "JSON bundles, .tar.zst archives, and small .md/.txt notes visible to every profile.",
  listPath: "/shared",
  fileUrl: (name) => `/shared/${encodeURIComponent(name)}`,
};

function errorText(failure: unknown): string | null {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFiles(body: unknown): SharedFile[] {
  if (!isRecord(body) || !Array.isArray(body.files)) return [];
  return body.files.filter(isRecord).map((row) => ({
    name: typeof row.name === "string" ? row.name : "",
    size: typeof row.size === "number" ? row.size : 0,
    modified: typeof row.modified === "number" ? row.modified : 0,
  }));
}

function count(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function archiveSummary(report: ArchiveImportReport): string {
  const installed =
    count(report.added) + count(report.overwritten) + count(report.renamed) + count(report.updated);
  const renamed = (report.items ?? [])
    .filter((item) => item.action === "renamed")
    .map((item) => item.name ?? "")
    .filter((name) => name !== "");
  const suffix = renamed.length > 0 ? ` (renamed: ${renamed.join(", ")})` : "";
  const extras = [
    count(report.duplicates) > 0 ? `duplicates ${count(report.duplicates)}` : "",
    count(report.updated) > 0 ? `updated ${count(report.updated)}` : "",
  ].filter((part) => part !== "");
  return `Imported ${installed}${
    extras.length > 0 ? `, ${extras.join(", ")}` : ""
  }, skipped ${count(report.skipped)}${suffix}.`;
}

function bundleSummary(result: BundleImportResult): string {
  const extras = [
    count(result.duplicates) > 0 ? `duplicates ${count(result.duplicates)}` : "",
    count(result.updated) > 0 ? `updated ${count(result.updated)}` : "",
  ].filter((part) => part !== "");
  return `Imported ${count(result.imported)}${
    extras.length > 0 ? `, ${extras.join(", ")}` : ""
  }, skipped ${count(result.skipped)}.`;
}

function isArchive(name: string): boolean {
  return name.toLowerCase().endsWith(".zst");
}

async function importArchive(blob: Blob, mode: ImportMode): Promise<string> {
  return archiveSummary(
    await apiUpload<ArchiveImportReport>(`/import/bundle?mode=${mode}`, blob, {
      contentType: "application/zstd",
    }),
  );
}

/** Imports a bundle the server already holds in one of the shared folders. */
async function importSharedFile(
  scope: FolderScope,
  file: SharedFile,
  mode: ImportMode,
): Promise<string> {
  if (isArchive(file.name)) {
    const res = await fetch(scope.fileUrl(file.name), { credentials: "same-origin" });
    if (!res.ok) throw new Error(`The archive download failed (${res.status}).`);
    return importArchive(await res.blob(), mode);
  }
  // A JSON bundle is plain JSON, so it rides the transport (refresh + retry).
  const bundle = await apiJSON<unknown>(scope.fileUrl(file.name));
  return bundleSummary(
    await apiJSON<BundleImportResult>(`/import?mode=${mode}`, { method: "POST", body: bundle }),
  );
}

async function importLocalFile(file: File, mode: ImportMode): Promise<string> {
  if (isArchive(file.name)) return importArchive(file, mode);
  let bundle: unknown;
  try {
    bundle = JSON.parse(await file.text()) as unknown;
  } catch {
    throw new Error("That file is not a JSON bundle.");
  }
  return bundleSummary(
    await apiJSON<BundleImportResult>(`/import?mode=${mode}`, { method: "POST", body: bundle }),
  );
}

interface Outcome {
  tone: "ok" | "error";
  message: string;
}

function FolderSection({
  scope,
  mode,
  onOutcome,
}: {
  scope: FolderScope;
  mode: ImportMode;
  onOutcome(outcome: Outcome): void;
}): ReactElement {
  const queryClient = useQueryClient();
  const files = useQuery({
    queryKey: ["shared", scope.key],
    queryFn: async () => readFiles(await apiJSON<unknown>(scope.listPath)),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["shared", scope.key] });
  };

  const upload = (file: File | null): void => {
    if (file === null || busy !== null) return;
    setBusy("upload");
    setError(null);
    void (async () => {
      try {
        await apiUpload<{ name: string }>(
          `${scope.listPath}?name=${encodeURIComponent(file.name)}`,
          file,
        );
        onOutcome({ tone: "ok", message: `Uploaded ${file.name}.` });
        await reload();
      } catch (failure) {
        setError(errorText(failure) ?? "The upload failed.");
      } finally {
        setBusy(null);
      }
    })();
  };

  const importFile = (file: SharedFile): void => {
    if (busy !== null) return;
    setBusy(`import:${file.name}`);
    setError(null);
    void (async () => {
      try {
        onOutcome({ tone: "ok", message: await importSharedFile(scope, file, mode) });
      } catch (failure) {
        onOutcome({
          tone: "error",
          message: errorText(failure) ?? "The file could not be imported.",
        });
      } finally {
        setBusy(null);
      }
    })();
  };

  const remove = (file: SharedFile): void => {
    if (busy !== null) return;
    confirm({
      title: "Delete shared file",
      destructive: true,
      confirmLabel: "Delete",
      body: `Delete "${file.name}" from the ${scope.title.toLowerCase()}?`,
      onConfirm: () => {
        setBusy(`delete:${file.name}`);
        setError(null);
        void (async () => {
          try {
            await apiJSON<unknown>(scope.fileUrl(file.name), { method: "DELETE" });
            onOutcome({ tone: "ok", message: `Deleted ${file.name}.` });
            await reload();
          } catch (failure) {
            setError(errorText(failure) ?? "The file could not be deleted.");
          } finally {
            setBusy(null);
          }
        })();
      },
    });
  };

  const rows = files.data ?? [];

  return (
    <Stack gap="sm" data-ui-section={`shared-${scope.key}`}>
      <div>
        <Text fw={600} size="sm">
          {scope.title}
        </Text>
        <Text size="xs" c="dimmed">
          {scope.description}
        </Text>
      </div>
      <Group gap="sm">
        <FileButton accept=".json,.md,.txt,.zst" onChange={upload}>
          {(props) => (
            <Button
              {...props}
              size="compact-sm"
              variant="default"
              disabled={busy !== null}
              data-ui-shared-upload={scope.key}
            >
              Upload
            </Button>
          )}
        </FileButton>
        <Button
          size="compact-sm"
          variant="default"
          disabled={busy !== null || files.isFetching}
          data-ui-shared-refresh={scope.key}
          onClick={() => {
            void files.refetch();
          }}
        >
          Refresh
        </Button>
      </Group>
      {files.isPending ? (
        <Text size="xs" c="dimmed">
          Loading files...
        </Text>
      ) : files.isError ? (
        <Alert color="red" variant="light" title={scope.title} data-ui-shared-list-error={scope.key}>
          {errorText(files.error) ?? "The folder could not be listed."}
        </Alert>
      ) : rows.length === 0 ? (
        <Text size="xs" c="dimmed" data-ui-shared-empty={scope.key}>
          No files.
        </Text>
      ) : (
        <Card withBorder padding="sm">
          <Stack gap={6}>
            {rows.map((file) => (
              <Group key={file.name} gap="sm" wrap="nowrap" data-ui-shared-file={file.name}>
                <a href={scope.fileUrl(file.name)} download={file.name} style={{ minWidth: 0 }}>
                  {file.name}
                </a>
                <Text size="xs" c="dimmed">
                  {Math.max(1, Math.ceil(file.size / 1024))} KB
                </Text>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  disabled={busy !== null}
                  loading={busy === `import:${file.name}`}
                  data-ui-shared-import={file.name}
                  onClick={() => importFile(file)}
                >
                  Import
                </Button>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color="red"
                  disabled={busy !== null}
                  loading={busy === `delete:${file.name}`}
                  data-ui-shared-delete={file.name}
                  onClick={() => remove(file)}
                >
                  Delete
                </Button>
              </Group>
            ))}
          </Stack>
        </Card>
      )}
      {error ? (
        <Alert color="red" variant="light" title={scope.title} data-ui-shared-error={scope.key}>
          {error}
        </Alert>
      ) : null}
    </Stack>
  );
}

function SharedBody({ isAdmin }: { isAdmin: boolean }): ReactElement {
  const [mode, setMode] = useState<ImportMode>("skip");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const importLocal = (file: File | null): void => {
    if (file === null || busy) return;
    setBusy(true);
    setError(null);
    setOutcome(null);
    void (async () => {
      try {
        setOutcome({ tone: "ok", message: await importLocalFile(file, mode) });
      } catch (failure) {
        setError(errorText(failure) ?? "The file could not be imported.");
      } finally {
        setBusy(false);
      }
    })();
  };

  const report = (next: Outcome): void => {
    setError(next.tone === "error" ? next.message : null);
    setOutcome(next.tone === "ok" ? next : null);
  };

  return (
    <Stack gap="xl" data-ui-page="shared">
      <Stack gap="sm" data-ui-section="import">
        <div>
          <Text fw={600} size="sm">
            Import
          </Text>
          <Text size="xs" c="dimmed">
            A local JSON bundle or .tar.zst archive. The mode decides what happens
            to a name that already exists.
          </Text>
        </div>
        <Group gap="sm" align="end">
          <Select
            label="Import mode"
            data={IMPORT_MODES}
            allowDeselect={false}
            value={mode}
            w={220}
            disabled={busy}
            data-ui-shared-mode
            onChange={(value) => setMode((value as ImportMode | null) ?? "skip")}
          />
          <FileButton accept=".json,.zst,.tar.zst" onChange={importLocal}>
            {(props) => (
              <Button
                {...props}
                size="compact-sm"
                variant="default"
                loading={busy}
                disabled={busy}
                data-ui-shared-import-local
              >
                Import local file
              </Button>
            )}
          </FileButton>
        </Group>
        {outcome ? (
          <Text size="xs" c="teal" role="status" data-ui-shared-outcome>
            {outcome.message}
          </Text>
        ) : null}
        {error ? (
          <Alert color="red" variant="light" title="Import" data-ui-shared-import-error>
            {error}
          </Alert>
        ) : null}
      </Stack>

      <FolderSection scope={PROFILE_SCOPE} mode={mode} onOutcome={report} />
      {isAdmin ? <FolderSection scope={PUBLIC_SCOPE} mode={mode} onOutcome={report} /> : null}
    </Stack>
  );
}

export const page: SettingsPageDef = {
  id: "shared",
  title: "Shared folders",
  render(ctx: SettingsPageContext) {
    return <SharedBody isAdmin={ctx.isAdmin} />;
  },
};
