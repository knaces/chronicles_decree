// Profile-wide Scroll settings: grouping and the lore budget.
//
// Budget, rebuild cadence, and cache lifecycle are connection-owned (see
// state/connection-scroll.ts); the chat Context inspector is the live budget
// surface, so this module never plans or previews a budget.
import type { ScrollLoreSettings, ScrollSettings } from "../api/types";
import { patchProfile } from "./profile";
import { clampNumber } from "./numbers";

export interface EffectiveLore {
  tokens: number;
  percent: number;
  transient_percent: number;
  append_tokens: number;
  append_percent: number;
  allow_overage: boolean;
}

export interface EffectiveScroll {
  turn_grouping: "full_round" | "party_rows";
  party_turn_grouping: "full_round" | "party_rows";
  lore: EffectiveLore;
}

// Tolerates a legacy or malformed store; the profile normally carries the
// full materialized value, so these are not a shipped-file mirror.
const LORE_DEFAULTS: EffectiveLore = {
  tokens: 0,
  percent: 25,
  transient_percent: 40,
  append_tokens: 0,
  append_percent: 10,
  allow_overage: false,
};

/** Normalizes the profile Scroll value for the lore/grouping editor. */
export function effectiveScroll(stored: ScrollSettings | undefined): EffectiveScroll {
  return {
    turn_grouping: stored?.turn_grouping === "party_rows" ? "party_rows" : "full_round",
    party_turn_grouping:
      stored?.party_turn_grouping === "full_round" ? "full_round" : "party_rows",
    lore: normalizeLore(stored?.lore),
  };
}

/** Applies the tolerant fallbacks and server clamps to a sparse lore block. */
export function normalizeLore(raw: ScrollLoreSettings | undefined): EffectiveLore {
  return {
    tokens: clampInt(raw?.tokens, LORE_DEFAULTS.tokens, 0, 64000),
    percent: clampInt(raw?.percent, LORE_DEFAULTS.percent, 0, 80),
    transient_percent: clampInt(
      raw?.transient_percent,
      LORE_DEFAULTS.transient_percent,
      0,
      100,
    ),
    append_tokens: clampInt(raw?.append_tokens, LORE_DEFAULTS.append_tokens, 0, 64000),
    append_percent: clampInt(raw?.append_percent, LORE_DEFAULTS.append_percent, 0, 100),
    allow_overage: raw?.allow_overage === true,
  };
}

/**
 * Saves the profile-wide Scroll domain. `sparse.MergeDeep` merges objects, so
 * the lore subtree replaces the stored one (no dotted clears needed).
 */
export async function saveScroll(next: EffectiveScroll): Promise<void> {
  await patchProfile({
    config: {
      scroll: {
        turn_grouping: next.turn_grouping,
        party_turn_grouping: next.party_turn_grouping,
        lore: next.lore,
      },
    },
  });
}

function clampInt(value: unknown, fallback: number, lo: number, hi: number): number {
  return Math.round(clampNumber(value, lo, hi, fallback));
}
