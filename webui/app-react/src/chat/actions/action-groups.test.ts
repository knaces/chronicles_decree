// Turn action tiers (ui-composer-jobs.md C-13 5.13.1, 5.13.5; P2-9). The T0
// set per target is asserted literally against the plan's table, and the two
// slices must stay a disjoint, order-preserving partition of one array.

import { describe, expect, it } from "vitest";
import {
  T0_IDS,
  TURN_ACTION_VARIANTS,
  isDisabledAction,
  isHiddenAction,
  isTurnActionVariant,
  restActions,
  t0Actions,
} from "./action-groups";
import type { TurnActionVariant } from "./action-groups";
import type { MenuAction } from "../../shell/menu";

function action(id: string, overrides: Partial<MenuAction> = {}): MenuAction {
  return { id, label: id, run: () => {}, ...overrides };
}

/** Every id the plan names, in a deliberately scrambled order. */
const ALL: MenuAction[] = [
  action("raw"),
  action("copy"),
  action("r4"),
  action("r6", { danger: true }),
  action("edit"),
  action("r2"),
  action("regenerate-party"),
  action("stop"),
  action("branch"),
  action("details"),
  action("delete-turn", { danger: true }),
  action("r5"),
  action("r1.prev"),
  action("r1.next"),
];

/** C-13 5.13.1 "Always visible (T0)", in the plan's column order. */
const EXPECTED_T0: Record<TurnActionVariant, string[]> = {
  "boundary-sealed": ["copy", "edit"],
  "primary-sealed": ["copy"],
  "primary-current": ["edit", "r2", "copy", "r6"],
  party: ["copy"],
  followup: ["copy"],
  "tail-group": ["r4", "copy"],
  greeting: ["edit"],
  live: ["stop", "copy"],
};

const GENERATION_IDS = ["r2", "r3", "r4", "r5", "r6", "delete-turn"];

describe("t0Actions", () => {
  for (const variant of TURN_ACTION_VARIANTS) {
    it(`${variant} selects the C-13 T0 set in column order`, () => {
      const ids = t0Actions(ALL, variant).map((entry) => entry.id);
      expect(ids).toEqual(EXPECTED_T0[variant]);
      expect(EXPECTED_T0[variant]).toEqual(T0_IDS[variant]);
    });
  }

  it("keeps nothing destructive on a sealed row", () => {
    for (const variant of ["boundary-sealed", "primary-sealed"] as const) {
      const selected = t0Actions(ALL, variant);
      expect(selected.some((entry) => entry.danger === true)).toBe(false);
      for (const entry of selected) expect(GENERATION_IDS).not.toContain(entry.id);
    }
  });

  it("keeps Delete on the current turn, where it is icon-only danger", () => {
    const ids = t0Actions(ALL, "primary-current").map((entry) => entry.id);
    expect(ids).toContain("r6");
  });

  it("drops hidden entries and never invents a missing id", () => {
    expect(t0Actions([action("edit", { hidden: () => true })], "greeting")).toEqual([]);
    expect(t0Actions([action("copy")], "greeting")).toEqual([]);
    // A hidden duplicate never shadows the visible entry the registry keeps.
    const withHidden = [...ALL, action("edit", { hidden: () => true })];
    expect(t0Actions(withHidden, "greeting").map((entry) => entry.id)).toEqual(["edit"]);
  });

  it("does not promote R1 or R3 into a T0 set", () => {
    for (const variant of TURN_ACTION_VARIANTS) {
      const ids = t0Actions(ALL, variant).map((entry) => entry.id);
      expect(ids).not.toContain("r1.prev");
      expect(ids).not.toContain("regenerate-party");
    }
  });
});

describe("restActions", () => {
  for (const variant of TURN_ACTION_VARIANTS) {
    it(`${variant} partitions the input without losing or reordering an entry`, () => {
      const t0 = t0Actions(ALL, variant).map((entry) => entry.id);
      const rest = restActions(ALL, variant).map((entry) => entry.id);
      const expectedRest = ALL.map((entry) => entry.id).filter(
        (id) => !t0.includes(id),
      );
      expect(rest).toEqual(expectedRest);
      expect(new Set([...t0, ...rest]).size).toBe(ALL.length);
    });
  }

  it("keeps a B2-appended stop entry last", () => {
    const withStop = [...ALL, action("stop")];
    const rest = restActions(withStop, "primary-current").map((entry) => entry.id);
    expect(rest[rest.length - 1]).toBe("stop");
  });

  it("drops hidden entries", () => {
    const rest = restActions([action("raw", { hidden: () => true })], "live");
    expect(rest).toEqual([]);
    expect(
      restActions([...ALL, action("raw", { hidden: () => true })], "live").filter(
        (entry) => entry.id === "raw",
      ),
    ).toHaveLength(1);
  });
});

describe("MenuAction flag readers", () => {
  it("resolves thunk and literal flags", () => {
    expect(isHiddenAction(action("a", { hidden: true }))).toBe(true);
    expect(isHiddenAction(action("a", { hidden: () => false }))).toBe(false);
    expect(isDisabledAction(action("a", { disabled: true }))).toBe(true);
    expect(isDisabledAction(action("a", { disabled: () => true }))).toBe(true);
    expect(isDisabledAction(action("a"))).toBe(false);
  });

  it("recognises only the eight declared variants", () => {
    for (const variant of TURN_ACTION_VARIANTS) expect(isTurnActionVariant(variant)).toBe(true);
    expect(isTurnActionVariant("sealed")).toBe(false);
    expect(isTurnActionVariant(null)).toBe(false);
  });
});
