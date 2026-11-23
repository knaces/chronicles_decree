// Scroll budget helpers: one effective settings reader, the shipped
// Simple/Advanced formula for the settings preview, and the save shape.
//
// The authoritative per-pull numbers always come from the server payload
// (BudgetReport). This module exists so Settings → Scroll can show what the
// configured formula would do at a chosen window size.
import type {
  BudgetHard,
  BudgetReport,
  BudgetShares,
  BudgetTargets,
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

/** LORE_BUDGET ceiling: min of the configured token and percent sides. */
export function loreBudgetFor(mcw: number, budget: ScrollBudgetSettings | undefined): number {
  const b = budget ?? {};
  const tokens = positive(b.lore_tokens, 0);
  const percent = positive(b.lore_percent, 0);
  const caps: number[] = [];
  if (tokens > 0) caps.push(tokens);
  if (percent > 0 && mcw > 0) caps.push(Math.round((mcw * percent) / 100));
  return caps.length ? Math.min(...caps) : 0;
}

export interface SharePreview {
  scale: number;
  reserved: number;
  verbatim: number;
  compression: number;
  summaryOn: boolean;
  warnings: string[];
}

/** Resolves the AT shares for the configured mode (mirrors resolveShares). */
export function resolveShares(mcw: number, budget: ScrollBudgetSettings | undefined): SharePreview {
  const b = normalizeBudget(budget);
  const scale = budgetScale(mcw, b.ramp_min, b.ramp_max);
  let reserved = 0.15 + 0.05 * scale;
  let verbatim = 0.55 - 0.1 * scale;
  let compression = 0.2 + 0.05 * scale;
  let summaryOn = true;
  if (b.mode === "advanced") {
    if (b.shares.reserved !== undefined) reserved = b.shares.reserved;
    if (b.shares.verbatim !== undefined) verbatim = b.shares.verbatim;
    if (b.shares.compression !== undefined) compression = b.shares.compression;
    if (b.shares.summary !== undefined) summaryOn = b.shares.summary > 0;
  } else if (b.preset === "traditional") {
    compression = 0;
    summaryOn = false;
    verbatim = 1 - reserved;
  }
  if (b.compression === "off") compression = 0;
  const warnings: string[] = [];
  reserved = Math.max(0, reserved);
  verbatim = Math.max(0, verbatim);
  compression = Math.max(0, compression);
  if (reserved + verbatim + compression > 1) {
    const over = reserved + verbatim + compression - 1;
    const remaining = Math.max(0, compression - over);
    const dropped = over - (compression - remaining);
    compression = remaining;
    verbatim = Math.max(0, verbatim - dropped);
    if (verbatim === 0) reserved = 1;
    warnings.push("shares exceed 100%; clamped");
  }
  return { scale, reserved, verbatim, compression, summaryOn, warnings };
}

export interface BudgetPreview {
  mcw: number;
  scale: number;
  hard: BudgetHard;
  loreBudget: number;
  at: number;
  targets: BudgetTargets;
  summaryOn: boolean;
  warnings: string[];
}

/**
 * Settings-preview planner. It mirrors the server arithmetic but leaves the
 * per-chat hard blocks at zero (they are only known from the live payload).
 */
export function planPreview(
  mcw: number,
  budget: ScrollBudgetSettings | undefined,
  hard?: Partial<BudgetHard>,
): BudgetPreview {
  const size = positive(mcw, DEFAULT_MCW);
  const b = normalizeBudget(budget);
  const shares = resolveShares(size, b);
  const currentTurn =
    hard?.current_turn ??
    (b.current_turn_tokens > 0
      ? Math.min(size, b.current_turn_tokens)
      : Math.min(4000, Math.max(512, Math.round((size * b.current_turn_percent) / 100))));
  const resolvedHard: BudgetHard = {
    instruct: Math.max(0, hard?.instruct ?? 0),
    state: Math.max(0, hard?.state ?? 0),
    current_turn: Math.max(0, currentTurn),
    recent: Math.max(0, hard?.recent ?? 0),
    lore: Math.max(0, hard?.lore ?? 0),
    lore_baked: hard?.lore_baked,
    lore_transient: hard?.lore_transient,
  };
  const at = Math.max(
    0,
    size - resolvedHard.instruct - resolvedHard.current_turn - resolvedHard.recent - resolvedHard.lore,
  );
  const targets: BudgetTargets = {
    reserved: Math.round(shares.reserved * at),
    verbatim: Math.round(shares.verbatim * at),
    compression: Math.round(shares.compression * at),
    summary: 0,
  };
  if (shares.summaryOn) {
    targets.summary = Math.max(
      0,
      at - targets.reserved - targets.verbatim - targets.compression,
    );
  }
  const warnings = [...shares.warnings];
  const sum = resolvedHard.instruct + resolvedHard.current_turn + resolvedHard.recent + resolvedHard.lore;
  if (sum > size) {
    warnings.push(`hard requirements use ${sum} of ${size} tokens; every turn will rebuild`);
  } else if (at === 0) {
    warnings.push(`hard requirements use all ${size} tokens; history has no room`);
  } else if (at < size / 10) {
    warnings.push(`history budget is only ${at} of ${size} tokens`);
  }
  return {
    mcw: size,
    scale: shares.scale,
    hard: resolvedHard,
    loreBudget: loreBudgetFor(size, b),
    at,
    targets,
    summaryOn: shares.summaryOn,
    warnings,
  };
}

/** The budget-report shape the bar renders, for previews. */
export function previewReport(preview: BudgetPreview): BudgetReport {
  return {
    mode: "simple",
    mcw: preview.mcw,
    scale: preview.scale,
    hard: preview.hard,
    lore_budget: preview.loreBudget,
    at: preview.at,
    targets: preview.targets,
    used: {
      verbatim: 0,
      compression: 0,
      summary: 0,
      appends: 0,
      transient_lore: 0,
    },
    summary_on: preview.summaryOn,
    warnings: preview.warnings,
  };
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

function budgetScale(mcw: number, rampMin: number, rampMax: number): number {
  if (rampMin <= 0) rampMin = DEFAULT_RAMP_MIN;
  if (rampMax <= rampMin) rampMax = DEFAULT_RAMP_MAX;
  if (mcw <= rampMin) return 0;
  if (mcw >= rampMax) return 1;
  return (mcw - rampMin) / (rampMax - rampMin);
}

function clampInt(value: number, lo: number, hi: number): number {
  return Math.round(clampNumber(value, lo, hi, lo));
}

function positive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}
