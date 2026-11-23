// Chat turns, drafts, session info, and chat-scoped state.

import type { ImageSettings, ImageSettingsPatch } from "./types-image";
import type { PartySettings, PartySettingsOverride } from "./types-party";
import type { CompressorSettings, ContextSettings } from "./types-settings";

export type Role = "user" | "assistant" | "system";

export interface PromptMeta {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cache_read_tokens?: number;
  cache_creation_tokens?: number;
  time_to_generate_ms?: number;
  first_token_ms?: number;
  generated_at?: number;
  finished_at?: number;
  stale?: boolean;
  model?: string;
  connection_id?: number;
  source?: "usage" | "estimate" | string;
  request?: unknown;
  request_bytes?: number;
  request_truncated?: boolean;
}

export interface TurnMeta {
  group_id?: string;
  slot?: string;
  phase?: string;
  group_mode?: "individual" | "grouped" | string;
  owner_kind?: "universe" | "party" | "greeting" | "user" | "system" | string;
  owner_member?: number;
  target_kind?: "user" | "universe" | "party" | "party_group" | "system" | string;
  target_member?: number;
  target_members?: number[];
  reply_to_turn_id?: number;
  reply_to_turn_ids?: number[];
  reply_to_draft_keys?: string[];
  anchor_turn_id?: number;
  /** Generation job that produced this draft/turn (debug correlation). */
  job_id?: string;
  source?: "llm" | "injected" | "manual" | string;
  system?: boolean;
  extra?: Record<string, unknown>;
  prompt?: PromptMeta;
}

export interface ChatTurn {
  id: number;
  ts: number;
  role: Role;
  member: number | null;
  text: string;
  summary?: string | null;
  compressed: boolean;
  compressed_text?: string | null;
  position: number;
  origin?: string; // '' | greeting | party | universe
  meta?: TurnMeta;
}

/** One pull window of turns plus its older-history cursor. */
export interface TurnWindow {
  turns: ChatTurn[];
  has_more: boolean;
  next_before: number;
}

export interface TurnWindowQuery {
  before?: number;
  limit?: number;
  role?: string;
  member?: string | number;
  origin?: string;
  q?: string;
  focus?: number;
}

export interface HistoryConfig {
  main_turns: number;
  older_turns: number;
  main_images: number;
  older_images: number;
  default_filter: "all" | "user" | "assistant" | "party" | "universe";
}

// Chat-level sparse history patch: every config field plus the clear list.
export type HistorySettingsPatch = Partial<HistoryConfig> & {
  clear?: (keyof HistoryConfig)[];
};

export interface DraftState {
  draft_key: string;
  group_id: string;
  slot: string;
  kind: "greeting" | "reply" | "party" | "universe_reaction" | string;
  owner_kind: string;
  owner_member?: number;
  target_kind: string;
  target_member?: number;
  target_members?: number[];
  reply_to_turn_ids?: number[];
  reply_to_draft_keys?: string[];
  variants: string[];
  /** Parallel reasoning ("thinking") per variant, when the provider sent any. */
  reasons?: string[];
  /** Parallel prompt metadata per variant. */
  prompts?: PromptMeta[];
  index: number;
  total: number;
  dirty: boolean;
  stale: boolean;
  /** Reserved slot whose call has not produced a variant yet. */
  pending?: boolean;
  can_regenerate: boolean;
  target_turn_id?: number;
  position: number;
  anchor_turn_id?: number;
  auto_commit_at?: number;
  meta?: TurnMeta;
}

export interface DraftGroup {
  group_id: string;
  anchor_turn_id?: number;
  state: string;
  auto_commit_at?: number;
  drafts: DraftState[];
}
export interface ChatInfo {
  id: number;
  name?: string;
  branch_of?: number;
  branch_turn?: number;
  universe: string;
  scenario?: string;
  greeting_index?: number;
  connection_id?: number;
  created_at: number;
  last_activity: number;
  turns: number;
  party?: PartySettings;
  party_overrides?: PartySettingsOverride;
  image?: ImageSettings;
  image_inherited?: ImageSettings;
  image_overrides?: ImageSettingsPatch;
  history?: HistoryConfig;
  history_inherited?: HistoryConfig;
  history_overrides?: HistorySettingsPatch;
  context?: ContextSettings;
  compressor?: CompressorSettings;
  greetings?: string[];
  instructions?: Record<string, boolean>;
  post_instructions?: Record<string, boolean>;
  promptbook?: Record<string, boolean>;
  promptbook_refs?: string[];
  lorebook_refs?: string[];
  state_enabled?: boolean;
  /** Chat-level action toggles (currently `db` = the model <db> block). */
  actions?: Record<string, boolean>;
  /** Per-chat disabled rule ids (JSON list). */
  regex_disabled?: string[];
}
// One named chat-state note (prompt-injected). Section defaults to
// volatile; static/transient are opt-in placements.
export interface StateEntry {
  name: string;
  note?: string;
  text: string;
  section?: "static" | "volatile" | "transient";
  order?: number;
  enabled?: boolean;
  /** The model may rewrite this note from a <state> reply block. */
  writable?: boolean;
}

export interface ChatState {
  entries: StateEntry[];
  enabled: boolean;
  /** The chat-level <db> command-block toggle (off by default). */
  db_action?: boolean;
}

/** One executed composer /db command. */
export interface DBCommandResult {
  action: "get" | "set";
  turn_id?: number;
  draft_key?: string;
  field: string;
  value?: string;
}

export interface ChatSummary {
  id: number;
  name?: string;
  branch_of?: number;
  universe: string;
  scenario?: string;
  created_at: number;
  last_activity: number;
  turns: number;
}
