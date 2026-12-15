// The users settings collection (ui-collections-guided.md 6.6, 7.2, 10). Admin
// only: the host already gates the route, and a non-admin render is a plain
// absence with no read. The role is a one-field draft with a real baseline; every
// other operation (password, invite, cancel, delete, create) is a command that
// never dirties it, and the list is refreshed after each one and on focus.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { IconLock } from "@tabler/icons-react";
import type { Account } from "../../../api/entities";
import { CollectionDetail } from "../../../collections/collection-detail";
import { CollectionList } from "../../../collections/collection-list";
import type { CollectionRowData } from "../../../collections/collection-list";
import type { CollectionRowAction } from "../../../collections/collection-row";
import { CollectionWorkspace } from "../../../collections/collection-workspace";
import { ActionRegion } from "../../../editor/action-region";
import type { ActionRegionDestructive, ActionRegionProps } from "../../../editor/action-region";
import { requestSwitch } from "../../../editor/leave-guard";
import { EmptyStateBlock } from "../../../panels/state-blocks";
import { confirm, prompt } from "../../../shell/dialogs";
import { useAuthStatus } from "../../settings-page";
import { assertCanLeave } from "../../../shell/tabs/dirty-guard";
import type { CollectionSurfaceDef, CollectionSurfaceProps } from "../surface";
import {
  cancelUserInvite,
  deleteAccount,
  loadUsers,
  reissueUserInvite,
  resetPassword,
  userChannelId,
  userChannels,
  userIdOfSelection,
} from "./commands";
import type { UserRoleValue } from "./commands";
import { openCreateUserDialog, openInviteDialog } from "./create-dialog";
import { UserEditor } from "./editor";
import {
  USER_KIND,
  USER_ROW_HEIGHT,
  USER_SORTS,
  deleteBlockedReason,
  filterUsers,
  isLastAdmin,
  roleBlockedReason,
  roleFilterChips,
  sortUsers,
  userBadges,
  userMeta,
  userSelectionKey,
} from "./rows";
import type { AuthMode, UserSort } from "./rows";

function messageOf(failure: unknown): string {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return "The accounts could not be loaded.";
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The admin-required absence; shared with the collection host's locked route. */
export function UsersLocked(): ReactElement {
  return (
    <Stack gap="sm" data-ui-users-absent>
      <EmptyStateBlock
        icon={<IconLock size={28} />}
        title="Admin required"
        description="Account management is for admins only."
      />
    </Stack>
  );
}

function UsersSurface({ ctx, draft, actions, selection, onSelect }: CollectionSurfaceProps): ReactElement {
  const { surfaceId, isAdmin } = ctx;
  const auth = useAuthStatus(isAdmin);
  const payload = recordOf(auth.data);
  const mode: AuthMode = payload?.["mode"] === "single" ? "single" : "multi";
  const self = recordOf(payload?.["user"]);
  const selfId = typeof self?.["id"] === "number" ? (self["id"] as number) : null;

  const [users, setUsers] = useState<Account[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [sort, setSort] = useState<UserSort>("username");

  const reload = useCallback(async (): Promise<Account[]> => {
    if (!isAdmin) return [];
    try {
      const next = await loadUsers();
      setUsers(next);
      setListError(null);
      return next;
    } catch (failure) {
      setListError(messageOf(failure));
      return [];
    }
  }, [isAdmin]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Plan 6.6: no users data domain, so every command and every focus re-reads.
  useEffect(() => {
    if (!isAdmin) return;
    const onFocus = (): void => {
      void reload();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isAdmin, reload]);

  const all = useMemo(() => users ?? [], [users]);
  const visible = useMemo(
    () => sortUsers(filterUsers(all, query, roleIds), sort),
    [all, query, roleIds, sort],
  );
  const filters = useMemo(() => roleFilterChips(all, roleIds), [all, roleIds]);

  const openId = userIdOfSelection(selection);
  const channelId = openId === null ? null : userChannelId(surfaceId, openId);
  const openValue =
    channelId === null ? undefined : (draft.values[channelId] as UserRoleValue | undefined);
  const openAccount = openId === null ? undefined : all.find((user) => user.id === openId);

  const select = useCallback(
    (key: string | null) => {
      if (key === null) {
        void (async () => {
          if (await assertCanLeave(surfaceId)) onSelect(null);
        })();
        return;
      }
      void requestSwitch(surfaceId, key, onSelect);
    },
    [surfaceId, onSelect],
  );

  const save = useCallback(() => {
    void draft.save().then(async (outcome) => {
      // A 404/409 is shown by the footer and reloads, so the row is never stale.
      if (outcome === "saved" || outcome === "error" || outcome === "conflict") {
        await reload();
      }
    });
  }, [draft, reload]);

  const runReset = useCallback(
    (user: Account) => {
      prompt({
        title: "Reset password",
        label: `New password for ${user.username}`,
        validate: (value) => (value.trim() === "" ? "Password is required." : null),
        onSubmit: (value) => {
          void (async () => {
            try {
              await resetPassword(user.id, value);
              await reload();
            } catch (failure) {
              setListError(messageOf(failure));
            }
          })();
        },
      });
    },
    [reload],
  );

  const runReissue = useCallback(
    (user: Account) => {
      void (async () => {
        try {
          const response = await reissueUserInvite(user.id);
          openInviteDialog(response.invite);
          await reload();
        } catch (failure) {
          setListError(messageOf(failure));
        }
      })();
    },
    [reload],
  );

  const runCancelInvite = useCallback(
    (user: Account) => {
      confirm({
        title: "Cancel invite",
        destructive: true,
        confirmLabel: "Cancel invite",
        body: `Cancel the pending invite for "${user.username}"? The link stops working.`,
        onConfirm: () => {
          void (async () => {
            try {
              await cancelUserInvite(user.id);
              await reload();
            } catch (failure) {
              setListError(messageOf(failure));
            }
          })();
        },
      });
    },
    [reload],
  );

  const runDelete = useCallback(
    (user: Account) => {
      void (async () => {
        try {
          await deleteAccount(user.id);
          if (channelId !== null) draft.discard(channelId);
          await reload();
          onSelect(null);
        } catch (failure) {
          setListError(messageOf(failure));
        }
      })();
    },
    [channelId, draft, reload, onSelect],
  );

  const askDelete = useCallback(
    (user: Account) => {
      const typed = isLastAdmin(user, all, mode) ? user.username : undefined;
      confirm({
        title: "Delete account",
        destructive: true,
        confirmLabel: "Delete account and data",
        ...(typed === undefined ? {} : { requireText: typed }),
        body: `Delete "${user.username}"? This permanently removes their profile, chats, images, secrets, and private universes.`,
        onConfirm: () => runDelete(user),
      });
    },
    [all, mode, runDelete],
  );

  const rowActionsFor = (user: Account): CollectionRowAction[] => {
    const rowActions: CollectionRowAction[] = [
      { label: "Reset password", onClick: () => runReset(user) },
    ];
    if (user.invite_pending === true) {
      rowActions.push({ label: "Reissue invite", onClick: () => runReissue(user) });
      rowActions.push({ label: "Cancel invite", onClick: () => runCancelInvite(user) });
    }
    return rowActions;
  };

  const listRows: CollectionRowData[] = visible.map((user) => ({
    id: String(user.id),
    title: user.username,
    meta: userMeta(user),
    badges: userBadges(user, all, mode),
    actions: rowActionsFor(user),
  }));

  const deleteAction: ActionRegionDestructive | undefined =
    openAccount === undefined
      ? undefined
      : (() => {
          const reason = deleteBlockedReason(openAccount, all, mode, selfId);
          const action: ActionRegionDestructive = {
            label: "Delete",
            onClick: () => askDelete(openAccount),
          };
          if (reason !== null) action.disabled = true;
          return action;
        })();

  const footerProps: ActionRegionProps = {
    ...actions,
    onSave: save,
    ...(deleteAction === undefined ? {} : { destructive: deleteAction }),
  };

  const openCreate = (): void => {
    openCreateUserDialog({
      onCreated: (user) => {
        onSelect(userSelectionKey(user.id));
        void reload();
      },
    });
  };

  if (!isAdmin) return <UsersLocked />;

  const deleteReason =
    openAccount === undefined ? null : deleteBlockedReason(openAccount, all, mode, selfId);
  const roleReason =
    openAccount === undefined ? null : roleBlockedReason(openAccount, all, mode);

  const detail =
    openId === null ? (
      <CollectionDetail title="Users" compact={false} selectionKey={null}>
        <Stack gap="sm">
          <EmptyStateBlock
            icon={<IconLock size={28} />}
            title="No account selected"
            description="Choose an account, or create one."
            action={
              <Button size="compact-sm" onClick={openCreate} data-ui-users-create>
                Create account
              </Button>
            }
          />
        </Stack>
      </CollectionDetail>
    ) : (
      <CollectionDetail
        title={openValue?.username ?? openAccount?.username ?? "Account"}
        badges={openAccount === undefined ? [] : userBadges(openAccount, all, mode)}
        rowActions={openAccount === undefined ? [] : rowActionsFor(openAccount)}
        compact={false}
        selectionKey={selection}
        footer={<ActionRegion {...footerProps} />}
      >
        <Stack gap="sm">
          <UserEditor
            draft={draft}
            channelId={channelId ?? ""}
            value={openValue}
            account={openAccount}
            users={all}
            mode={mode}
          />
          {deleteReason === null ? null : (
            <Text size="xs" c="dimmed" data-ui-user-delete-reason>
              {deleteReason}
            </Text>
          )}
          {roleReason === null ? null : (
            <Text size="xs" c="dimmed" data-ui-user-role-reason>
              {roleReason}
            </Text>
          )}
        </Stack>
      </CollectionDetail>
    );

  return (
    <CollectionWorkspace
      list={
        <CollectionList
          kind={USER_KIND}
          rows={listRows}
          selection={selection}
          rowHeight={USER_ROW_HEIGHT}
          query={query}
          onQueryChange={setQuery}
          filters={filters}
          onFiltersChange={setRoleIds}
          sort={[...USER_SORTS]}
          sortId={sort}
          onSortChange={(id) => setSort(id as UserSort)}
          totalCount={all.length}
          onAdd={openCreate}
          onSelect={(key) => select(key)}
          loading={users === null}
          error={
            listError === null
              ? null
              : { message: listError, onRetry: () => void reload() }
          }
        />
      }
      detail={detail}
      selection={selection}
      onBack={() => {
        select(null);
        return false;
      }}
    />
  );
}

/** The users collection declaration; the id is the settings tab id. */
export const surface: CollectionSurfaceDef = {
  id: "users",
  title: "Users",
  channels: (ctx, selection) => userChannels(ctx.surfaceId, selection),
  render: (props) => <UsersSurface {...props} />,
};
