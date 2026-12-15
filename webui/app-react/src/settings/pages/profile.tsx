// Profile & account (ui-editor-shell.md 9.2.5, D-170 5.5). One draft channel for
// identity (`name`/`note` over `PATCH /user`) plus immediate commands: password
// set/change/remove, sign out, sessions, and the destructive profile reset.
// Party defaults, guided generation, and the new-chat cast moved to `defaults`
// (D-170) and must not reappear here; the global seed-reimport block is gone
// (reset-to-shipped is a per-field action on the owning page).
//
// Auth mode and `password_set` come from `GET /auth/status` with the host's own
// query key, so this page reads the cached answer instead of re-asking. The
// reset runs from the action region's destructive slot (4.2) and reports its
// outcome in the body: the footer has no error surface of its own, and a failed
// reset must never be swallowed.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  PasswordInput,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { getChatQueryClient } from "../../chat/data/query-client";
import type { DraftController } from "../../editor/draft-controller";
import { confirm } from "../../shell/dialogs";
import { createIdentityChannel } from "../channels/profile-config";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";

interface AuthUser {
  username?: string;
  role?: string;
  password_set?: boolean;
}

/** `GET /auth/status` (server/src/httpapi/auth_routes.go). */
interface AuthStatus {
  mode?: string;
  user?: AuthUser | null;
}

/** `GET /account/sessions` row (server/src/auth/auth.go `SessionInfo`). */
interface SessionRow {
  id: string;
  created_at: number;
  last_seen_at: number;
  current: boolean;
  risk?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(failure: unknown): string | null {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return null;
}

/** Unix seconds -> local date-time; an absent timestamp reads as unknown. */
function formatWhen(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "unknown";
  return new Date(seconds * 1000).toLocaleString();
}

/**
 * Shared with the settings host: `["auth","status"]` is one cache entry, so the
 * page reads `mode`/`password_set` without a second request, and a password
 * change invalidates that same entry.
 */
function useAuthStatus() {
  return useQuery<AuthStatus>({
    queryKey: ["auth", "status"],
    queryFn: () => apiJSON<AuthStatus>("/auth/status"),
    staleTime: Infinity,
  });
}

// -- Reset outcome -----------------------------------------------------------
// The destructive action lives in the footer, its result in the body. One
// module store keyed by surface id (the draft store's own pattern) carries the
// status between the two, so the body can show "Resetting...", the outcome, and
// a Retry for a failed reset without inventing a second command path.
//
// This is the reset's own outcome vocabulary, not a job phase: no word here is
// the job layer's, and the job layer never reads it (ui-composer-jobs.md 11).

type ResetStatus = "ready" | "resetting" | "reset-failed" | "reset-done";

interface ResetState {
  status: ResetStatus;
  message: string;
  /** The choice the failed run used, so Retry repeats it exactly. */
  clearConnections: boolean;
}

const RESET_READY: ResetState = { status: "ready", message: "", clearConnections: false };
const resetStates = new Map<string, ResetState>();
const resetListeners = new Set<() => void>();

function publishReset(surfaceId: string, next: ResetState): void {
  resetStates.set(surfaceId, next);
  for (const listener of [...resetListeners]) listener();
}

function subscribeReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

function useResetState(surfaceId: string): ResetState {
  const read = useCallback(() => resetStates.get(surfaceId) ?? RESET_READY, [surfaceId]);
  return useSyncExternalStore(subscribeReset, read);
}

async function runResetProfile(
  ctx: SettingsPageContext,
  draft: DraftController,
  clearConnections: boolean,
): Promise<void> {
  publishReset(ctx.surfaceId, { status: "resetting", message: "", clearConnections });
  try {
    const report = await apiJSON<{ chats?: number }>("/profile/reset", {
      method: "POST",
      body: { clear_connections: clearConnections },
    });
    // Server truth is the only baseline after a wipe: reload every channel,
    // then drop the caches that describe the deleted content.
    await draft.reload();
    const client = getChatQueryClient();
    await Promise.all([
      client.invalidateQueries({ queryKey: ["profile", "seeds"] }),
      client.invalidateQueries({ queryKey: ["defaults"] }),
    ]);
    const chats = typeof report.chats === "number" ? report.chats : 0;
    publishReset(ctx.surfaceId, {
      status: "reset-done",
      message: chats > 0 ? `Profile reset (${chats} chats removed).` : "Profile reset.",
      clearConnections,
    });
  } catch (failure) {
    publishReset(ctx.surfaceId, {
      status: "reset-failed",
      message: errorText(failure) ?? "The profile reset failed.",
      clearConnections,
    });
  }
}

/** The confirm body: one checkbox, read by `onConfirm` through `onChange`. */
function ResetConfirmBody({
  onChange,
}: {
  onChange(next: boolean): void;
}): ReactElement {
  const [clearConnections, setClearConnections] = useState(false);
  return (
    <Stack gap="sm">
      <Text size="sm">
        This deletes every chat, universe, character, promptbook entry, lorebook,
        quick reply, prompt override, guided guide, and image in this profile.
        Your account and sessions stay.
      </Text>
      <Checkbox
        label="Also delete API connections and their secrets"
        checked={clearConnections}
        data-ui-reset-clear-connections
        onChange={(event) => {
          const next = event.currentTarget.checked;
          setClearConnections(next);
          onChange(next);
        }}
      />
    </Stack>
  );
}

function openResetProfile(ctx: SettingsPageContext, draft: DraftController): void {
  if ((resetStates.get(ctx.surfaceId) ?? RESET_READY).status === "resetting") return;
  // The dialog helper's `onConfirm` takes no arguments, so the checkbox writes
  // into this holder and the confirm reads it.
  const choice = { clearConnections: false };
  confirm({
    title: "Reset profile",
    destructive: true,
    confirmLabel: "Reset profile",
    body: (
      <ResetConfirmBody
        onChange={(next) => {
          choice.clearConnections = next;
        }}
      />
    ),
    onConfirm: () => {
      void runResetProfile(ctx, draft, choice.clearConnections);
    },
  });
}

// -- Sections ----------------------------------------------------------------

function IdentitySection({ draft }: { draft: DraftController }): ReactElement {
  const identity = isRecord(draft.values.identity) ? draft.values.identity : {};
  const errors = draft.fieldErrors.identity ?? {};
  return (
    <Stack gap="sm" data-ui-section="identity">
      <div>
        <Text fw={600} size="sm">
          Identity
        </Text>
        <Text size="xs" c="dimmed">
          How the model knows you. The name becomes the chat-defines "The user is"
          block and expands {"{{user}}"} when no persona is selected; the note is
          this profile's own.
        </Text>
      </div>
      <TextInput
        label="Name"
        value={typeof identity.name === "string" ? identity.name : ""}
        error={errors.name}
        data-ui-identity-field="name"
        onChange={(event) => draft.setValue("identity", "name", event.currentTarget.value)}
      />
      <Textarea
        label="Note"
        autosize
        minRows={2}
        value={typeof identity.note === "string" ? identity.note : ""}
        error={errors.note}
        data-ui-identity-field="note"
        onChange={(event) => draft.setValue("identity", "note", event.currentTarget.value)}
      />
    </Stack>
  );
}

function AccountSection(): ReactElement {
  const queryClient = useQueryClient();
  const auth = useAuthStatus();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const mode = auth.data?.mode;
  const passwordSet = auth.data?.user?.password_set === true;

  const refresh = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["auth", "status"] }),
      queryClient.invalidateQueries({ queryKey: ["account", "sessions"] }),
    ]);
  };

  const changePassword = (remove: boolean): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        await apiJSON<unknown>("/account/password", {
          method: "POST",
          body: {
            current_password: current,
            new_password: remove ? "" : next,
            revoke_others: revokeOthers,
          },
        });
        setCurrent("");
        setNext("");
        setNotice(remove ? "Password removed; autologin is active." : "Password updated.");
        await refresh();
      } catch (failure) {
        setError(errorText(failure) ?? "The password could not be updated.");
      } finally {
        setBusy(false);
      }
    })();
  };

  const removePassword = (): void => {
    if (busy) return;
    confirm({
      title: "Remove password",
      destructive: true,
      confirmLabel: "Remove password",
      body: "The only account returns to single-user autologin; every session ends.",
      onConfirm: () => changePassword(true),
    });
  };

  const signOut = (): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        await apiJSON<unknown>("/auth/logout", { method: "POST" });
        window.location.assign("/");
      } catch (failure) {
        setError(errorText(failure) ?? "Sign out failed.");
        setBusy(false);
      }
    })();
  };

  const canSignOut = mode === "multi" || passwordSet;

  return (
    <Stack gap="sm" data-ui-section="account">
      <div>
        <Text fw={600} size="sm">
          Account
        </Text>
        <Text size="xs" c="dimmed">
          {passwordSet
            ? "A password is set, so new browsers must sign in."
            : "No password is set; single-user mode opens directly."}
        </Text>
      </div>
      {passwordSet ? (
        <PasswordInput
          label="Current password"
          autoComplete="current-password"
          value={current}
          data-ui-account-field="current"
          onChange={(event) => setCurrent(event.currentTarget.value)}
        />
      ) : null}
      <PasswordInput
        label={passwordSet ? "New password" : "Password"}
        autoComplete="new-password"
        value={next}
        data-ui-account-field="new"
        onChange={(event) => setNext(event.currentTarget.value)}
      />
      <Checkbox
        label="Revoke other sessions after changing the password"
        checked={revokeOthers}
        data-ui-account-field="revoke-others"
        onChange={(event) => setRevokeOthers(event.currentTarget.checked)}
      />
      <Group gap="sm">
        <Button
          size="compact-sm"
          variant="default"
          loading={busy}
          disabled={busy}
          data-ui-account-save
          onClick={() => changePassword(false)}
        >
          {passwordSet ? "Change password" : "Set password"}
        </Button>
        {passwordSet && mode === "single" ? (
          <Button
            size="compact-sm"
            variant="subtle"
            color="red"
            disabled={busy}
            data-ui-account-remove
            onClick={removePassword}
          >
            Remove password
          </Button>
        ) : null}
        {canSignOut ? (
          <Button
            size="compact-sm"
            variant="default"
            disabled={busy}
            data-ui-account-signout
            onClick={signOut}
          >
            Sign out
          </Button>
        ) : null}
      </Group>
      {notice ? (
        <Text size="xs" c="teal" role="status" data-ui-account-notice>
          {notice}
        </Text>
      ) : null}
      {error ? (
        <Alert color="red" variant="light" title="Account" data-ui-account-error>
          {error}
        </Alert>
      ) : null}
    </Stack>
  );
}

function SessionsSection(): ReactElement {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: ["account", "sessions"],
    queryFn: () => apiJSON<{ sessions?: SessionRow[] }>("/account/sessions"),
    staleTime: Infinity,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rows = Array.isArray(sessions.data?.sessions) ? sessions.data.sessions : [];

  const reload = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["account", "sessions"] });
  };

  const revoke = (row: SessionRow): void => {
    if (row.current || busy !== null) return;
    confirm({
      title: "Revoke session",
      destructive: true,
      confirmLabel: "Revoke",
      body: "That browser will need to sign in again.",
      onConfirm: () => {
        setBusy(row.id);
        setError(null);
        void (async () => {
          try {
            await apiJSON<unknown>(`/account/sessions/${encodeURIComponent(row.id)}`, {
              method: "DELETE",
            });
            await reload();
          } catch (failure) {
            setError(errorText(failure) ?? "The session could not be revoked.");
          } finally {
            setBusy(null);
          }
        })();
      },
    });
  };

  const revokeOthers = (): void => {
    if (busy !== null) return;
    confirm({
      title: "Revoke other sessions",
      destructive: true,
      confirmLabel: "Revoke others",
      body: "Every session except this one will need to sign in again.",
      onConfirm: () => {
        setBusy("others");
        setError(null);
        void (async () => {
          try {
            await apiJSON<{ revoked?: number }>("/account/sessions/revoke-others", {
              method: "POST",
            });
            await reload();
          } catch (failure) {
            setError(errorText(failure) ?? "The other sessions could not be revoked.");
          } finally {
            setBusy(null);
          }
        })();
      },
    });
  };

  const hasOthers = rows.some((row) => !row.current);

  return (
    <Stack gap="sm" data-ui-section="sessions">
      <div>
        <Text fw={600} size="sm">
          Active sessions
        </Text>
        <Text size="xs" c="dimmed">
          Every browser signed in to this account.
        </Text>
      </div>
      {sessions.isPending ? (
        <Text size="xs" c="dimmed">
          Loading sessions...
        </Text>
      ) : sessions.isError ? (
        <Alert color="red" variant="light" title="Sessions" data-ui-sessions-error>
          {errorText(sessions.error) ?? "The sessions could not be read."}
        </Alert>
      ) : rows.length === 0 ? (
        <Text size="xs" c="dimmed">
          No active sessions.
        </Text>
      ) : (
        <Table data-ui-sessions>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Created</Table.Th>
              <Table.Th>Last seen</Table.Th>
              <Table.Th>State</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((row) => (
              <Table.Tr key={row.id} data-ui-session={row.id}>
                <Table.Td>{formatWhen(row.created_at)}</Table.Td>
                <Table.Td>{formatWhen(row.last_seen_at)}</Table.Td>
                <Table.Td>
                  <Group gap={4} wrap="nowrap">
                    {row.current ? (
                      <Badge size="xs" variant="light" data-ui-session-current>
                        current
                      </Badge>
                    ) : null}
                    {row.risk ? (
                      <Badge size="xs" color="red" variant="light" title={row.risk}>
                        {row.risk}
                      </Badge>
                    ) : null}
                  </Group>
                </Table.Td>
                <Table.Td>
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    disabled={row.current || busy !== null}
                    loading={busy === row.id}
                    data-ui-session-revoke
                    onClick={() => revoke(row)}
                  >
                    Revoke
                  </Button>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {hasOthers ? (
        <Group>
          <Button
            size="compact-sm"
            variant="default"
            disabled={busy !== null}
            loading={busy === "others"}
            data-ui-sessions-revoke-others
            onClick={revokeOthers}
          >
            Revoke other sessions
          </Button>
        </Group>
      ) : null}
      {error ? (
        <Alert color="red" variant="light" title="Sessions" data-ui-sessions-command-error>
          {error}
        </Alert>
      ) : null}
    </Stack>
  );
}

function ResetSection({
  ctx,
  draft,
}: {
  ctx: SettingsPageContext;
  draft: DraftController;
}): ReactElement {
  const state = useResetState(ctx.surfaceId);
  // A host transfer re-mounts this body; an outcome from the previous mount
  // must not linger. The reset itself is unaffected (it lives on the surface).
  useEffect(() => {
    return () => {
      resetStates.delete(ctx.surfaceId);
    };
  }, [ctx.surfaceId]);

  return (
    <Stack gap="sm" data-ui-section="reset">
      <div>
        <Text fw={600} size="sm">
          Reset profile
        </Text>
        <Text size="xs" c="dimmed">
          Deletes this profile's chats and content through the action region's
          Reset profile action. Account and sessions are kept.
        </Text>
      </div>
      {state.status === "resetting" ? (
        <Text size="xs" c="dimmed" data-ui-reset-status="resetting">
          Resetting...
        </Text>
      ) : null}
      {state.status === "reset-done" ? (
        <Text size="xs" c="teal" role="status" data-ui-reset-status="reset-done">
          {state.message}
        </Text>
      ) : null}
      {state.status === "reset-failed" ? (
        <Alert
          color="red"
          variant="light"
          title="Reset failed"
          data-ui-reset-status="reset-failed"
        >
          <Group justify="space-between" wrap="nowrap" gap="sm">
            <Text size="sm">{state.message}</Text>
            <Button
              size="compact-sm"
              variant="light"
              color="red"
              data-ui-reset-retry
              onClick={() => {
                void runResetProfile(ctx, draft, state.clearConnections);
              }}
            >
              Retry
            </Button>
          </Group>
        </Alert>
      ) : null}
    </Stack>
  );
}

function ProfileBody({
  ctx,
  draft,
}: {
  ctx: SettingsPageContext;
  draft: DraftController;
}): ReactElement {
  return (
    <Stack gap="xl" data-ui-page="profile">
      <IdentitySection draft={draft} />
      <AccountSection />
      <SessionsSection />
      <ResetSection ctx={ctx} draft={draft} />
    </Stack>
  );
}

export const page: SettingsPageDef = {
  id: "profile",
  title: "Profile & account",
  channels: () => [createIdentityChannel()],
  destructive(ctx, draft) {
    return {
      label: "Reset profile",
      onClick: () => openResetProfile(ctx, draft),
    };
  },
  render(ctx, draft) {
    return <ProfileBody ctx={ctx} draft={draft} />;
  },
};
