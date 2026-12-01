// Chat turns, session info, and chat-scoped state.

import type { ImageSettings, ImageSettingsPatch } from "./types-image";
import type { JobView } from "./types-jobs";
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
  anchor_turn_id?: number;
  /** Generation job that produced this turn (debug correlation). */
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

/** One selectable candidate for a current-turn slot. */
export interface SyncCandidate {
  id: string;
  text: string;
  reasoning?: string;
  summary?: string;
  dirty?: boolean;
}

/** One ordered slot in the current turn (user | main | party:<id> | universe:<n>). */
export interface SyncSlot {
  key: string;
  tmp_id?: string;
  member: number;
  target_id: number;
  target_ids?: number[];
  candidates: SyncCandidate[];
  index: number;
  committed: number;
  position: number;
  pending: boolean;
  locked?: boolean;
  job_id?: string;
  error?: string;
}

export interface ChatSyncTurn {
  anchor_id: number;
  parent_id?: number;
  position?: number;
  locked?: boolean;
  slots: SyncSlot[];
}

export interface ChatSyncSnapshot {
  epoch: number;
  seq: number;
  history: ChatTurn[];
  current_turn: ChatSyncTurn;
  jobs?: JobView[];
}

export interface ChatSyncCheck {
  epoch: number;
  seq: number;
  anchor_id?: number;
  healthy: boolean;
}

export interface ChatSyncEventData {
  anchor_id?: number;
  parent_id?: number;
  position?: number;
  locked?: boolean;
  slots?: SyncSlot[];
  turn_id?: string;
  tmp_id?: string;
  slot?: string;
  member?: number;
  target_id?: number;
  candidate_id?: string;
  stream_seq?: number;
  text?: string;
  reasoning?: string;
  summary?: string;
  chars?: number;
  replacement?: string;
  final?: boolean;
  committed_id?: number;
  error?: string;
  code?: string;
  turn?: ChatTurn;
  id?: number;
  ids?: number[];
}

export interface ChatSyncEvent {
  seq: number;
  name: string;
  data: ChatSyncEventData;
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
  /** Chat-level action toggles (currently `db` = the model <db> block). */
  actions?: Record<string, boolean>;
  /** Per-chat disabled rule ids (JSON list). */
  regex_disabled?: string[];
}
/** One executed composer /db command. */
export interface DBCommandResult {
  action: "get" | "set";
  turn_id?: number;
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
