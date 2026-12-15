// User channels and commands (ui-collections-guided.md 6.6, 7.2). The account
// collection has no data domain of its own: the role is a one-field draft with a
// real baseline and token `""` (last-write-wins, A-12 excludes users), while
// password, invite, and delete are commands that write immediately and never
// dirty that draft.
//
// `POST /users/invite` has no typed helper in `api/entities.ts` yet, so this
// module owns the one invite-create call site instead of widening that layer.

import type { Account, InviteResponse } from "../../../api/entities";
import {
  cancelInvite,
  deleteUser,
  listUsers,
  patchUserRole,
  reissueInvite,
  resetUserPassword,
} from "../../../api/entities";
import { apiJSON } from "../../../api/http";
import { entityChannel } from "../../../collections/channels";
import type { CollectionSelection } from "../../../collections/selection";
import type { DraftChannel } from "../../../editor/draft-controller";
import { USER_KIND, userIdOf } from "./rows";

/** One role draft: identity for display plus the one editable field. */
export interface UserRoleValue {
  id: number;
  username: string;
  role: Account["role"];
}

/** `GET /users`; the list pane's only read. */
export function loadUsers(): Promise<Account[]> {
  return listUsers();
}

/** `${surfaceId}#user:<id>`; one channel per selected account. */
export function userChannelId(surfaceId: string, id: number): string {
  return `${surfaceId}#${USER_KIND}:${id}`;
}

/** The selected account id, or null; the surface and the channels agree. */
export function userIdOfSelection(selection: CollectionSelection): number | null {
  return userIdOf(selection);
}

/** The live account, or a thrown hard error when the id is gone. */
async function requireUser(id: number): Promise<Account> {
  const users = await listUsers();
  const user = users.find((candidate) => candidate.id === id);
  if (!user) throw new Error("That account no longer exists.");
  return user;
}

/** One role channel: token `""`, last-write-wins, `PATCH /users/{id} {role}`. */
export function userChannels(
  surfaceId: string,
  selection: CollectionSelection,
): DraftChannel<unknown>[] {
  const id = userIdOfSelection(selection);
  if (id === null) return [];
  return [
    entityChannel<UserRoleValue>({
      id: userChannelId(surfaceId, id),
      async load() {
        const user = await requireUser(id);
        return {
          value: { id: user.id, username: user.username, role: user.role },
          token: "",
        };
      },
      async write(next) {
        // A 404 here is a hard error, never a re-create: the account is gone.
        const echo = await patchUserRole(next.id, next.role);
        return {
          value: { id: echo.id, username: echo.username, role: echo.role },
          token: "",
        };
      },
    }),
  ];
}

/** `POST /users/invite {username, role}`: create an account that awaits setup. */
export function createUserInvite(
  username: string,
  role: Account["role"],
): Promise<InviteResponse> {
  return apiJSON<InviteResponse>("/users/invite", {
    method: "POST",
    body: { username, role },
  });
}

/** Command: new password for one account. */
export function resetPassword(id: number, password: string): Promise<void> {
  return resetUserPassword(id, { password });
}

/** Command: a fresh invite link for a pending account. */
export function reissueUserInvite(id: number): Promise<InviteResponse> {
  return reissueInvite(id);
}

/** Command: drop the pending invite. */
export function cancelUserInvite(id: number): Promise<void> {
  return cancelInvite(id);
}

/** Command: delete the account and its data; a 404 is already gone. */
export async function deleteAccount(id: number): Promise<void> {
  try {
    await deleteUser(id);
  } catch (error) {
    if (typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404) {
      return;
    }
    throw error;
  }
}
