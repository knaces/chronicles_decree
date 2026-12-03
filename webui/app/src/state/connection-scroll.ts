// Connection-owned Scroll budget/cache helpers.
//
// The connection editor renders the full effective block. A missing stored
// `config.scroll` means the shipped connection.scroll block; `reset to shipped`
// clears the key instead of copying the defaults into the row.
import type {
  BudgetShares,
  ConnectionScrollSettings,
  ScrollBudgetSettings,
  ScrollCacheSettings,
} from "../api/types";

export interface EffectiveConnectionBudget {
  mode: "simple" | "advanced";
  preset: "balanced" | "traditional";
  rebuild_turns: number;
  current_turn_tokens: number;
  current_turn_percent: number;
  recent_rounds: number;
  shares: BudgetShares;
  ramp_min: number;
  ramp_max: number;
}

export interface EffectiveConnectionCache {
  ttl_secs: number;
  death_secs: number;
  previous_response_id: "auto" | "on" | "off";
  prompt_cache_key: "auto" | "on" | "off";
}

export interface EffectiveConnectionScroll {
  budget: EffectiveConnectionBudget;
  cache: EffectiveConnectionCache;
}

// Fallback only for an older server that omitted connection_scroll. The
// shipped effective block normally arrives from GET /profile/effective.
const FALLBACK: EffectiveConnectionScroll = {
  budget: {
    mode: "simple",
    preset: "balanced",
    rebuild_turns: 0,
    current_turn_tokens: 0,
    current_turn_percent: 5,
    recent_rounds: 4,
    shares: {},
    ramp_min: 8192,
    ramp_max: 65536,
  },
  cache: {
    ttl_secs: 86400,
    death_secs: 604800,
    previous_response_id: "auto",
    prompt_cache_key: "auto",
  },
};

/** Normalizes the shipped connection block for a new connection / reset. */
export function connectionScrollDefaults(
  shipped?: ConnectionScrollSettings,
): EffectiveConnectionScroll {
  return effectiveConnectionScroll(undefined, shipped);
}

/**
 * Overlays a stored connection block on the shipped block. Present leaves win;
 * absent leaves inherit the shipped value.
 */
export function effectiveConnectionScroll(
  stored: ConnectionScrollSettings | undefined,
  shipped?: ConnectionScrollSettings,
): EffectiveConnectionScroll {
  const b = stored?.budget ?? {};
  const sb = shipped?.budget ?? {};
  const c = stored?.cache ?? {};
  const sc = shipped?.cache ?? {};
  const rampMin = number(
    b.ramp_min,
    number(sb.ramp_min, FALLBACK.budget.ramp_min, 0),
    0,
    2_000_000,
  );
  const rampMax = number(
    b.ramp_max,
    number(sb.ramp_max, FALLBACK.budget.ramp_max, 0),
    0,
    2_000_000,
  );
  return {
    budget: {
      mode: choice(b.mode, ["simple", "advanced"], sb.mode ?? FALLBACK.budget.mode),
      preset: choice(b.preset, ["balanced", "traditional"], sb.preset ?? FALLBACK.budget.preset),
      rebuild_turns: number(
        b.rebuild_turns,
        number(sb.rebuild_turns, FALLBACK.budget.rebuild_turns, 0),
        0,
        256,
      ),
      current_turn_tokens: number(
        b.current_turn_tokens,
        number(sb.current_turn_tokens, FALLBACK.budget.current_turn_tokens, 0),
        0,
        2_000_000,
      ),
      current_turn_percent: number(
        b.current_turn_percent,
        number(sb.current_turn_percent, FALLBACK.budget.current_turn_percent, 0),
        0,
        100,
      ),
      recent_rounds: number(
        b.recent_rounds,
        number(sb.recent_rounds, FALLBACK.budget.recent_rounds, 0),
        0,
        256,
      ),
      shares: normalizeShares(b.shares ?? sb.shares ?? FALLBACK.budget.shares),
      ramp_min: rampMin,
      ramp_max: rampMax > rampMin ? rampMax : FALLBACK.budget.ramp_max,
    },
    cache: {
      ttl_secs: number(c.ttl_secs, number(sc.ttl_secs, FALLBACK.cache.ttl_secs, 0), 0),
      death_secs: number(c.death_secs, number(sc.death_secs, FALLBACK.cache.death_secs, 0), 0),
      previous_response_id: choice(
        c.previous_response_id,
        ["auto", "on", "off"],
        sc.previous_response_id ?? FALLBACK.cache.previous_response_id,
      ),
      prompt_cache_key: choice(
        c.prompt_cache_key,
        ["auto", "on", "off"],
        sc.prompt_cache_key ?? FALLBACK.cache.prompt_cache_key,
      ),
    },
  };
}

/** Stored wire shape for an edited (or stored) connection scroll block. */
export function connectionScrollPayload(
  value: EffectiveConnectionScroll,
): ConnectionScrollSettings {
  return {
    budget: {
      ...value.budget,
      shares: { ...value.budget.shares },
    },
    cache: { ...value.cache },
  };
}

/** Percent view of one share (undefined = formula). */
export function sharePercent(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(Math.round(value * 100))
    : "";
}

/** Summary is the AT remainder after R + V + C. */
export function summaryPercent(budget: ScrollBudgetSettings): number {
  const shares = budget.shares ?? {};
  const used = (shares.reserved ?? 0) + (shares.verbatim ?? 0) + (shares.compression ?? 0);
  return Math.max(0, Math.round((1 - used) * 100));
}

function normalizeShares(raw: BudgetShares | undefined): BudgetShares {
  const out: BudgetShares = {};
  for (const key of ["verbatim", "compression", "reserved", "summary"] as const) {
    const value = raw?.[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = clamp(value, 0, 1);
    }
  }
  return out;
}

function number(value: unknown, fallback: number, lo: number, hi = Number.MAX_SAFE_INTEGER): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(clamp(value, lo, hi))
    : fallback;
}

function choice<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

// Re-exported for callers that build a cache-only patch.
export type { ScrollCacheSettings };
