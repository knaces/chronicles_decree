// Debug (ui-editor-shell.md 9.2.5, D-170 5.1). The three toggles are a draft
// channel now (`debug.*` leaves over `PATCH /user`), where the Lit UI wrote them
// immediately. Every command stays immediate: clear stored payloads, preview the
// next payload, check one connection, download the diagnostics bundle.
//
// The chat-scoped commands (`DELETE /chats/{id}/payloads`,
// `POST /chats/{id}/payload`) render disabled with an inline reason when no chat
// is open, and the connection check uses a connection picker of its own: the
// active chat's connection is not the only one an operator may need to probe.
// An unset toggle stays unset (A-18): the control shows off and only an explicit
// flip writes a boolean, so this page never invents the shipped default.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  Button,
  Code,
  Group,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
} from "@mantine/core";
import { apiJSON } from "../../api/http";
import type { DraftController } from "../../editor/draft-controller";
import { createConfigChannel } from "../channels/profile-config";
import { useConnections } from "../page-kit";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";
import { buildDiagnostics } from "./about";

/** The `debug` leaves this page owns; every one is a verified JSON tag. */
const DEBUG_PATHS = [
  "debug.show_payload_before_send",
  "debug.store_payload",
  "debug.connection_checks",
] as const;

type DebugField = "show_payload_before_send" | "store_payload" | "connection_checks";

/** `GET /connections/{id}/health` (server/src/api/models.go `HealthResult`). */
interface HealthResult {
  ok?: boolean;
  reachable?: boolean;
  status?: number;
  latency_ms?: number;
  models?: number;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(failure: unknown): string | null {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return null;
}

const TOGGLES: ReadonlyArray<{ field: DebugField; label: string; help: string }> = [
  {
    field: "show_payload_before_send",
    label: "Show full payload before submission",
    help: "Each send opens an approximate preview (scroll blocks, provider messages, final JSON body) built before the turn is committed. Cancel returns the text to the prompt bar.",
  },
  {
    field: "store_payload",
    label: "Store exact request payload with generated turns",
    help: "Opt-in. Stores the provider body (not auth headers) on each turn, up to 1 MiB, so the turn details Payload tab can show the real bytes.",
  },
  {
    field: "connection_checks",
    label: "Continuous connection checks",
    help: "Keeps the chat session alive (~60s) and checks the app (~30s) and provider (~5min) so network problems show up in the status bar.",
  },
];

function PayloadSection({
  draft,
  chatId,
}: {
  draft: DraftController;
  chatId: string | null;
}): ReactElement {
  const cfg = isRecord(draft.values.debug) ? draft.values.debug : {};
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<unknown>(null);
  const [busy, setBusy] = useState<"clear" | "preview" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const chatScoped = chatId !== null;

  const clear = (): void => {
    if (!chatScoped || busy !== null) return;
    setBusy("clear");
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        const result = await apiJSON<{ cleared?: number }>(`/chats/${chatId}/payloads`, {
          method: "DELETE",
        });
        const cleared = typeof result.cleared === "number" ? result.cleared : 0;
        setNotice(`Cleared ${cleared} stored payload${cleared === 1 ? "" : "s"}.`);
      } catch (failure) {
        setError(errorText(failure) ?? "The stored payloads could not be cleared.");
      } finally {
        setBusy(null);
      }
    })();
  };

  const buildPreview = (): void => {
    if (!chatScoped || busy !== null) return;
    setBusy("preview");
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        setPreview(
          await apiJSON<unknown>(`/chats/${chatId}/payload`, {
            method: "POST",
            body: { text },
          }),
        );
        setNotice("Payload built. No turn was saved and no request was sent.");
      } catch (failure) {
        setError(errorText(failure) ?? "The payload preview failed.");
      } finally {
        setBusy(null);
      }
    })();
  };

  return (
    <Stack gap="sm" data-ui-section="debug-payload">
      <div>
        <Text fw={600} size="sm">
          Payload
        </Text>
        <Text size="xs" c="dimmed">
          An unset toggle keeps the shipped default; flipping it stores an
          explicit value.
        </Text>
      </div>
      {TOGGLES.filter((toggle) => toggle.field !== "connection_checks").map((toggle) => (
        <div key={toggle.field} data-ui-debug-field={toggle.field}>
          <Switch
            label={toggle.label}
            description={toggle.help}
            checked={cfg[toggle.field] === true}
            onChange={(event) =>
              draft.setValue("debug", toggle.field, event.currentTarget.checked)
            }
          />
        </div>
      ))}
      {!chatScoped ? (
        <Text size="xs" c="dimmed" data-ui-debug-reason="payloads">
          Open a chat to clear or preview its payloads.
        </Text>
      ) : null}
      <Group gap="sm">
        <Button
          size="compact-sm"
          variant="default"
          disabled={!chatScoped || busy !== null}
          loading={busy === "clear"}
          data-ui-debug-clear
          onClick={clear}
        >
          Clear stored payloads
        </Button>
      </Group>
      <Textarea
        label="Draft text (optional preview)"
        placeholder="Preview the next request with this user message..."
        autosize
        minRows={2}
        value={text}
        disabled={!chatScoped}
        data-ui-debug-preview-text
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <Group gap="sm">
        <Button
          size="compact-sm"
          variant="default"
          disabled={!chatScoped || busy !== null}
          loading={busy === "preview"}
          data-ui-debug-preview
          onClick={buildPreview}
        >
          Preview payload
        </Button>
      </Group>
      {notice ? (
        <Text size="xs" c="teal" role="status" data-ui-debug-notice>
          {notice}
        </Text>
      ) : null}
      {error ? (
        <Alert color="red" variant="light" title="Payload" data-ui-debug-error>
          {error}
        </Alert>
      ) : null}
      {preview !== null ? (
        <Code
          block
          data-ui-debug-preview-output
          style={{ maxHeight: 320, overflow: "auto" }}
        >
          {JSON.stringify(preview, null, 2)}
        </Code>
      ) : null}
    </Stack>
  );
}

function ConnectionSection({ draft }: { draft: DraftController }): ReactElement {
  const cfg = isRecord(draft.values.debug) ? draft.values.debug : {};
  const connections = useConnections();
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<HealthResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const options = (connections.data ?? []).map((row) => ({
    value: String(row.id),
    label: row.name,
  }));

  const check = (): void => {
    if (connectionId === null || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    void (async () => {
      try {
        setResult(
          await apiJSON<HealthResult>(
            `/connections/${encodeURIComponent(connectionId)}/health`,
          ),
        );
      } catch (failure) {
        setError(errorText(failure) ?? "The connection check failed.");
      } finally {
        setBusy(false);
      }
    })();
  };

  const summary = (health: HealthResult): string => {
    if (health.ok === true) {
      const ms = typeof health.latency_ms === "number" ? health.latency_ms : 0;
      const models = typeof health.models === "number" ? health.models : 0;
      return `ok · ${ms} ms · ${models} model${models === 1 ? "" : "s"}`;
    }
    if (health.reachable === true) {
      return `reachable · status ${String(health.status ?? "error")}`;
    }
    return "unreachable";
  };

  return (
    <Stack gap="sm" data-ui-section="debug-connection">
      <div data-ui-debug-field="connection_checks">
        <Switch
          label={TOGGLES[2].label}
          description={TOGGLES[2].help}
          checked={cfg.connection_checks === true}
          onChange={(event) =>
            draft.setValue("debug", "connection_checks", event.currentTarget.checked)
          }
        />
      </div>
      {connections.isError ? (
        <Alert color="red" variant="light" title="Connections" data-ui-debug-connections-error>
          {errorText(connections.error) ?? "The connections could not be read."}
        </Alert>
      ) : null}
      <Select
        label="Connection"
        placeholder="Pick a connection to probe"
        data={options}
        value={connectionId}
        disabled={busy || options.length === 0}
        searchable
        data-ui-debug-connection
        onChange={setConnectionId}
      />
      <Group gap="sm">
        <Button
          size="compact-sm"
          variant="default"
          disabled={connectionId === null || busy}
          loading={busy}
          data-ui-debug-check
          onClick={check}
        >
          Check connection now
        </Button>
        {result ? (
          <Text
            size="xs"
            c={result.ok === true ? "teal" : result.reachable === true ? "yellow" : "red"}
            role="status"
            data-ui-debug-health
          >
            {summary(result)}
          </Text>
        ) : null}
      </Group>
      {result?.error ? (
        <Text size="xs" c="red" data-ui-debug-health-error>
          {result.error}
        </Text>
      ) : null}
      {error ? (
        <Alert color="red" variant="light" title="Connection check" data-ui-debug-check-error>
          {error}
        </Alert>
      ) : null}
    </Stack>
  );
}

function downloadDiagnostics(text: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `chronicles-diagnostics-${new Date()
    .toISOString()
    .replace(/[:.]/g, "-")}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function DiagnosticsSection({ ctx }: { ctx: SettingsPageContext }): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const download = (): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        downloadDiagnostics(
          await buildDiagnostics({
            uiId: ctx.uiId,
            isAdmin: ctx.isAdmin,
            chatId: ctx.host.chatId,
          }),
        );
        setNotice("Diagnostic bundle downloaded.");
      } catch (failure) {
        setError(errorText(failure) ?? "The diagnostic bundle could not be built.");
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <Stack gap="sm" data-ui-section="debug-diagnostics">
      <div>
        <Text fw={600} size="sm">
          Diagnostics
        </Text>
        <Text size="xs" c="dimmed">
          One JSON document with the build identity, the account, and the client
          context. Auth headers and secrets are never included.
        </Text>
      </div>
      <Group gap="sm">
        <Button
          size="compact-sm"
          variant="default"
          loading={busy}
          disabled={busy}
          data-ui-debug-download
          onClick={download}
        >
          Download bundle
        </Button>
      </Group>
      {notice ? (
        <Text size="xs" c="teal" role="status" data-ui-debug-download-notice>
          {notice}
        </Text>
      ) : null}
      {error ? (
        <Alert color="red" variant="light" title="Diagnostics" data-ui-debug-download-error>
          {error}
        </Alert>
      ) : null}
    </Stack>
  );
}

function DebugBody({
  ctx,
  draft,
}: {
  ctx: SettingsPageContext;
  draft: DraftController;
}): ReactElement {
  return (
    <Stack gap="xl" data-ui-page="debug">
      <PayloadSection draft={draft} chatId={ctx.host.chatId} />
      <ConnectionSection draft={draft} />
      <DiagnosticsSection ctx={ctx} />
    </Stack>
  );
}

export const page: SettingsPageDef = {
  id: "debug",
  title: "Debug",
  channels: () => [createConfigChannel({ id: "debug", paths: DEBUG_PATHS })],
  render(ctx, draft) {
    return <DebugBody ctx={ctx} draft={draft} />;
  },
};
