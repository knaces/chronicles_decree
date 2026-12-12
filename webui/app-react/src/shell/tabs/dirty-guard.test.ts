import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertCanLeave,
  clearTabGuards,
  isTabDirty,
  registerDirtyPredicate,
  registerSaveHandler,
  setLeaveGuard,
} from "./dirty-guard";
import type { LeaveContext, LeaveDecision } from "./dirty-guard";

const IDS = ["a:main", "b:main", "c:main"];

function onlyIdGuard(decision: LeaveDecision, seen: LeaveContext[] = []) {
  return async (context: LeaveContext): Promise<LeaveDecision> => {
    seen.push(context);
    return decision;
  };
}

afterEach(() => {
  for (const id of IDS) clearTabGuards(id);
  setLeaveGuard(null);
  vi.restoreAllMocks();
});

describe("isTabDirty", () => {
  it("treats an unknown id as clean", () => {
    expect(isTabDirty("a:main")).toBe(false);
  });

  it("follows a registered predicate and detaches on unregister", () => {
    const detach = registerDirtyPredicate("a:main", () => true);
    expect(isTabDirty("a:main")).toBe(true);
    detach();
    expect(isTabDirty("a:main")).toBe(false);
  });

  it("treats a throwing predicate as dirty and warns once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    registerDirtyPredicate("a:main", () => {
      throw new Error("predicate exploded");
    });

    expect(isTabDirty("a:main")).toBe(true);
    expect(isTabDirty("a:main")).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("assertCanLeave", () => {
  it("returns true for a clean tab without consulting the guard", async () => {
    const seen: LeaveContext[] = [];
    setLeaveGuard(onlyIdGuard("stay", seen));

    await expect(assertCanLeave("a:main")).resolves.toBe(true);
    expect(seen).toHaveLength(0);
  });

  it("refuses a dirty tab when no guard is installed", async () => {
    registerDirtyPredicate("a:main", () => true);

    await expect(assertCanLeave("a:main")).resolves.toBe(false);
  });

  it("hands the id and the registered save handler to the guard", async () => {
    const save = vi.fn(async () => {});
    registerDirtyPredicate("a:main", () => true);
    registerSaveHandler("a:main", save);
    const seen: LeaveContext[] = [];
    setLeaveGuard(onlyIdGuard("leave", seen));

    await expect(assertCanLeave("a:main")).resolves.toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0].id).toBe("a:main");
    expect(seen[0].save).toBe(save);
  });

  it("omits save when no handler is registered", async () => {
    registerDirtyPredicate("a:main", () => true);
    const seen: LeaveContext[] = [];
    setLeaveGuard(onlyIdGuard("leave", seen));

    await assertCanLeave("a:main");
    expect(Object.prototype.hasOwnProperty.call(seen[0], "save")).toBe(false);
  });

  it("maps leave to true and stay to false", async () => {
    registerDirtyPredicate("a:main", () => true);

    setLeaveGuard(onlyIdGuard("leave"));
    await expect(assertCanLeave("a:main")).resolves.toBe(true);

    setLeaveGuard(onlyIdGuard("stay"));
    await expect(assertCanLeave("a:main")).resolves.toBe(false);
  });

  it("keeps the tab when the guard throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    registerDirtyPredicate("a:main", () => true);
    setLeaveGuard(async () => {
      throw new Error("dialog failed");
    });

    await expect(assertCanLeave("a:main")).resolves.toBe(false);
  });
});

describe("guard installation", () => {
  it("restores the default with setLeaveGuard(null)", async () => {
    registerDirtyPredicate("a:main", () => true);
    setLeaveGuard(onlyIdGuard("leave"));
    await expect(assertCanLeave("a:main")).resolves.toBe(true);

    setLeaveGuard(null);
    await expect(assertCanLeave("a:main")).resolves.toBe(false);
  });

  it("returns a disposer that restores the previous guard", async () => {
    registerDirtyPredicate("a:main", () => true);
    setLeaveGuard(onlyIdGuard("stay"));
    const restore = setLeaveGuard(onlyIdGuard("leave"));

    await expect(assertCanLeave("a:main")).resolves.toBe(true);
    restore();
    await expect(assertCanLeave("a:main")).resolves.toBe(false);
  });

  it("clearTabGuards detaches the predicate and the save handler", async () => {
    const save = vi.fn(async () => {});
    const seen: LeaveContext[] = [];
    registerDirtyPredicate("a:main", () => true);
    registerSaveHandler("a:main", save);
    setLeaveGuard(onlyIdGuard("leave", seen));

    clearTabGuards("a:main");

    expect(isTabDirty("a:main")).toBe(false);
    await expect(assertCanLeave("a:main")).resolves.toBe(true);
    expect(seen).toHaveLength(0);
  });

  it("unregistering the save handler leaves the predicate dirty", async () => {
    const save = vi.fn(async () => {});
    const detachSave = registerSaveHandler("a:main", save);
    registerDirtyPredicate("a:main", () => true);
    const seen: LeaveContext[] = [];
    setLeaveGuard(onlyIdGuard("leave", seen));

    detachSave();
    await assertCanLeave("a:main");

    expect(isTabDirty("a:main")).toBe(true);
    expect(seen[0].save).toBeUndefined();
  });
});
