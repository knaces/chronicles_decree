// Wire shapes mirrored from the Go API.

export type Role = "user" | "assistant" | "system";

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
  origin?: string; // '' | party | universe
}

export interface SwipeState {
  variants: string[];
  index: number;
  total: number;
  dirty: boolean;
  member?: number;
}

export interface PartySettings {
  enabled: boolean;
  party_response: "grouped" | "individual";
  universe_response: "user" | "grouped" | "individual";
  sort: "position" | "random";
  group_connection: "party" | "chat";
  chain_limit: number;
  party_single_response_pre: string;
  party_single_response_post: string;
  party_group_response_pre: string;
  party_group_response_post: string;
  party_response_connection: number;
  party_generation_connection: number;
}

/** Raw per-chat overrides (absent/0 = inherit profile/universe). */
export interface PartySettingsOverride {
  enabled?: boolean;
  party_response?: "grouped" | "individual";
  universe_response?: "user" | "grouped" | "individual";
  sort?: "position" | "random";
  group_connection?: "party" | "chat";
  chain_limit?: number;
  party_single_response_pre?: string;
  party_single_response_post?: string;
  party_group_response_pre?: string;
  party_group_response_post?: string;
  party_response_connection?: number;
  party_generation_connection?: number;
}

export type PartyTrigger = "always" | "probability" | "round-robin" | "keyword";

export interface PartyConfig {
  enabled?: boolean;
  trigger?: PartyTrigger;
  probability?: number;
  keywords?: string[];
  connection_id?: number;
  state?: Record<string, unknown>;
}

export interface PartyMember {
  id: number;
  persona: number;
  config?: PartyConfig;
}

export interface Character {
  id: number;
  name: string;
  note?: string;
  description?: string;
  party_single_response_pre?: string;
  party_single_response_post?: string;
  image_style?: string;
  tags?: string[];
  config?: Record<string, unknown>;
  source?: string;
  source_key?: string;
  created_at?: number;
  updated_at?: number;
}

export interface ChatInfo {
  id: number;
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
  image_overrides?: ImageSettingsPatch;
  instructions?: Record<string, boolean>;
  post_instructions?: Record<string, boolean>;
  promptbook?: Record<string, boolean>;
  promptbook_refs?: string[];
  lorebook_refs?: string[];
}

export interface ChatSummary {
  id: number;
  universe: string;
  scenario?: string;
  created_at: number;
  last_activity: number;
  turns: number;
}

export interface UniverseSummary {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  promptbook?: string[];
  instruction_sets: number;
  scenarios: number;
}

export interface InstructionSet {
  name: string;
  note?: string;
  instructions: string;
  default_toggle?: boolean;
}

export interface UniverseScenario {
  name: string;
  note?: string;
  instruction?: string;
  post_instruction?: string;
  first_messages?: string[];
}

export interface UniverseCard {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  instructions?: InstructionSet[];
  post_instructions?: InstructionSet[];
  scenarios?: UniverseScenario[];
  image_style?: string;
  party_group_response_pre?: string;
  party_group_response_post?: string;
  promptbook?: string[];
  characters?: { key: string; name: string; description?: string }[];
  regex?: RegexRule[];
  lorebook?: Record<string, LorebookSpec>;
}

export interface LorebookScope {
  chat?: boolean;
  instructions?: boolean;
  active_party?: boolean;
  lorebooks?: boolean;
  recursion_max?: number;
  recursion_only?: number;
}

export interface LorebookSpec {
  enabled?: boolean;
  description: string;
  transient?: boolean;
  priority?: number;
  ignore_budget?: boolean;
  scope?: LorebookScope;
  turn_type?: "user" | "universe" | "any";
  match_turns?: number;
  match_token_window?: number;
  match_cooldown?: number;
  on_turn_count?: number;
  keyword: { list: string[]; fuzzy?: boolean };
  score_match?: { k?: number; b?: number; tk?: number };
  probability?: number;
}

export type LorebookType = "user" | "universe" | "chat";
export type LorebookReturn = "books" | "entries" | "complete";

export interface LorebookBook {
  type: LorebookType;
  id: string;
  name: string;
  count: number;
  entries?: string[] | Record<string, LorebookSpec>;
}

export interface LorebookBookDetail {
  type: LorebookType;
  id: string;
  name: string;
  entries: Record<string, LorebookSpec>;
}

export interface LorebookEntry extends LorebookSpec {
  id: number;
  name: string;
  type: LorebookType;
  book: string;
}

export interface Defaults {
  app: { port: number; listen: string };
  user: {
    party_group_response_pre?: string;
    party_group_response_post?: string;
    party_single_response_pre?: string;
    party_single_response_post?: string;
  };
}

export interface ConnectionSummary {
  id: number;
  name: string;
  type?: string;
}

export interface APIConfig {
  secret_name?: string;
  auth_scheme?: string;
  headers?: Record<string, string>;
  max_concurrency?: number;
}

export interface API {
  id: number;
  type: "chat" | "image" | "multimodal" | "image_textgen";
  connection: string;
  api: string;
  config?: APIConfig;
}

export interface ConnectionConfig {
  model?: string;
  tokenizer?: string;
  params?: Record<string, unknown>;
  extra_header?: Record<string, string>;
  max_concurrency?: number;
  multimodal?: {
    image?: boolean;
    audio_generate?: boolean;
    audio_stream?: boolean;
    documents?: boolean;
  };
  image_textgen_pre?: string;
  image_textgen_post?: string;
  image_width?: number;
  image_height?: number;
  image_steps?: number;
  image_cfg?: number;
  image_prompt?: string;
  image_negativeprompt?: string;
}

export interface Connection {
  id: number;
  type: "chat" | "image" | "multimodal" | "image_textgen";
  name: string;
  provider?: string;
  api_id: number;
  config?: ConnectionConfig;
}

export interface ModelInfo {
  id: string;
  owned_by?: string;
}

export interface SecretInfo {
  name: string;
  account: string;
}

export interface ConnectionTest {
  ok: boolean;
  model?: string;
  latency_ms: number;
  reply?: string;
  error?: string;
}

export interface ConnectionHealth {
  ok: boolean;
  reachable: boolean;
  status?: number;
  latency_ms: number;
  models?: number;
  error?: string;
}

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
}

export interface PromptbookEntry {
  name: string;
  note?: string;
  text: string;
  owner?: string;
  position?: number;
  created_at?: number;
  updated_at?: number;
}

export interface RegexRule {
  name: string;
  find: string;
  replace: string;
  flags?: string;
  direction?: "inbound" | "outbound" | "both";
  enabled?: boolean;
}





export type PartyJobState = "queued" | "generating" | "done" | "error";

/** One live party/universe generation shown in the queue/manager. */
export interface PartyJob {
  member: number;
  name: string;
  state: PartyJobState;
  text: string;
  error?: string;
}

export interface ImageAutoSettings {
  enabled: boolean;
  every_n: number;
  probability: number;
  source: "universe" | "any" | string;
  regex: string;
}

export interface ImageSettings {
  auto: ImageAutoSettings;
  image_connection: number;
  image_text_connection: number;
  image_style: string;
  focus: string;
  focus_text: string;
  max_tokens: number;
  max_turns: number;
  image_textgen_pre: string;
  image_textgen_post: string;
  image_width: number;
  image_height: number;
  image_steps: number;
  image_cfg: number;
  image_prompt: string;
  image_negativeprompt: string;
}

export interface ImageSettingsPatch {
  enabled?: boolean;
  every_n?: number;
  probability?: number;
  source?: string;
  regex?: string;
  image_connection?: number;
  image_text_connection?: number;
  image_style?: string;
  focus?: string;
  focus_text?: string;
  max_tokens?: number;
  max_turns?: number;
  image_textgen_pre?: string;
  image_textgen_post?: string;
  image_width?: number;
  image_height?: number;
  image_steps?: number;
  image_cfg?: number;
  image_prompt?: string;
  image_negativeprompt?: string;
}

export interface ImageView {
  id: number;
  url: string;
  ts: number;
  position: number;
  anchor_turn_id?: number | null;
  member: number;
  status: "queued" | "generating" | "ready" | "error" | "cancelled";
  origin: "auto" | "manual" | string;
  prompt?: string;
  negative?: string;
  focus?: string;
  focus_text?: string;
  width?: number;
  height?: number;
  seed?: number;
  provider?: string;
  model?: string;
  error?: string;
  created_at: number;
  updated_at: number;
}

export type GenerationState = {
  streaming: boolean;
  buffer: string;
  error: string;
  jobId?: string;
  state?: "idle" | "queued" | "running" | "done" | "error" | "cancelled";
  queuePosition?: number;
  retryAfter?: number;
  networkIssue?: boolean;
};

export type JobKind = "reply" | "regenerate" | "image";

export interface JobView {
  id: string;
  chat_id: number;
  member: number;
  kind: JobKind;
  operation: string;
  state: "queued" | "running" | "done" | "error" | "cancelled";
  phase: string;
  priority: number;
  queue_position?: number;
  prompt_text?: string;
  attempt?: number;
  max_attempts?: number;
  retry_after?: number;
  network_issue?: boolean;
  created_at: number;
  started_at?: number;
  finished_at?: number;
  error?: string;
}

export type QueueItemState = "pending" | "running" | "done" | "error";

export interface QueueItem {
  id: number;
  text: string;
  state: QueueItemState;
  error?: string;
}
