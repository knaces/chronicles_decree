// Users row helpers (ui-collections-guided.md 6.6): the meta line, the one status
// badge, and the server rules mirrored as disabled reasons.

import { describe, expect, it } from "vitest";
import type { Account } from "../../../api/entities";
import {
  activeAdminCount,
  deleteBlockedReason,
  filterUsers,
  isLastAdmin,
  roleBlockedReason,
  roleFilterChips,
  sortUsers,
  userBadges,
  userMeta,
} from "./rows";

function account(id: number, username: string, extra: Partial<Account> = {}): Account {
  return {
    id,
    username,
    role: "user",
    password_set: true,
    created_at: 1_700_000_000,
    ...extra,
  };
}

describe("users rows", () => {
  it("builds the meta line and at most one status badge", () => {
    const pending = account(2, "bob", { password_set: false, invite_pending: true });
    expect(userMeta(pending)).toContain("invite pending");
    expect(userMeta(pending)).toContain("password not set");
    expect(userMeta(pending)).toContain("last login never");
    expect(userBadges(pending, [pending], "multi")).toEqual(["user"]);

    const lastAdmin = account(1, "ann", { role: "admin", password_set: true });
    expect(userBadges(lastAdmin, [lastAdmin], "multi")).toEqual(["admin", "last admin"]);
  });

  it("counts active admins and finds the last one", () => {
    const ann = account(1, "ann", { role: "admin" });
    const bob = account(2, "bob");
    expect(activeAdminCount([ann, bob], "multi")).toBe(1);
    expect(isLastAdmin(ann, [ann, bob], "multi")).toBe(true);
    // An admin without a password in multi mode cannot sign in: not active.
    const ghost = account(3, "ghost", { role: "admin", password_set: false });
    expect(activeAdminCount([ghost], "multi")).toBe(0);
    expect(isLastAdmin(ghost, [ghost], "multi")).toBe(false);
  });

  it("mirrors the self, single-mode, and last-admin delete rules", () => {
    const ann = account(1, "ann", { role: "admin" });
    const bob = account(2, "bob");
    expect(deleteBlockedReason(ann, [ann, bob], "single", 1)).toBe(
      "You cannot delete your own account.",
    );
    expect(deleteBlockedReason(ann, [ann, bob], "multi", 2)).toBe(
      "This is the last admin; promote another account first.",
    );
    expect(deleteBlockedReason(bob, [ann, bob], "multi", 1)).toBeNull();
    expect(
      deleteBlockedReason(account(1, "solo"), [account(1, "solo")], "single", null),
    ).toBe("The single-user account cannot be deleted.");
  });

  it("mirrors the fixed-role reasons", () => {
    const ann = account(1, "ann", { role: "admin" });
    const bob = account(2, "bob");
    expect(roleBlockedReason(ann, [ann, bob], "multi")).toBe(
      "This is the last admin; promote another account first.",
    );
    expect(roleBlockedReason(bob, [ann, bob], "multi")).toBeNull();
  });

  it("filters and sorts without mutating the input", () => {
    const users = [
      account(1, "zeta", { role: "admin", last_login_at: 5 }),
      account(2, "alpha", { last_login_at: 9 }),
    ];
    expect(filterUsers(users, "alp", []).map((user) => user.username)).toEqual(["alpha"]);
    expect(
      filterUsers(users, "", ["role:admin"]).map((user) => user.username),
    ).toEqual(["zeta"]);
    expect(sortUsers(users, "username").map((user) => user.username)).toEqual([
      "alpha",
      "zeta",
    ]);
    expect(sortUsers(users, "last_login").map((user) => user.username)).toEqual([
      "alpha",
      "zeta",
    ]);
    expect(users[0]?.username).toBe("zeta");
    const chips = roleFilterChips(users, ["role:admin"]);
    expect(chips.map((chip) => chip.id)).toEqual(["role:admin", "role:user"]);
    expect(chips[0]?.active).toBe(true);
    expect(chips[1]?.active).toBeUndefined();
  });
});
