// User row vocabulary (ui-collections-guided.md 6.6). Pure: no React, no store,
// no transport. The server owns self-delete, last-admin, and single-mode rules;
// this module only mirrors them as disabled reasons and never invents a policy
// the server would refuse.

import type { Account } from "../../../api/entities";
import type { FilterChip } from "../../../collections/collection-list";
import type { CollectionSelection } from "../../../collections/selection";

/** One-line rows: username, role, and one meta line. */
export const USER_ROW_HEIGHT = 56;

/** The typed selection kind; every key is `user:<id>`. */
export const USER_KIND = "user";

/** The list's sort modes. */
export type UserSort = "username" | "role" | "last_login";

/** The sort menu. */
export const USER_SORTS: readonly { id: UserSort; label: string }[] = [
  { id: "username", label: "Username" },
  { id: "role", label: "Role" },
  { id: "last_login", label: "Last login" },
];

/** The auth mode the disabled reasons depend on. */
export type AuthMode = "single" | "multi";

/** `user:<id>`; the id is the account id, never the username. */
export function userSelectionKey(id: number): string {
  return `${USER_KIND}:${id}`;
}

/** The selected account id, or null for no selection or another kind. */
export function userIdOf(selection: CollectionSelection): number | null {
  if (selection === null) return null;
  const prefix = `${USER_KIND}:`;
  if (!selection.startsWith(prefix)) return null;
  const raw = selection.slice(prefix.length);
  const id = Number(raw);
  return Number.isInteger(id) && String(id) === raw ? id : null;
}

/** Unix seconds -> local date-time; an absent timestamp reads as never. */
export function formatWhen(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "never";
  return new Date(seconds * 1000).toLocaleString();
}

/** Single mode autologins account 1, so it counts as an admin without a password. */
export function isActiveAdmin(user: Account, mode: AuthMode): boolean {
  if (user.role !== "admin") return false;
  return user.password_set || (mode === "single" && user.id === 1);
}

/** How many accounts really hold admin access. */
export function activeAdminCount(users: readonly Account[], mode: AuthMode): number {
  return users.filter((user) => isActiveAdmin(user, mode)).length;
}

/** The last admin account: demoting or deleting it would lock the server out. */
export function isLastAdmin(user: Account, users: readonly Account[], mode: AuthMode): boolean {
  return isActiveAdmin(user, mode) && activeAdminCount(users, mode) <= 1;
}

/** The single-mode autologin account (id 1); the server keeps it. */
export function isSingleAccount(user: Account, mode: AuthMode): boolean {
  return user.id === 1 && mode === "single";
}

/** Why Delete is unavailable for this row, or null when it is allowed. */
export function deleteBlockedReason(
  user: Account,
  users: readonly Account[],
  mode: AuthMode,
  selfId: number | null,
): string | null {
  if (selfId !== null && user.id === selfId) return "You cannot delete your own account.";
  if (isSingleAccount(user, mode)) return "The single-user account cannot be deleted.";
  if (isLastAdmin(user, users, mode)) {
    return "This is the last admin; promote another account first.";
  }
  return null;
}

/** Why the role is fixed for this row, or null when it can be changed. */
export function roleBlockedReason(
  user: Account,
  users: readonly Account[],
  mode: AuthMode,
): string | null {
  if (isSingleAccount(user, mode)) return "The single-user account keeps its role.";
  if (isLastAdmin(user, users, mode)) {
    return "This is the last admin; promote another account first.";
  }
  return null;
}

/** The meta line: invite state, password state, and the last sign-in. */
export function userMeta(user: Account): string {
  const parts: string[] = [];
  if (user.invite_pending === true) parts.push("invite pending");
  if (!user.password_set) parts.push("password not set");
  parts.push(`last login ${formatWhen(user.last_login_at)}`);
  return parts.join(" / ");
}

/** At most one status badge beside the role badge: last admin, then single mode. */
export function userBadges(
  user: Account,
  users: readonly Account[],
  mode: AuthMode,
): string[] {
  const badges: string[] = [user.role];
  if (isLastAdmin(user, users, mode)) badges.push("last admin");
  else if (isSingleAccount(user, mode)) badges.push("single-mode account");
  return badges;
}

/** One user's search match: the username only (the list header's own promise). */
export function userMatches(user: Account, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return user.username.toLowerCase().includes(needle);
}

const ROLE_PREFIX = "role:";

/** The role filter chips with their counts and the list's active ids. */
export function roleFilterChips(users: readonly Account[], active: readonly string[]): FilterChip[] {
  const count = (role: Account["role"]): number =>
    users.filter((user) => user.role === role).length;
  const chip = (role: Account["role"], label: string): FilterChip => {
    const id = `${ROLE_PREFIX}${role}`;
    const entry: FilterChip = { id, label, count: count(role) };
    if (active.includes(id)) entry.active = true;
    return entry;
  };
  return [chip("admin", "Admin"), chip("user", "User")];
}

/** Query and role filters, both conjunctive; order is preserved. */
export function filterUsers(
  users: readonly Account[],
  query: string,
  active: readonly string[],
): Account[] {
  const roles = new Set(
    active.filter((id) => id.startsWith(ROLE_PREFIX)).map((id) => id.slice(ROLE_PREFIX.length)),
  );
  return users.filter(
    (user) =>
      userMatches(user, query) && (roles.size === 0 || roles.has(user.role)),
  );
}

/** One sort, never mutating the input; `username` is the default. */
export function sortUsers(users: readonly Account[], sort: UserSort): Account[] {
  const copy = [...users];
  switch (sort) {
    case "username":
      return copy.sort((a, b) => a.username.localeCompare(b.username));
    case "role":
      return copy.sort(
        (a, b) => a.role.localeCompare(b.role) || a.username.localeCompare(b.username),
      );
    case "last_login":
      return copy.sort(
        (a, b) =>
          (b.last_login_at ?? 0) - (a.last_login_at ?? 0) ||
          a.username.localeCompare(b.username),
      );
  }
}
