// The user detail editor (ui-collections-guided.md 6.6). Read-only identity plus
// the one editable field: the role. The role is the draft, so the footer's Save
// is enabled only when it differs from the loaded baseline; the disabled reasons
// come from the server's own rules mirrored in `rows.ts`.

import type { ReactElement } from "react";
import { Select, Stack, Text, TextInput } from "@mantine/core";
import type { Account } from "../../../api/entities";
import type { DraftController } from "../../../editor/draft-controller";
import type { UserRoleValue } from "./commands";
import { formatWhen, roleBlockedReason } from "./rows";
import type { AuthMode } from "./rows";

const ROLE_OPTIONS: readonly { value: Account["role"]; label: string }[] = [
  { value: "user", label: "User" },
  { value: "admin", label: "Admin" },
];

/** Props of the read-only identity plus the one editable role field. */
export interface UserEditorProps {
  draft: DraftController;
  channelId: string;
  value: UserRoleValue | undefined;
  account: Account | undefined;
  users: readonly Account[];
  mode: AuthMode;
}

/** The account body: identity facts and the role select bound to the draft. */
export function UserEditor({
  draft,
  channelId,
  value,
  account,
  users,
  mode,
}: UserEditorProps): ReactElement {
  if (value === undefined) {
    return (
      <Text size="xs" c="dimmed" data-ui-user-loading>
        Loading the account...
      </Text>
    );
  }
  const blocked = account === undefined ? null : roleBlockedReason(account, users, mode);
  return (
    <Stack gap="sm" data-ui-user-editor>
      <TextInput
        label="Username"
        data-ui-user-field="username"
        value={value.username}
        disabled
        description="The login name is identity and cannot be changed."
      />
      <Select
        label="Role"
        data-ui-user-field="role"
        data={[...ROLE_OPTIONS]}
        value={value.role}
        allowDeselect={false}
        disabled={blocked !== null}
        description={blocked ?? "Admins manage users, invites, server settings, and backups."}
        error={draft.fieldErrors[channelId]?.["role"]}
        onChange={(next) => {
          if (next === "admin" || next === "user") draft.setValue(channelId, "role", next);
        }}
      />
      {account === undefined ? null : (
        <Stack gap={2} data-ui-user-identity>
          <Text size="xs" c="dimmed">{`Created ${formatWhen(account.created_at)}`}</Text>
          <Text size="xs" c="dimmed">{`Last login ${formatWhen(account.last_login_at)}`}</Text>
          <Text size="xs" c="dimmed">
            {account.password_set ? "Password is set." : "Password is not set."}
          </Text>
          <Text size="xs" c="dimmed">
            {account.invite_pending === true
              ? "An invite is pending; reissue or cancel it from the row menu."
              : "No pending invite."}
          </Text>
        </Stack>
      )}
    </Stack>
  );
}
