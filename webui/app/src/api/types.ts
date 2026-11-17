// Wire shapes mirrored from the Go API.

export type Role = "user" | "assistant" | "system";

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

export interface HistorySettingsPatch {
  main_turns?: number;
  older_turns?: number;
  main_images?: number;
  older_images?: number;
  default_filter?: string;
  clear?: string[];
}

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
  index: number;
  total: number;
  dirty: boolean;
  stale: boolean;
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

export interface UniversePartyResponseMethod {
  specialized: boolean;
  max_history_context: number;
}

export interface PartySettings {
  enabled: boolean;
  party_response: "grouped" | "individual" | "individual-turn";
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
  universe_party_response_method: UniversePartyResponseMethod;
  universe_response_party_pacing: PacingControl;
  universe_user_response_pre: string;
  universe_user_response_post: string;
  universe_singleparty_response_pre: string;
  universe_singleparty_response_post: string;
  universe_groupparty_response_pre: string;
  universe_groupparty_response_post: string;
}

/** Raw per-chat overrides (absent/0 = inherit profile/universe). */
export interface PartySettingsOverride {
  enabled?: boolean;
  party_response?: "grouped" | "individual" | "individual-turn";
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
  universe_party_response_method?: Partial<UniversePartyResponseMethod>;
  universe_response_party_pacing?: { select?: string[]; index?: number };
  universe_user_response_pre?: string;
  universe_user_response_post?: string;
  universe_singleparty_response_pre?: string;
  universe_singleparty_response_post?: string;
  universe_groupparty_response_pre?: string;
  universe_groupparty_response_post?: string;
  clear?: string[];
}

export type PartyTrigger = "always" | "probability" | "round-robin" | "keyword";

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
  /** Legacy single trigger; read when `triggers` is absent. */
  trigger?: PartyTrigger;
  probability?: number;
  keywords?: string[];
  triggers?: PartyTriggers;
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
  persona?: boolean;
  description?: string;
  notes?: string;
  description_trigger?: LorebookSpec;
  notes_trigger?: LorebookSpec;
  entries?: Record<string, LorebookSpec>;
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
  greetings?: string[];
  instructions?: Record<string, boolean>;
  post_instructions?: Record<string, boolean>;
  promptbook?: Record<string, boolean>;
  promptbook_refs?: string[];
  lorebook_refs?: string[];
  state_enabled?: boolean;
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
  instructions?: InstructionSet[];
  post_instructions?: InstructionSet[];
  scenarios?: UniverseScenario[];
  characters?: {
    key: string;
    name: string;
    note?: string;
    persona?: boolean;
    description?: string;
    notes?: string;
    description_trigger?: LorebookSpec;
    notes_trigger?: LorebookSpec;
    entries?: Record<string, LorebookSpec>;
    tags?: string[];
  }[];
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
    universe_party_response_method?: UniversePartyResponseMethod;
    universe_response_party_pacing?: PacingControl;
    universe_user_response_pre?: string;
    universe_user_response_post?: string;
    universe_singleparty_response_pre?: string;
    universe_singleparty_response_post?: string;
    universe_groupparty_response_pre?: string;
    universe_groupparty_response_post?: string;
  };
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
  max_window: number;
  rebuild_turns: number;
  turns_since_rebuild: number;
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
  action: "added" | "overwritten" | "renamed" | "skipped";
}

/** POST /import/bundle response. */
export interface ArchiveImportReport {
  kind: string;
  items: ArchiveImportItem[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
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
  clear?: string[];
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
}

export type QueueItemState = "pending" | "running" | "done" | "error";

export interface QueueItem {
  id: number;
  text: string;
  state: QueueItemState;
  error?: string;
}
