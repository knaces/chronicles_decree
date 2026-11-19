// Wire shapes mirrored from the Go API.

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

export interface PacingControl {
  select: string[];
  index: number;
}

export interface PartyGeneration {
  single: string;
  group: string;
  post_instruct: string;
}

export interface UniverseUserGeneration {
  header: string;
  footer: string;
  final_instruct: string;
}

export interface UniversePartyGeneration {
  pacing: PacingControl;
  header: string;
  footer: string;
  post_instruct: string;
  final_instruct: string;
  connection_id?: number;
}

export interface UniverseGeneration {
  user: UniverseUserGeneration;
  party: UniversePartyGeneration;
}

/** Sparse override shape (pacing may carry only an index). */
export interface UniverseGenerationOverride {
  user?: Partial<UniverseUserGeneration>;
  party?: Omit<Partial<UniversePartyGeneration>, "pacing"> & {
    pacing?: { select?: string[]; index?: number };
  };
}

export interface PartySettings {
  enabled: boolean;
  party_response: "grouped" | "individual" | "individual-turn";
  universe_response: "user" | "grouped" | "individual";
  sort: "position" | "random";
  group_connection: "party" | "chat";
  chain_limit: number;
  party_response_connection: number;
  party_generation_connection: number;
  party_generation: PartyGeneration;
  universe_generation: UniverseGeneration;
  universe_response_state_notes: boolean;
}

/** Raw per-chat overrides (absent/0 = inherit profile/universe). */
export interface PartySettingsOverride {
  enabled?: boolean;
  party_response?: "grouped" | "individual" | "individual-turn";
  universe_response?: "user" | "grouped" | "individual";
  sort?: "position" | "random";
  group_connection?: "party" | "chat";
  chain_limit?: number;
  party_response_connection?: number;
  party_generation_connection?: number;
  party_generation?: Partial<PartyGeneration>;
  universe_generation?: UniverseGenerationOverride;
  universe_response_state_notes?: boolean;
  clear?: string[];
}

export type PartyTurnBasis = "universe" | "round" | "any";

export interface PartyTurnTrigger {
  /** 0 = disabled, 1 = always, 2+ = fire every N turns. */
  every?: number;
  basis?: PartyTurnBasis;
}

export interface PartyProbabilityTrigger {
  /** 0..1 chance per turn. */
  chance?: number;
}

export interface PartyKeywordTrigger {
  keywords?: string[];
}

export interface PartyToggleTrigger {
  keywords?: string[];
  active?: boolean;
}

/** Concurrent triggers: any enabled trigger can make the member speak. */
export interface PartyTriggers {
  turn?: PartyTurnTrigger;
  probability?: PartyProbabilityTrigger;
  keywords?: PartyKeywordTrigger;
  toggle?: PartyToggleTrigger;
}

export interface PartyConfig {
  enabled?: boolean;
  triggers?: PartyTriggers;
  connection_id?: number;
  state?: Record<string, unknown>;
}

export interface PartyMember {
  id: number;
  persona: number;
  config?: PartyConfig;
}

export interface CharacterEntry {
  /** Prompt text; empty content never renders. */
  content?: string;
  enabled?: boolean;
  transient?: boolean;
  priority?: number;
  ignore_budget?: boolean;
  scope?: LorebookScope;
  turn_type?: "user" | "universe" | "any";
  match_turns?: number;
  match_token_window?: number;
  match_cooldown?: number;
  on_turn_count?: number;
  keyword?: { list: string[]; fuzzy?: boolean };
  score_match?: { k?: number; b?: number; tk?: number };
  probability?: number;
}

export interface ImageAsset {
  /** Stored file name (stable id). */
  file: string;
  /** Free-form tags such as `default`, `expression:happy`, `state:wounded`. */
  tags?: string[];
  /** Meta note; never prompt text. */
  note?: string;
}

/** One "Imagine" request for a character portrait or universe cover. */
export interface ImagineRequest {
  prompt?: string;
  negative?: string;
  style?: string;
  /** Extra tags for the resulting gallery asset. */
  tags?: string[];
  seed?: number;
}

/** One template scan result from POST /characters/reload. */
export interface CharacterTemplateReport {
  added: number;
  updated: number;
  duplicates: number;
  skipped: number;
  warnings?: string[];
}

/** One profile-scoped composer snippet. */
export interface QuickReply {
  name: string;
  text: string;
  /** Optional slash token (`/hi`); expanded by the composer at send time. */
  shortcut?: string;
  category?: string;
  position: number;
  created_at?: number;
  updated_at?: number;
}

export interface Character {
  id: number;
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  persona?: boolean;
  personality?: string;
  example?: string;
  description: CharacterEntry;
  notes: CharacterEntry;
  entries?: Record<string, LorebookSpec>;
  images?: ImageAsset[];
  tags?: string[];
  config?: Record<string, unknown>;
  source?: string;
  source_key?: string;
  created_at?: number;
  updated_at?: number;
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
}

/** Per-chat window budget override (0/absent = inherit). */
export interface ContextSettings {
  min_tokens?: number;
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

export interface UniverseSummary {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  instruction_sets: number;
  scenarios: number;
  source?: "user" | "template";
  /** Default cover file name (first gallery asset). */
  image?: string;
}

export interface InstructionSet {
  name: string;
  note?: string;
  instructions: string;
  default_toggle?: boolean;
  /** Always on; per-chat toggles cannot disable it. */
  required?: boolean;
}

export interface UniverseScenario {
  name: string;
  note?: string;
  instruction?: string;
  post_instruction?: string;
  image_style?: string;
  first_messages?: string[];
}

export interface UniverseCard {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  example?: string;
  party_example?: string;
  instructions?: InstructionSet[];
  post_instructions?: InstructionSet[];
  scenarios?: UniverseScenario[];
  characters?: {
    key: string;
    name: string;
    note?: string;
    created_by?: string;
    version?: string;
    tags?: string[];
    persona?: boolean;
    personality?: string;
    example?: string;
    description: CharacterEntry;
    notes: CharacterEntry;
    entries?: Record<string, LorebookSpec>;
    config?: Record<string, unknown>;
  }[];
  lorebook?: Record<string, LorebookSpec>;
  images?: ImageAsset[];
}

export interface LorebookScope {
  chat?: boolean;
  instructions?: boolean;
  active_party?: boolean;
  lorebooks?: boolean;
  recursion_max?: number;
  recursion_only?: number;
}

export interface LorebookBM25 {
  k?: number;
  b?: number;
  tk?: number;
}

export interface LorebookVector {
  st?: number;
  tk?: number;
  k?: number;
}

export interface LorebookScoreMatch {
  enabled?: boolean;
  BM25?: LorebookBM25;
  vector?: LorebookVector;
  /** @deprecated flat BM25 knobs; read fallback only. */
  k?: number;
  /** @deprecated flat BM25 knobs; read fallback only. */
  b?: number;
  /** @deprecated flat BM25 knobs; read fallback only. */
  tk?: number;
}

/** Matcher configuration nested under `match` (canonical shape). */
export interface LorebookMatch {
  match_turns?: number;
  match_token_window?: number;
  keyword?: { list: string[]; fuzzy?: boolean };
  score_match?: LorebookScoreMatch;
}

export interface LorebookSpec {
  enabled?: boolean;
  description: string;
  /** Optional shorter rendering used for prompt text; matching still uses description. */
  compressed?: string;
  compressed_at?: number;
  compressed_model?: string;
  transient?: boolean;
  priority?: number;
  ignore_budget?: boolean;
  scope?: LorebookScope;
  turn_type?: "user" | "universe" | "any";
  match_cooldown?: number;
  on_turn_count?: number;
  probability?: number;
  match?: LorebookMatch;
  /** @deprecated flat matcher fields; read fallback only. */
  match_turns?: number;
  /** @deprecated flat matcher fields; read fallback only. */
  match_token_window?: number;
  /** @deprecated flat matcher fields; read fallback only. */
  keyword?: { list: string[]; fuzzy?: boolean };
  /** @deprecated flat matcher fields; read fallback only. */
  score_match?: LorebookScoreMatch;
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

export interface CompressionDefaults {
  enabled?: boolean;
  rate?: number;
  keep_turns?: number;
  min_chars?: number;
  chunk_size?: number;
  chunk_overlap?: number;
  model?: string;
  quantize?: string;
  server?: {
    enabled?: boolean;
    provider?: string;
    endpoint?: string;
    model?: string;
    quantize?: string;
    timeout_secs?: number;
    max_per_scan?: number;
    force_tokens?: string[];
    drop_consecutive?: boolean;
  };
}

export interface Defaults {
  app: { port: number; listen: string; compression?: CompressionDefaults };
  user: {
    instruct_grouping?: InstructGrouping;
    party_generation?: PartyGeneration;
    universe_generation?: UniverseGeneration;
    scroll?: ScrollSettings;
  };
}

export interface ScrollCacheSettings {
  ttl_secs?: number;
  death_secs?: number;
  previous_response_id?: "auto" | "on" | "off";
  prompt_cache_key?: "auto" | "on" | "off";
}

export interface ScrollBlockSettings {
  min_tokens?: number;
  max_tokens?: number;
  min_turns?: number;
  max_turns?: number;
}

export interface ScrollLoreSettings {
  max_tokens?: number;
  max_percent?: number;
  compress_rate?: number;
}

export interface ScrollSettings {
  min_history_turns?: number;
  turn_grouping?: "full_round" | "party_rows";
  party_turn_grouping?: "full_round" | "party_rows";
  cache?: ScrollCacheSettings;
  blocks?: {
    verbatim?: ScrollBlockSettings;
    middle?: ScrollBlockSettings;
  };
  lore?: ScrollLoreSettings;
}

export interface ConnectionSummary {
  id: number;
  name: string;
  type?: string;
}

export interface APIConfig {
  name?: string;
  endpoint?: EndpointConfig;
  secret_name?: string;
  auth_scheme?: string;
  headers?: Record<string, string>;
  max_concurrency?: number;
}

export interface API {
  id: number;
  name: string;
  type: "chat" | "image" | "multimodal" | "image_textgen";
  connection: string;
  protocol: string;
  config?: APIConfig;
}

export interface ClientEndpointConfig {
  source?: "auto" | "proxy" | "remote" | "hint";
  trust_proxy?: boolean;
  use_webrtc?: boolean;
}

export interface EndpointConfig {
  mode?: "api" | "client" | "fixed" | "bridge";
  scheme?: "http" | "https";
  host?: string;
  port?: number;
  client?: ClientEndpointConfig;
}

export interface ConnectionConfig {
  model?: string;
  endpoint?: EndpointConfig;
  provider_config?: Record<string, unknown>;
  tokenizer?: string;
  params?: Record<string, unknown>;
  extra_header?: Record<string, string>;
  max_concurrency?: number;
  party_specialized?: {
    enabled: boolean;
    min_window?: number;
    max_window?: number;
  };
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

export interface ProviderSpec {
  key: string;
  label: string;
  connection_types: string[];
  endpoint_modes: string[];
  default_local_port?: number;
  supports_stream: boolean;
  supports_models: boolean;
}

export interface ClientAddressInfo {
  remote_ip?: string;
  proxy_ip?: string;
  hint_ip?: string;
  effective_ip?: string;
  endpoint_source?: string;
  base_url?: string;
  resolution_error?: string;
  connection?: {
    id: number;
    api_id?: number;
    name?: string;
    protocol?: string;
    mode?: string;
    source?: string;
    trust_proxy?: boolean;
    use_webrtc?: boolean;
  };
  api?: {
    id: number;
    name?: string;
    protocol?: string;
    mode?: string;
    source?: string;
    trust_proxy?: boolean;
    use_webrtc?: boolean;
  };
}

export interface SecretInfo {
  name: string;
  account: string;
}

export interface ConnectionTest {
  ok: boolean;
  model?: string;
  base_url?: string;
  endpoint_source?: string;
  client_ip?: string;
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

/** GET /chats/{id}/context: blocks plus the window budget. */
export interface ContextPayload {
  blocks: ContextBlock[];
  total_tokens: number;
  min_window?: number;
  target_window?: number;
  working_tokens?: number;
  budget_warning?: string;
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

export interface PromptbookEntry {
  name: string;
  note?: string;
  text: string;
  position?: number;
  created_at?: number;
  updated_at?: number;
}

export interface Account {
  id: number;
  username: string;
  role: "admin" | "user";
  password_set: boolean;
  invite_pending?: boolean;
  created_at: number;
  last_login_at?: number;
}

export interface AuthStatus {
  mode: "single" | "multi";
  setup_required: boolean;
  authenticated: boolean;
  autologin?: boolean;
  user?: Account;
}

export interface InviteInfo {
  username: string;
  role: "admin" | "user";
  expires_at: number;
}

export interface SessionInfo {
  id: string;
  created_at: number;
  last_seen_at: number;
  current: boolean;
}

export interface SharedFile {
  name: string;
  size: number;
  modified: number;
}

/** One entity installed from a tar.zst archive. */
export interface ArchiveImportItem {
  kind: string;
  name: string;
  action: "added" | "overwritten" | "renamed" | "skipped" | "duplicate" | "updated";
}

/** POST /import/bundle response. */
export interface ArchiveImportReport {
  kind: string;
  items: ArchiveImportItem[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  duplicates: number;
  updated: number;
}

export interface SystemInfo {
  auth_mode: "single" | "multi";
  listen: string;
  port: string;
  version?: string;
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
  /** Provider "thinking" for this job (streamed, never part of the text). */
  reasoning?: string;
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

// Chat-level sparse image patch: top-level settings plus the flattened auto
// block (enabled/every_n/probability/source/regex), which the server accepts
// as flat keys.
export type ImageSettingsPatch = Partial<Omit<ImageSettings, "auto">> &
  Partial<ImageAutoSettings> & {
    clear?: Array<keyof Omit<ImageSettings, "auto"> | keyof ImageAutoSettings>;
  };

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

/** One pull window of images plus its older-media cursor. */
export interface ImageWindow {
  images: ImageView[];
  has_more: boolean;
  next_before: number;
}

export interface ImageWindowQuery {
  before?: number;
  limit?: number;
  turn?: number;
}

export type GenerationState = {
  streaming: boolean;
  buffer: string;
  /** Provider "thinking" streamed alongside the reply. */
  reasoning?: string;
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
  /** Stable machine code for `error` (see apperr.Code). */
  code?: string;
}

export type QueueItemState = "pending" | "running" | "done" | "error";

export interface QueueItem {
  id: number;
  text: string;
  state: QueueItemState;
  error?: string;
}
