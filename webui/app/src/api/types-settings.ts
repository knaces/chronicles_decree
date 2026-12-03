// Profile and chat configuration: defaults, scroll budget, prompts.

import type { PartyGeneration, UniverseGeneration } from "./types-party";

export interface InstructGrouping {
  instruct_system_header?: string;
  instruct_system_footer?: string;
  instruct_scenario_header?: string;
  instruct_scenario_footer?: string;
  instruct_static_header?: string;
  instruct_static_footer?: string;
  instruct_volatile_header?: string;
  instruct_volatile_footer?: string;
}

export interface ImageDefaults {
  textgen_pre?: string;
  textgen_post?: string;
  focus_instructions?: Record<string, string>;
  prompt?: string;
  negative?: string;
}

export interface Defaults {
  app: { port: number; listen: string };
  /** Shipped connection-owned defaults (used by reset-to-shipped). */
  connection?: { scroll?: ConnectionScrollSettings };
  /**
   * Loader provenance: dotted group/key -> the file that last set it
   * (`defines/...`, `configs/...`, or `override/...`). UI-only labels.
   */
  sources?: Record<string, string>;
  user: {
    instruct_grouping?: InstructGrouping;
    party_generation?: PartyGeneration;
    universe_generation?: UniverseGeneration;
    scroll?: ScrollSettings;
    image?: ImageDefaults;
  };
}
export type DefaultsImportMode = "skip" | "overwrite" | "copy";

export interface DefaultsUniverseInfo {
  name: string;
  display_name: string;
  imported: boolean;
  /** In the shipped starter set (`app.starter`), preselected on first load. */
  starter: boolean;
}

export interface DefaultsCharacterInfo {
  key: string;
  name: string;
  imported: boolean;
  /** In the shipped starter set (`app.starter`), preselected on first load. */
  starter: boolean;
}

export interface DefaultsCatalog {
  universes: DefaultsUniverseInfo[];
  characters: DefaultsCharacterInfo[];
  warnings?: string[];
}

export interface DefaultsImportReport {
  universes: {
    added: number;
    updated: number;
    overwritten: number;
    renamed: number;
    skipped: number;
    duplicate: number;
  };
  characters: {
    added: number;
    updated: number;
    duplicates: number;
    skipped: number;
    warnings?: string[];
  };
  warnings?: string[];
}

/** Per-chat window budget override (0/absent = inherit). */
export interface ContextSettings {
  max_tokens?: number;
  rebuild_turns?: number;
}

/** Per-chat browser-compression override (absent = inherit profile). */
export interface CompressorSettings {
  enabled?: boolean;
  rate?: number;
  keep_turns?: number;
  min_chars?: number;
  chunk_size?: number;
  chunk_overlap?: number;
  model?: string;
  quantize?: "auto" | "q8" | "q4" | "q4f16" | "fp16" | "fp32";
}

export interface ScrollCacheSettings {
  ttl_secs?: number;
  death_secs?: number;
  previous_response_id?: "auto" | "on" | "off";
  prompt_cache_key?: "auto" | "on" | "off";
}

/** Profile-wide lore allocation (user.config.scroll.lore). */
export interface ScrollLoreSettings {
  tokens?: number;
  percent?: number;
  transient_percent?: number;
  append_tokens?: number;
  append_percent?: number;
  allow_overage?: boolean;
}

/** AT shares. An absent key uses the formula; an explicit 0 disables it. */
export interface BudgetShares {
  verbatim?: number;
  compression?: number;
  reserved?: number;
  summary?: number;
}

/** Simple/Advanced budget configuration (connection.config.scroll.budget). */
export interface ScrollBudgetSettings {
  mode?: "simple" | "advanced";
  preset?: "balanced" | "traditional";
  /** 0 = auto (MCW / 4000, clamped 4..32). */
  rebuild_turns?: number;
  current_turn_tokens?: number;
  current_turn_percent?: number;
  recent_rounds?: number;
  shares?: BudgetShares;
  ramp_min?: number;
  ramp_max?: number;
}

/** Connection-owned budget and cache lifecycle (connection.config.scroll). */
export interface ConnectionScrollSettings {
  budget?: ScrollBudgetSettings;
  cache?: ScrollCacheSettings;
}

/** Simple-mode AT split returned by POST /connections/scroll-shares. */
export interface ScrollShareSplit {
  mcw: number;
  reserved: number;
  verbatim: number;
  compression: number;
  summary: number;
  scale: number;
  preset: "balanced" | "traditional";
}

/** Profile-wide Scroll settings: grouping and the lore budget. */
export interface ScrollSettings {
  turn_grouping?: "full_round" | "party_rows";
  party_turn_grouping?: "full_round" | "party_rows";
  lore?: ScrollLoreSettings;
}
export interface PromptbookEntry {
  name: string;
  note?: string;
  text: string;
  placement?: "instruction" | "post";
  scope?: string[];
  created_by?: string;
  version?: string;
  position?: number;
  created_at?: number;
  updated_at?: number;
  /** Decoded creation date (YYYY-MM-DD) from the name code. */
  created?: string;
  /** True only for the canonical entry recorded as a shipped preset. */
  shipped?: boolean;
  /** True when a shipped preset's stored content differs from the shipment. */
  edited?: boolean;
}
export type RegexTarget =
  | "user_message"
  | "party_message"
  | "party_generation_request"
  | "to_user_response"
  | "to_party_response"
  | "to_party_generation";

export interface RegexRule {
  /** Stable id used by per-chat enable overrides. */
  id?: string;
  name: string;
  /** Metadata only; never prompt text. */
  note?: string;
  /** Message targets; all must belong to the rule's section. */
  targets?: RegexTarget[];
  /** From-provider stream capture regexes (both or neither). */
  boundary_begin?: string;
  boundary_end?: string;
  find: string;
  replace: string;
  /** Optional prompt command run per match; $1..$n expand from the groups. */
  command?: string;
  flags?: string;
  /** Apply find to the first match only. */
  capture_once?: boolean;
  /** To-provider block groups. */
  instruction?: boolean;
  lore?: boolean;
  scenario?: boolean;
  history?: boolean;
  /** History cutoff, newest-first: -1 default (all), 0 (minus last reply), x. */
  older_than?: number;
  enabled?: boolean;
}

/** Profile/card rule storage: two separate sections. */
export interface RegexRuleSet {
  to_provider?: RegexRule[];
  from_provider?: RegexRule[];
}

/** One leaf whose shipped value differs from the profile value. */
export interface SeedFieldDiff {
  field: string;
  /** Shipped value; also the reset baseline for an edited leaf. */
  shipped: unknown;
  /** Profile value; absent when the leaf is unset. */
  current?: unknown;
}

/** One profile seed unit's provenance (GET /profile/seeds). */
export interface SeedStatus {
  id: string;
  /** seeded | edited | missing */
  status: string;
  source: string;
  source_version: string;
  /** The shipped origin changed after this unit was seeded. */
  outdated: boolean;
  edited_fields?: string[];
  /**
   * Server-computed shipped-vs-current leaves. Present when the unit is
   * outdated or has edited leaves; the shipped side is the reset baseline.
   */
  diff?: SeedFieldDiff[];
}

/** Catalog-level prompt decision for the shipped defaults. */
export interface SeedUpdate {
  catalog_version: string;
  skipped_version?: string;
  outdated: string[];
  prompt: boolean;
}

/** GET /profile/seeds and POST /profile/seeds/skip payload. */
export interface SeedList {
  seeds: SeedStatus[];
  update: SeedUpdate;
}

/** Per-unit outcome of a scoped reimport. */
export interface SeedReport {
  updated: string[];
  unchanged: string[];
  skipped: string[];
}