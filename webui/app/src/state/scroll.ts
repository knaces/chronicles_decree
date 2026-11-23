// Scroll settings helpers: one effective reader, the save shape, and the
// small client-side defaults (compression keep, RBT, budget normalization).
//
// Budget arithmetic lives on the server (`POST /scroll/preview` for Settings
// and the payload report for a live chat); this module never recomputes it.
import type {
  BudgetShares,
  Defaults,
  ScrollBudgetSettings,
  ScrollSettings,
} from "../api/types";
import { loadProfile, patchProfile } from "./profile";
import { clampNumber } from "./numbers";

export const DEFAULT_RAMP_MIN = 8192;
export const DEFAULT_RAMP_MAX = 65536;
export const DEFAULT_MCW = 48000;

export const COMPRESSION_LEVELS = ["high", "middle", "low", "off"] as const;
export type CompressionLevel = (typeof COMPRESSION_LEVELS)[number];

/** Keep-rate per level (mirrors scroll.CompressionKeep). */
export function compressionKeep(level: string | undefined): number {
  switch (level) {
    case "high":
      return 0.5;
    case "low":
      return 0.8;
    case "off":
      return 0;
    default:
      return 0.65;
  }
}

/** RBT auto sizing (mirrors scroll.AutoRebuildTurns). */
export function autoRebuildTurns(mcw: number): number {
  return clampInt(Math.round(mcw / 4000), 4, 32);
}

export interface EffectiveScroll extends ScrollSettings {
  cache: NonNullable<ScrollSettings["cache"]>;
  lore: NonNullable<ScrollSettings["lore"]>;
  budget: Required<Omit<ScrollBudgetSettings, "shares">> & { shares: BudgetShares };
}

const BUDGET_DEFAULTS: EffectiveScroll["budget"] = {
  mode: "simple",
  preset: "balanced",
  compression: "middle",
  rebuild_turns: 0,
  current_turn_tokens: 0,
  current_turn_percent: 5,
  recent_rounds: 4,
  lore_tokens: 0,
  lore_percent: 25,
  lore_transient_percent: 40,
  lore_append_tokens: 0,
  lore_append_percent: 20,
  allow_lore_overage: false,
  shares: {},
  ramp_min: DEFAULT_RAMP_MIN,
  ramp_max: DEFAULT_RAMP_MAX,
};

/** Merges stored scroll over the shipped defaults (tolerant of junk). */
export function effectiveScroll(
  defaults: Defaults | null,
  stored: ScrollSettings | undefined,
): EffectiveScroll {
  const base = defaults?.user?.scroll ?? {};
  const cache = { ...(base.cache ?? {}), ...(stored?.cache ?? {}) };
  const lore = { ...(base.lore ?? {}), ...(stored?.lore ?? {}) };
  const budget = normalizeBudget({ ...(base.budget ?? {}), ...(stored?.budget ?? {}) });
  return {
    turn_grouping: stored?.turn_grouping ?? base.turn_grouping ?? "full_round",
    party_turn_grouping: stored?.party_turn_grouping ?? base.party_turn_grouping ?? "party_rows",
    cache,
    lore,
    budget,
  };
}

/** Applies the shipped fallbacks to a sparse budget block. */
export function normalizeBudget(raw: ScrollBudgetSettings | undefined): EffectiveScroll["budget"] {
  const b = raw ?? {};
  const mode = b.mode === "advanced" ? "advanced" : "simple";
  const preset = b.preset === "traditional" ? "traditional" : "balanced";
  const compression = COMPRESSION_LEVELS.includes(b.compression as CompressionLevel)
    ? (b.compression as CompressionLevel)
    : "middle";
  const rampMin = positive(b.ramp_min, BUDGET_DEFAULTS.ramp_min);
  const rampMax = positive(b.ramp_max, BUDGET_DEFAULTS.ramp_max);
  return {
    mode,
    preset,
    compression,
    rebuild_turns: clampInt(b.rebuild_turns ?? 0, 0, 256),
    current_turn_tokens: clampInt(b.current_turn_tokens ?? 0, 0, 2_000_000),
    current_turn_percent:
      b.current_turn_tokens && b.current_turn_tokens > 0
        ? 0
        : clampInt(b.current_turn_percent ?? 5, 0, 100),
    recent_rounds: clampInt(b.recent_rounds ?? 4, 0, 256),
    lore_tokens: clampInt(b.lore_tokens ?? 0, 0, 64000),
    lore_percent:
      b.lore_tokens && b.lore_tokens > 0 ? clampInt(b.lore_percent ?? 0, 0, 80) : clampInt(b.lore_percent ?? 25, 0, 80),
    lore_transient_percent: clampInt(b.lore_transient_percent ?? 40, 0, 100),
    lore_append_tokens: clampInt(b.lore_append_tokens ?? 0, 0, 64000),
    lore_append_percent:
      b.lore_append_tokens && b.lore_append_tokens > 0
        ? clampInt(b.lore_append_percent ?? 0, 0, 100)
        : clampInt(b.lore_append_percent ?? 20, 0, 100),
    allow_lore_overage: b.allow_lore_overage === true,
    shares: normalizeShares(b.shares),
    ramp_min: rampMin,
    ramp_max: rampMax > rampMin ? rampMax : BUDGET_DEFAULTS.ramp_max,
  };
}

function normalizeShares(raw: BudgetShares | undefined): BudgetShares {
  const out: BudgetShares = {};
  for (const key of ["verbatim", "compression", "reserved", "summary"] as const) {
    const value = raw?.[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = Math.min(1, Math.max(0, value));
    }
  }
  return out;
}

/**
 * Saves the whole scroll domain. Config merges are shallow, so the writer
 * must own every scroll sub-key to avoid dropping a sibling domain.
 */
export async function saveScroll(next: ScrollSettings): Promise<void> {
  await loadProfile();
  await patchProfile({ config: { scroll: next } });
}

function withoutDefaultKeys(
  value: Record<string, unknown>,
  base: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (JSON.stringify(item) !== JSON.stringify(base?.[key])) out[key] = item;
  }
  return out;
}

/**
 * Reduces an effective scroll config to the values the user actually
 * overrode, so untouched fields keep inheriting future shipped defaults.
 */
export function sparseScroll(
  effective: ScrollSettings,
  defaults: ScrollSettings | undefined,
): ScrollSettings {
  const out: ScrollSettings = {};
  if (effective.turn_grouping && effective.turn_grouping !== defaults?.turn_grouping) {
    out.turn_grouping = effective.turn_grouping;
  }
  if (effective.party_turn_grouping && effective.party_turn_grouping !== defaults?.party_turn_grouping) {
    out.party_turn_grouping = effective.party_turn_grouping;
  }
  const cache = withoutDefaultKeys(
    (effective.cache ?? {}) as Record<string, unknown>,
    defaults?.cache as Record<string, unknown> | undefined,
  );
  if (Object.keys(cache).length) out.cache = cache as ScrollSettings["cache"];
  const lore = withoutDefaultKeys(
    (effective.lore ?? {}) as Record<string, unknown>,
    defaults?.lore as Record<string, unknown> | undefined,
  );
  if (Object.keys(lore).length) out.lore = lore as ScrollSettings["lore"];
  const budget = withoutDefaultKeys(
    (effective.budget ?? {}) as Record<string, unknown>,
    defaults?.budget as Record<string, unknown> | undefined,
  );
  if (Object.keys(budget).length) out.budget = budget as ScrollSettings["budget"];
  return out;
}

function clampInt(value: number, lo: number, hi: number): number {
  return Math.round(clampNumber(value, lo, hi, lo));
}

function positive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}
