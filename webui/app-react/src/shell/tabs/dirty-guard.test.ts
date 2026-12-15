import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertCanLeave,
  assertCanLeaveAll,
  clearTabGuards,
  dirtySurfaceIds,
  dirtySurfaces,
  hasDirtySurface,
  isTabDirty,
  registerDirtyPredicate,
  registerSaveHandler,
  setLeaveGuard,
  setMultiLeaveGuard,
} from "./dirty-guard";
import type { LeaveContext, LeaveDecision, MultiLeaveContext } from "./dirty-guard";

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
  setMultiLeaveGuard(null);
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

describe("ref-counted registration (A-8)", () => {
  it("survives a StrictMode double mount without orphaning the id", () => {
    const disposeFirst = registerDirtyPredicate("a:main", () => true);
    const disposeSecond = registerDirtyPredicate("a:main", () => true);

    disposeFirst();
    disposeSecond();

    expect(isTabDirty("a:main")).toBe(false);
    expect(dirtySurfaceIds()).toEqual([]);

    // Nothing is left behind: one later registration is the only live entry.
    const disposeThird = registerDirtyPredicate("a:main", () => true);
    expect(isTabDirty("a:main")).toBe(true);
    disposeThird();
    expect(isTabDirty("a:main")).toBe(false);
  });

  it("ref-counts the same function and treats a repeated dispose as a no-op", () => {
    const isDirty = () => true;
    const disposeFirst = registerDirtyPredicate("a:main", isDirty);
    const disposeSecond = registerDirtyPredicate("a:main", isDirty);

    disposeFirst();
    expect(isTabDirty("a:main")).toBe(true);
    disposeFirst();
    expect(isTabDirty("a:main")).toBe(true);
    disposeSecond();
    expect(isTabDirty("a:main")).toBe(false);
  });

  it("keeps the newest live registration authoritative", () => {
    const disposeOld = registerDirtyPredicate("a:main", () => false);
    const disposeNew = registerDirtyPredicate("a:main", () => true);

    expect(isTabDirty("a:main")).toBe(true);
    disposeNew();
    expect(isTabDirty("a:main")).toBe(false);
    disposeOld();
  });

  it("keeps the newest live save handler", async () => {
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    const disposeFirst = registerSaveHandler("a:main", first);
    registerSaveHandler("a:main", second);
    registerDirtyPredicate("a:main", () => true);
    const seen: LeaveContext[] = [];
    setLeaveGuard(onlyIdGuard("stay", seen));

    await assertCanLeave("a:main");
    expect(seen[0].save).toBe(second);

    disposeFirst();
    await assertCanLeave("a:main");
    expect(seen[1].save).toBe(second);
  });
});

describe("surface metadata", () => {
  it("hands the registered title, eligibility, reason, and review to the guard", async () => {
    const onReview = vi.fn();
    registerDirtyPredicate("a:main", () => true, {
      title: "Chat settings",
      canSave: () => false,
      saveReason: () => "Fix 2 fields to save",
      onReview,
    });
    const seen: LeaveContext[] = [];
    setLeaveGuard(onlyIdGuard("stay", seen));

    await assertCanLeave("a:main");

    expect(seen[0].title).toBe("Chat settings");
    expect(seen[0].canSave).toBe(false);
    expect(seen[0].saveReason).toBe("Fix 2 fields to save");
    expect(seen[0].onReview).toBe(onReview);
  });

  it("lists dirty surfaces by title, falling back to the id", () => {
    registerDirtyPredicate("a:main", () => true, { title: "Chat settings" });
    registerDirtyPredicate("b:main", () => true);
    registerDirtyPredicate("c:main", () => false);

    expect(dirtySurfaceIds()).toEqual(["a:main", "b:main"]);
    expect(dirtySurfaces()).toEqual([
      { id: "a:main", title: "Chat settings" },
      { id: "b:main", title: "b:main" },
    ]);
    expect(hasDirtySurface()).toBe(true);

    clearTabGuards("a:main");
    clearTabGuards("b:main");
    expect(hasDirtySurface()).toBe(false);
  });
});

describe("assertCanLeaveAll", () => {
  it("is true with zero dirty surfaces and never asks a guard", async () => {
    const multi = vi.fn(async () => "leave" as LeaveDecision);
    setMultiLeaveGuard(multi);

    await expect(assertCanLeaveAll()).resolves.toBe(true);
    expect(multi).not.toHaveBeenCalled();
  });

  it("delegates exactly one dirty surface to assertCanLeave", async () => {
    registerDirtyPredicate("a:main", () => true, { title: "Chat settings" });
    const seen: LeaveContext[] = [];
    setLeaveGuard(onlyIdGuard("leave", seen));
    const multi = vi.fn(async () => "stay" as LeaveDecision);
    setMultiLeaveGuard(multi);

    await expect(assertCanLeaveAll()).resolves.toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0].title).toBe("Chat settings");
    expect(multi).not.toHaveBeenCalled();
  });

  it("is false for one dirty surface when the single guard says stay", async () => {
    registerDirtyPredicate("a:main", () => true);
    setLeaveGuard(onlyIdGuard("stay"));

    await expect(assertCanLeaveAll()).resolves.toBe(false);
  });

  it("asks the multi guard once for N dirty surfaces and saves in order", async () => {
    registerDirtyPredicate("a:main", () => true, { title: "A" });
    registerDirtyPredicate("b:main", () => true, { title: "B" });
    const calls: string[] = [];
    registerSaveHandler("a:main", async () => {
      calls.push("a:main");
    });
    registerSaveHandler("b:main", async () => {
      calls.push("b:main");
    });
    const contexts: MultiLeaveContext[] = [];
    setMultiLeaveGuard(async (context) => {
      contexts.push(context);
      await expect(context.save()).resolves.toBe(true);
      return "leave";
    });

    await expect(assertCanLeaveAll()).resolves.toBe(true);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].surfaces.map((surface) => surface.title)).toEqual(["A", "B"]);
    expect(calls).toEqual(["a:main", "b:main"]);
  });

  it("stops the save at the first failure and reports it", async () => {
    registerDirtyPredicate("a:main", () => true);
    registerDirtyPredicate("b:main", () => true);
    const second = vi.fn(async () => {});
    registerSaveHandler("a:main", async () => {
      throw new Error("write failed");
    });
    registerSaveHandler("b:main", second);
    let saved: boolean | null = null;
    setMultiLeaveGuard(async (context) => {
      saved = await context.save();
      return "leave";
    });

    await expect(assertCanLeaveAll()).resolves.toBe(true);
    expect(saved).toBe(false);
    expect(second).not.toHaveBeenCalled();
  });

  it("stays when no multi guard is installed", async () => {
    registerDirtyPredicate("a:main", () => true);
    registerDirtyPredicate("b:main", () => true);

    await expect(assertCanLeaveAll()).resolves.toBe(false);
  });

  it("stays when the multi guard throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    registerDirtyPredicate("a:main", () => true);
    registerDirtyPredicate("b:main", () => true);
    setMultiLeaveGuard(async () => {
      throw new Error("sheet failed");
    });

    await expect(assertCanLeaveAll()).resolves.toBe(false);
  });

  it("restores the previous multi guard through the disposer", async () => {
    registerDirtyPredicate("a:main", () => true);
    registerDirtyPredicate("b:main", () => true);
    const restore = setMultiLeaveGuard(async () => "leave");

    await expect(assertCanLeaveAll()).resolves.toBe(true);
    restore();
    await expect(assertCanLeaveAll()).resolves.toBe(false);
  });
});
