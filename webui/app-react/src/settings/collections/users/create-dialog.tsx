// The users create and invite dialogs (ui-collections-guided.md 6.6). Create is
// a dialog, never a page footer: username, a password or an invite, and a role.
// A username collision is the server's error, shown inline without closing; an
// invite create swaps the form for the URL/token with Copy before closing.
//
// The dialogs go through `@mantine/modals` like every other dialog in the app,
// so there is no local <Modal> and no second dialog vocabulary.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  Button,
  CopyButton,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { createUser } from "../../../api/entities";
import type { Account, UserInvite } from "../../../api/entities";
import { createUserInvite } from "./commands";
import { formatWhen } from "./rows";

type CreateMode = "password" | "invite";

function messageOf(failure: unknown): string {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return "The account could not be created.";
}

/** The invite URL with Copy and its expiry; shared by create and reissue. */
export function InvitePanel({ invite }: { invite: UserInvite }): ReactElement {
  return (
    <Stack gap="sm" data-ui-invite-panel>
      <Text size="sm">Send this link to the new account. It works once and expires.</Text>
      <TextInput
        readOnly
        label="Invite URL"
        data-ui-invite-url
        value={invite.url}
        onFocus={(event) => event.currentTarget.select()}
      />
      <Text size="xs" c="dimmed" data-ui-invite-token>{`Token ${invite.token}`}</Text>
      <Text size="xs" c="dimmed">{`Expires ${formatWhen(invite.expires_at)}`}</Text>
      <Group justify="flex-end">
        <CopyButton value={invite.url}>
          {({ copied, copy }) => (
            <Button
              size="compact-sm"
              variant="light"
              leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              onClick={copy}
              data-ui-invite-copy
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          )}
        </CopyButton>
      </Group>
    </Stack>
  );
}

interface CreateUserFormProps {
  onClose(): void;
  onCreated(user: Account): void;
}

function CreateUserForm({ onClose, onCreated }: CreateUserFormProps): ReactElement {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Account["role"]>("user");
  const [mode, setMode] = useState<CreateMode>("password");
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState<UserInvite | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (): void => {
    if (busy) return;
    const name = username.trim();
    if (name === "") {
      setError("Username is required.");
      return;
    }
    if (mode === "password" && password === "") {
      setError("Password is required.");
      return;
    }
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        if (mode === "invite") {
          const response = await createUserInvite(name, role);
          setInvite(response.invite);
          onCreated(response.user);
        } else {
          const created = await createUser({ username: name, password, role });
          onCreated(created);
          onClose();
        }
      } catch (failure) {
        setError(messageOf(failure));
      } finally {
        setBusy(false);
      }
    })();
  };

  if (invite !== null) {
    return (
      <Stack gap="sm" data-ui-create-user>
        <InvitePanel invite={invite} />
        <Group justify="flex-end">
          <Button size="compact-sm" variant="default" onClick={onClose} data-ui-create-close>
            Close
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack gap="sm" data-ui-create-user>
      <SegmentedControl
        data-ui-create-mode
        value={mode}
        onChange={(value) => setMode(value === "invite" ? "invite" : "password")}
        data={[
          { value: "password", label: "Password" },
          { value: "invite", label: "Invite link" },
        ]}
      />
      <TextInput
        label="Username"
        data-ui-create-username
        data-autofocus
        value={username}
        onChange={(event) => setUsername(event.currentTarget.value)}
      />
      {mode === "password" ? (
        <TextInput
          label="Password"
          type="password"
          data-ui-create-password
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
      ) : null}
      <Select
        label="Role"
        data-ui-create-role
        data={[
          { value: "user", label: "User" },
          { value: "admin", label: "Admin" },
        ]}
        value={role}
        allowDeselect={false}
        onChange={(next) => {
          if (next === "admin" || next === "user") setRole(next);
        }}
      />
      {error === null ? null : (
        <Text size="xs" c="red" role="alert" data-ui-dialog-error>
          {error}
        </Text>
      )}
      <Group justify="flex-end" gap="sm">
        <Button size="compact-sm" variant="default" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button size="compact-sm" loading={busy} onClick={submit} data-ui-create-submit>
          Create
        </Button>
      </Group>
    </Stack>
  );
}

/** Opens the create-account dialog; the caller refreshes and selects on success. */
export function openCreateUserDialog(options: { onCreated(user: Account): void }): string {
  let modalId = "";
  modalId = modals.open({
    title: "Create account",
    centered: true,
    children: <CreateUserForm onClose={() => modals.close(modalId)} onCreated={options.onCreated} />,
  });
  return modalId;
}

/** Opens the invite link for one pending account (reissue or create). */
export function openInviteDialog(invite: UserInvite, title = "Invite link"): string {
  let modalId = "";
  modalId = modals.open({
    title,
    centered: true,
    children: (
      <Stack gap="sm">
        <InvitePanel invite={invite} />
        <Group justify="flex-end">
          <Button size="compact-sm" variant="default" onClick={() => modals.close(modalId)}>
            Close
          </Button>
        </Group>
      </Stack>
    ),
  });
  return modalId;
}
