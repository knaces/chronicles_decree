// Turn action tiers (ui-composer-jobs.md C-13 5.13.1, 5.13.5; P2-9). One
// `MenuAction[]` per target -- B2's `chat/host/actions.ts` output -- is sliced
// here into the always-visible T0 row and the remainder that the kebab and the
// pointer context menu render. Pure selection by stable id: this module
// invents no action, label, confirm copy, or id.
//
// Load-bearing rules:
// - The T0 order is the C-13 column order, not the input order; `restActions`
//   keeps the input order so B2's appended `Stop generation` stays last.
// - Variants (R1) are the card's `VariantControl` (A2), not a `MenuAction` id,
//   so they never enter a T0 set even though 5.13.1 lists them per row.
// - R3's id in the live vocabulary is `regenerate-party`, not `r3`. No T0 set
//   selects it, so the kebab carries it unchanged and no id is renamed here.
// - Hidden entries belong to no visible set: the registry drops them
//   (`shell/menu.tsx` `normalizeAction`), so both slices drop them as well.
// - Nothing destructive is T0 on a sealed row (`r2`/`r4`/`r6`/`delete-turn`
//   stay in the kebab there); the current-turn row keeps Delete, per 5.13.3.
// - `live` selects `stop` when the caller's array carries it. The bar never
//   synthesizes a stop: B2 appends it in `buildMenu`, and the tail header keeps
//   its own stop control (C-13 5.13.4, G-4).

import type { MenuAction } from "../../shell/menu";

/** The eight rows of C-13 5.13.1, one variant per rendered target. */
export type TurnActionVariant =
  | "boundary-sealed"
  | "primary-sealed"
  | "primary-current"
  | "party"
  | "followup"
  | "tail-group"
  | "greeting"
  | "live";

export const TURN_ACTION_VARIANTS = [
  "boundary-sealed",
  "primary-sealed",
  "primary-current",
  "party",
  "followup",
  "tail-group",
  "greeting",
  "live",
] as const satisfies readonly TurnActionVariant[];

/** The T0 id set per variant, in the C-13 5.13.1 column order. */
export const T0_IDS: Record<TurnActionVariant, readonly string[]> = {
  "boundary-sealed": ["copy", "edit"],
  "primary-sealed": ["copy"],
  "primary-current": ["edit", "r2", "copy", "r6"],
  party: ["copy"],
  followup: ["copy"],
  "tail-group": ["r4", "copy"],
  greeting: ["edit"],
  live: ["stop", "copy"],
};

/** Everything one bar instance, its kebab, and its context menu share. */
export interface TurnActionMenuTarget {
  actions: MenuAction[];
  variant: TurnActionVariant;
  live: boolean;
}

/** `MenuAction.hidden`/`.disabled` are thunks; `shell/menu.tsx` keeps its own
 * reader private, so the bar resolves them with these two. */
function readFlag(flag: boolean | (() => boolean) | undefined): boolean {
  return typeof flag === "function" ? flag() : flag === true;
}

export function isHiddenAction(action: MenuAction): boolean {
  return readFlag(action.hidden);
}

export function isDisabledAction(action: MenuAction): boolean {
  return readFlag(action.disabled);
}

export function isTurnActionVariant(value: unknown): value is TurnActionVariant {
  return (
    typeof value === "string" &&
    (TURN_ACTION_VARIANTS as readonly string[]).includes(value)
  );
}

/** The always-visible row: the T0 ids this array actually carries, in C-13 order. */
export function t0Actions(
  actions: MenuAction[],
  variant: TurnActionVariant,
): MenuAction[] {
  const visible = actions.filter((action) => !isHiddenAction(action));
  const selected: MenuAction[] = [];
  for (const id of T0_IDS[variant]) {
    const found = visible.find((action) => action.id === id);
    if (found) selected.push(found);
  }
  return selected;
}

/** Everything else, input order preserved, for the kebab and the context menu. */
export function restActions(
  actions: MenuAction[],
  variant: TurnActionVariant,
): MenuAction[] {
  const excluded = new Set<string>(T0_IDS[variant]);
  return actions.filter(
    (action) => !isHiddenAction(action) && !excluded.has(action.id),
  );
}
