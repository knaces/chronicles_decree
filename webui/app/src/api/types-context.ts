// Prompt payload previews and the Scroll budget report.

export interface PayloadMessage {
  role: string;
  content: string;
}

export interface PayloadBlock {
  section: string;
  source: string;
  name?: string;
  role?: string;
  turn_id?: number;
  member?: number | null;
  tokens?: number;
  text: string;
}

export interface PayloadPreview {
  connection_id?: number;
  provider?: string;
  model?: string;
  base_url?: string;
  stream: boolean;
  blocks: PayloadBlock[];
  messages: PayloadMessage[];
  body?: Record<string, unknown> | null;
  warning?: string;
  /** Profile shape this preview describes (scene when omitted). */
  kind?: string;
  /** Stable prefix covered by the provider cache key and response-id gate. */
  prefix_hash?: string;
  /** Measured total after trimming (includes the draft). */
  total_tokens?: number;
  /** Prefix-derived provider cache key; empty when caching is off. */
  prompt_cache_key?: string;
  /** Estimated size of the synthetic/volatile tail after the cached prefix. */
  tail_tokens?: number;
  /** History blocks dropped by the prompt budget. */
  budget_trimmed?: number;
  /** The prompt still exceeds the window after trimming. */
  budget_over?: boolean;
  /** Party-reaction prompts that share the scene prefix (debug preview). */
  party?: PayloadPartyPreview[];
}

export interface PayloadPartyPreview {
  label: string;
  member?: number;
  /** Party profile shape that will run (party-piggyback or party-short). */
  kind?: string;
  prefix_hash?: string;
  total_tokens?: number;
  prompt_cache_key?: string;
  messages: PayloadMessage[];
}

/** Prompt sections in payload order (cache-critical, never sorted). */
export type ContextSection = "static" | "scroll" | "transient" | "volatile";

/** One stitched context block with its window metadata. */
export interface ContextBlock extends PayloadBlock {
  section: ContextSection;
  tokens: number;
  /** Middle-buffer turn rendered from chatlog.compressed_text. */
  compressed?: boolean;
}

/** Measured hard-block usage. */
export interface BudgetHard {
  instruct: number;
  current_turn: number;
  recent: number;
  /** LB: actual lore usage, never the ceiling. */
  lore: number;
  lore_baked?: number;
  lore_transient?: number;
}

/** AT bucket caps. Summary is the residual. */
export interface BudgetTargets {
  reserved: number;
  verbatim: number;
  compression: number;
  summary: number;
}

/** Actual fill after allocation. */
export interface BudgetUsed {
  verbatim: number;
  compression: number;
  summary: number;
  appends: number;
  transient_lore: number;
}

/** The payload budget snapshot. The UI must render this, never recompute. */
export interface BudgetReport {
  mode: "simple" | "advanced";
  preset?: string;
  compression?: string;
  mcw: number;
  scale: number;
  hard: BudgetHard;
  lore_budget?: number;
  lore_overage?: number;
  at: number;
  targets: BudgetTargets;
  used: BudgetUsed;
  summary_on?: boolean;
  /** Set when INSTRUCT + CT alone exceed MCW; the pull fails instead of warning. */
  hard_error?: string;
  warnings?: string[];
}

/** GET /chats/{id}/context: blocks plus the window budget. */
export interface ContextPayload {
  blocks: ContextBlock[];
  total_tokens: number;
  budget?: BudgetReport;
  warnings?: string[];
  lore_baked_tokens?: number;
  lore_budget?: number;
  lore_dropped?: string[];
  lore_warning?: string;
  max_window: number;
  rebuild_turns: number;
  turns_since_rebuild: number;
  prompt_cache_key?: string;
  previous_response_id?: string;
}
