// Wire types for the chat data layer. Every field name and optionality is
// copied from the Go json tags; the owning structs are named per block so a
// server rename is a compile error here, not a silent `undefined`.
//
// Go sources:
//   storage.ChatTurn        server/src/storage/chatlog.go
//   storage.TurnMeta        server/src/storage/turnmeta.go
//   storage.PromptMeta      server/src/storage/turnmeta.go
//   chat.ChatSyncSnapshot   server/src/chat/sync.go
//   chat.ChatSyncTurn       server/src/chat/sync.go
//   chat.SyncSlot           server/src/chat/turnmanager.go
//   chat.SyncCandidate      server/src/chat/turnmanager.go
//   chat.SyncEventData      server/src/chat/turnmanager.go
//   chat.JobView            server/src/chat/jobs.go
//   chat.SessionInfo        server/src/chat/session_info.go
//   storage.TurnWindow      server/src/storage/chatlog_read.go
//   chat.ImageView          server/src/chat/image.go
//   httpapi.partyResource   server/src/httpapi/party_routes.go
//
// The sync snapshot, the current turn, and every SSE payload are the same
// values the server mutates under `TurnManager.mu`; they are display data, not
// a second source of truth. Query caches them, `chat-overlay.ts` annotates
// them, and nothing here writes.

export type ChatRole = "user" | "assistant" | "system";

/** `storage.PromptMeta` (turnmeta.go:14). */
export interface WirePromptMeta {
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
  source?: string;
  request?: unknown;
  request_bytes?: number;
  request_truncated?: boolean;
}

/** `storage.TurnMeta` (turnmeta.go:51). */
export interface WireTurnMeta {
  slot?: string;
  phase?: string;
  group_mode?: string;
  owner_kind?: string;
  owner_member?: number;
  target_kind?: string;
  target_member?: number;
  target_members?: number[];
  reply_to_turn_id?: number;
  reply_to_turn_ids?: number[];
  anchor_turn_id?: number;
  job_id?: string;
  source?: string;
  system?: boolean;
  extra?: Record<string, unknown>;
  prompt?: WirePromptMeta;
}

/** `storage.ChatTurn` (chatlog.go:34). `member` is NULL for system rows. */
export interface ChatTurn {
  id: number;
  ts: number;
  role: ChatRole;
  member: number | null;
  text: string;
  summary?: string;
  compressed: boolean;
  compressed_text?: string;
  origin?: string;
  meta?: WireTurnMeta;
  position: number;
  parent_id?: number;
  parent_ids?: number[];
}

/** `chat.SyncCandidate` (turnmanager.go:884). */
export interface SyncCandidate {
  id: string;
  text: string;
  reasoning?: string;
  summary?: string;
  dirty?: boolean;
}

/**
 * `chat.SyncSlot` (turnmanager.go:867). The boundary identity slot is keyed
 * `user` or `greeting` and carries zero candidates (S1-A); there is no `role`
 * or `meta` tag on the wire, so the key is the only boundary discriminator.
 */
export interface SyncSlot {
  key: string;
  tmp_id?: string;
  member?: number;
  target_id?: number;
  target_ids?: number[];
  candidates: SyncCandidate[];
  index: number;
  committed: number;
  position?: number;
  pending: boolean;
  locked?: boolean;
  job_id?: string;
  error?: string;
}

/** `chat.ChatSyncTurn` (sync.go:26). */
export interface ChatSyncTurn {
  anchor_id: number;
  parent_id?: number;
  position?: number;
  locked?: boolean;
  slots: SyncSlot[];
}

export type JobState = "queued" | "running" | "done" | "error" | "cancelled";

/** `chat.JobView` (jobs.go:64). */
export interface JobView {
  id: string;
  chat_id: number;
  member: number;
  turn_id?: number;
  kind: string;
  operation: string;
  state: JobState;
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
  code?: string;
}

/** `chat.ChatSyncSnapshot` (sync.go:17). */
export interface ChatSyncSnapshot {
  epoch: number;
  seq: number;
  history: ChatTurn[];
  current_turn: ChatSyncTurn;
  jobs?: JobView[];
}

/** `chat.ChatSyncCheck` (sync.go:35). */
export interface ChatSyncCheck {
  epoch: number;
  seq: number;
  anchor_id?: number;
  healthy: boolean;
}

/**
 * `chat.SyncEventData` (turnmanager.go:116): one payload for every slot-level
 * event. `turn_id` is a *string* here (`tmp_id` or the committed row id);
 * `JobView.turn_id` is numeric.
 */
export interface SyncEventData {
  anchor_id?: number;
  parent_id?: number;
  position?: number;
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
  final?: boolean;
  committed_id?: number;
  error?: string;
  code?: string;
  turn?: ChatTurn;
  id?: number;
  ids?: number[];
}

/** The event names `chatSyncEvents` publishes (sync_routes.go:81). */
export type ChatSyncEvent =
  | { event: "sync_snapshot"; data: ChatSyncSnapshot }
  | { event: "current_turn_reset"; data: SyncEventData }
  | { event: "current_turn_closed"; data: SyncEventData }
  | { event: "slot_start"; data: SyncEventData }
  | { event: "stream_delta"; data: SyncEventData }
  | { event: "stream_retract"; data: SyncEventData }
  | { event: "slot_final"; data: SyncEventData }
  | { event: "slot_error"; data: SyncEventData }
  | { event: "turn_committed"; data: SyncEventData }
  | { event: "slot_complete"; data: SyncEventData }
  | { event: "slot_candidate_add"; data: SyncEventData }
  | { event: "slot_select"; data: SyncEventData }
  | { event: "history_patch"; data: SyncEventData }
  | { event: "history_delete"; data: SyncEventData };

export type ChatSyncEventName = ChatSyncEvent["event"];

/** `storage.TurnWindow` + `httpapi.writeTurnWindow` envelope. */
export interface TurnWindowPage {
  turns: ChatTurn[];
  has_more: boolean;
  next_before: number;
}

/**
 * `chat.SessionInfo` (session_info.go:12) as `GET /chats/{id}` returns it
 * (`httpapi.sessionResource` adds `turns`). Only the read fields this layer
 * consumes are typed; the settings blocks (party/image/history/instructions)
 * stay untyped until a consumer needs them.
 */
export interface ChatSessionInfo {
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
  greetings?: string[];
}

/** `httpapi.sessionResource` (chat_routes.go:186). */
export interface ChatSessionResource extends ChatSessionInfo {
  turns: number;
}

/** `httpapi.partyResource` (party_routes.go:16). */
export interface PartyMemberRow {
  id: number;
  persona: number;
  config?: unknown;
}

/** `GET /chats/{id}/party` envelope (party_routes.go:62). */
export interface PartyRoster {
  party: PartyMemberRow[];
}

/** `character.Character` subset: roster names resolve persona -> name. */
export interface CharacterNameRow {
  id: number;
  name: string;
}

/** `GET /characters` envelope (character_routes.go:17). */
export interface CharacterList {
  characters: CharacterNameRow[];
}

/** `chat.ImageView` (image.go:13). */
export interface ChatImage {
  id: number;
  url: string;
  ts: number;
  position: number;
  anchor_turn_id?: number;
  member: number;
  status: string;
  origin: string;
  prompt?: string;
  negative?: string;
  focus?: string;
  focus_text?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfg?: number;
  variant_of?: number;
  provider?: string;
  model?: string;
  error?: string;
  created_at: number;
  updated_at: number;
}

/** `GET /chats/{id}/images` envelope (image_routes.go:52). */
export interface ImagesWindow {
  images: ChatImage[];
  has_more: boolean;
  next_before: number;
}
