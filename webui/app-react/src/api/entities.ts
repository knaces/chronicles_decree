// One typed wire layer for every P4B entity (ui-collections-guided.md 5.2, 6.1,
// 7.1). DTO field names and optionality are copied from the Lit API client and
// its `types-*.ts`; the three envelope tokens the Lit types omitted
// (`updated_at` on a universe card, `updated_at_token` on a character sheet and
// a promptbook entry) are taken from the Go structs that emit them.
//
// Conditional writes follow A-12: a non-empty token is sent as
// `expected_updated_at` in the JSON body; `""` means "unsupported" and sends no
// field at all, so a token-less channel is an unconditional write. The client
// never invents a token, and a 409 travels out as the untouched `ApiError` so
// `editor/conflict.tsx` can adopt `current`. List calls unwrap their envelope
// and return the array; every mutation returns the server echo.
//
// Gallery uploads are the one non-JSON write: `apiUpload` sends the raw image
// and the server sniffs the bytes, so tags and note travel in the query string.

import { apiJSON, apiUpload } from "./http";
import type { ProfilePatchBody } from "../settings/channels/profile-config";

type Token = string;

/** Token-carrying request body. An empty token never renders the field. */
function withToken<T extends object>(body: T, token: Token): T & { expected_updated_at?: Token } {
  return token === "" ? body : { ...body, expected_updated_at: token };
}

function queryString(params: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

// --- Secrets ---

/** `GET /secrets` row. Secret values never leave the server. */
export interface SecretInfo {
  name: string;
  account: string;
}

export function listSecrets(): Promise<SecretInfo[]> {
  return apiJSON<{ secrets: SecretInfo[] }>("/secrets").then((body) => body.secrets);
}

/** Upserts one write-only secret; the value is never read back. */
export function putSecret(input: {
  name: string;
  account: string;
  value: string;
}): Promise<void> {
  return apiJSON<void>(`/secrets/${encodeURIComponent(input.name)}`, {
    method: "PUT",
    body: { value: input.value, account: input.account },
  });
}

/** Deletes one secret; the server 409s while an API still references it. */
export function deleteSecret(name: string): Promise<void> {
  return apiJSON<void>(`/secrets/${encodeURIComponent(name)}`, { method: "DELETE" });
}

// --- APIs ---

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
  connection: string;
  protocol: string;
  config?: APIConfig;
}

export type APIInput = Omit<API, "id">;

export function listAPIs(): Promise<API[]> {
  return apiJSON<{ apis: API[] }>("/apis").then((body) => body.apis);
}

export function createAPI(body: APIInput): Promise<API> {
  return apiJSON<API>("/apis", { method: "POST", body });
}

export function patchAPI(id: number, body: APIInput, expectedUpdatedAt: Token): Promise<API> {
  return apiJSON<API>(`/apis/${id}`, {
    method: "PATCH",
    body: withToken(body, expectedUpdatedAt),
  });
}

export function deleteAPI(id: number): Promise<void> {
  return apiJSON<void>(`/apis/${id}`, { method: "DELETE" });
}

// --- Connections ---

export interface ScrollCacheSettings {
  ttl_secs?: number;
  death_secs?: number;
  previous_response_id?: "auto" | "on" | "off";
  prompt_cache_key?: "auto" | "on" | "off";
}

/** AT shares; an absent key uses the formula and an explicit 0 disables it. */
export interface BudgetShares {
  verbatim?: number;
  compression?: number;
  reserved?: number;
  summary?: number;
}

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

export interface ConnectionConfig {
  model?: string;
  endpoint?: EndpointConfig;
  provider_sticky?: boolean;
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
  scroll?: ConnectionScrollSettings;
  multimodal?: {
    image?: boolean;
    audio_generate?: boolean;
    audio_stream?: boolean;
    documents?: boolean;
  };
  image_textgen_pre?: string;
  image_textgen_post?: string;
  image_focus_instructions?: Record<string, string>;
  image_width?: number;
  image_height?: number;
  image_steps?: number;
  image_cfg?: number;
  image_prompt?: string;
  image_negativeprompt?: string;
}

export type ConnectionType = "chat" | "image" | "multimodal" | "image_textgen";

/** Every connection type, in catalog/display order. */
export const CONNECTION_TYPES: readonly ConnectionType[] = [
  "chat",
  "image",
  "multimodal",
  "image_textgen",
];

export interface Connection {
  id: number;
  type: ConnectionType;
  name: string;
  provider?: string;
  api_id: number;
  config?: ConnectionConfig;
}

export type ConnectionInput = Omit<Connection, "id">;

export interface CacheConnection {
  id: number;
  name: string;
  type: ConnectionType;
  reasoning?: string;
}

export interface CacheVariant {
  key: string;
  label: string;
  connections: CacheConnection[];
}

export interface CacheGroup {
  key: string;
  endpoint: string;
  provider: string;
  model: string;
  variants: CacheVariant[];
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

export function listConnections(): Promise<Connection[]> {
  return apiJSON<{ connections: Connection[] }>("/connections").then((body) => body.connections);
}

export function createConnection(body: ConnectionInput): Promise<Connection> {
  return apiJSON<Connection>("/connections", { method: "POST", body });
}

export function patchConnection(
  id: number,
  body: ConnectionInput,
  expectedUpdatedAt: Token,
): Promise<Connection> {
  return apiJSON<Connection>(`/connections/${id}`, {
    method: "PATCH",
    body: withToken(body, expectedUpdatedAt),
  });
}

export function deleteConnection(id: number): Promise<void> {
  return apiJSON<void>(`/connections/${id}`, { method: "DELETE" });
}

/**
 * Duplicates one persisted connection. The server has no copy route, so the
 * client re-creates it under `name` and never reuses the source id.
 */
export async function copyConnection(id: number, name: string): Promise<Connection> {
  const source = await apiJSON<Connection>(`/connections/${id}`);
  const body: ConnectionInput = {
    type: source.type,
    name,
    api_id: source.api_id,
    ...(source.provider === undefined ? {} : { provider: source.provider }),
    ...(source.config === undefined ? {} : { config: source.config }),
  };
  return createConnection(body);
}

export function testConnection(id: number): Promise<ConnectionTest> {
  return apiJSON<ConnectionTest>(`/connections/${id}/test`, { method: "POST" });
}

export function cacheGroups(): Promise<CacheGroup[]> {
  return apiJSON<{ groups: CacheGroup[] }>("/connections/cache-groups").then(
    (body) => body.groups,
  );
}

// --- Quick replies ---

export interface QuickReply {
  name: string;
  text: string;
  shortcut?: string;
  category?: string;
  position: number;
  created_at?: number;
  updated_at?: number;
}

export interface QuickReplyInput {
  text: string;
  shortcut?: string;
  category?: string;
}

export function listQuickReplies(): Promise<QuickReply[]> {
  return apiJSON<{ quick_replies: QuickReply[] }>("/quickreplies").then(
    (body) => body.quick_replies,
  );
}

/** Upserts one name-keyed snippet; the name is identity and never renamed. */
export function putQuickReply(
  name: string,
  body: QuickReplyInput,
  expectedUpdatedAt: Token,
): Promise<QuickReply> {
  return apiJSON<QuickReply>(`/quickreplies/${encodeURIComponent(name)}`, {
    method: "PUT",
    body: withToken(body, expectedUpdatedAt),
  });
}

export function deleteQuickReply(name: string): Promise<void> {
  return apiJSON<void>(`/quickreplies/${encodeURIComponent(name)}`, { method: "DELETE" });
}

/** One command that writes the full name order; returns the reordered rows. */
export function reorderQuickReplies(names: readonly string[]): Promise<QuickReply[]> {
  return apiJSON<{ quick_replies: QuickReply[] }>("/quickreplies/reorder", {
    method: "POST",
    body: { names: [...names] },
  }).then((body) => body.quick_replies);
}

// --- Lorebook ---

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
  compressed?: string;
  compressed_at?: number;
  compressed_model?: string;
  transient?: boolean;
  priority?: number;
  ignore_budget?: boolean;
  scope?: LorebookScope;
  turn_type?: "user" | "universe" | "any";
  on_turn_count?: number;
  probability?: number;
  match?: LorebookMatch;
}

export type LorebookType = "user" | "universe" | "chat";
export type LorebookReturn = "books" | "entries" | "complete";

export interface LorebookBook {
  type: LorebookType;
  id: string;
  name: string;
  count: number;
  created_by?: string;
  version?: string;
  entries?: string[] | Record<string, LorebookSpec>;
}

export interface LorebookBookDetail {
  type: LorebookType;
  id: string;
  name: string;
  created_by?: string;
  version?: string;
  entries: Record<string, LorebookSpec>;
}

export interface LorebookEntry extends LorebookSpec {
  id: number;
  name: string;
  type: LorebookType;
  book: string;
}

export interface BookQuery {
  scope?: LorebookType;
  lorebook?: string;
  return?: LorebookReturn;
  q?: string;
  chat?: number;
}

function bookPath(scope: LorebookType, id: string): string {
  return `/lorebook${queryString({ scope, lorebook: id })}`;
}

function entryPath(scope: LorebookType, id: string, entry: string): string {
  return `/lorebook/entry${queryString({ scope, lorebook: id, entry })}`;
}

export function listBooks(params: BookQuery = {}): Promise<LorebookBook[]> {
  return apiJSON<{ books: LorebookBook[] }>(`/lorebooks${queryString({ ...params })}`).then(
    (body) => body.books,
  );
}

export function getBook(scope: LorebookType, id: string): Promise<LorebookBookDetail> {
  return apiJSON<LorebookBookDetail>(bookPath(scope, id));
}

/** Creates one empty book; the server allocates the identity. */
export function createBook(scope: LorebookType, name: string): Promise<LorebookBookDetail> {
  return apiJSON<LorebookBookDetail>(bookPath(scope, name), {
    method: "POST",
    body: { entries: {} },
  });
}

/** Replaces one whole book's entry set behind a conditional token. */
export function putBook(
  scope: LorebookType,
  id: string,
  entries: Record<string, LorebookSpec>,
  expectedUpdatedAt: Token,
): Promise<LorebookBookDetail> {
  return apiJSON<LorebookBookDetail>(bookPath(scope, id), {
    method: "PUT",
    body: withToken({ entries }, expectedUpdatedAt),
  });
}

export function deleteBook(scope: LorebookType, id: string): Promise<void> {
  return apiJSON<void>(bookPath(scope, id), { method: "DELETE" });
}

export function createEntry(
  scope: LorebookType,
  id: string,
  name: string,
  spec: LorebookSpec,
): Promise<LorebookEntry> {
  return apiJSON<LorebookEntry>(entryPath(scope, id, name), {
    method: "POST",
    body: spec,
  });
}

export function putEntry(
  scope: LorebookType,
  id: string,
  name: string,
  spec: LorebookSpec,
  expectedUpdatedAt: Token,
): Promise<LorebookEntry> {
  return apiJSON<LorebookEntry>(entryPath(scope, id, name), {
    method: "PUT",
    body: withToken(spec, expectedUpdatedAt),
  });
}

export function deleteEntry(scope: LorebookType, id: string, name: string): Promise<void> {
  return apiJSON<void>(entryPath(scope, id, name), { method: "DELETE" });
}

export interface CompressPreview {
  compressed: string;
  rate: number;
}

/** Counts one compressed candidate without writing it. */
export function compressPreview(text: string, rate?: number): Promise<CompressPreview> {
  return apiJSON<CompressPreview>("/lorebook/entry/compress/preview", {
    method: "POST",
    body: { text, rate },
  });
}

// --- Universes ---

export interface UniverseSummary {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  instruction_sets: number;
  scenarios: number;
  source?: "user" | "template";
  image?: string;
  created?: string;
}

export interface InstructionSet {
  name: string;
  note?: string;
  instructions: string;
  default_toggle?: boolean;
  required?: boolean;
  scope?: string[];
}

export interface UniverseScenario {
  name: string;
  note?: string;
  instruction?: string;
  post_instruction?: string;
  image_style?: string;
  scope?: string[];
  first_messages?: string[];
}

export interface ImageAsset {
  file: string;
  tags?: string[];
  note?: string;
}

export interface UniverseCard {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  /** RFC3339Nano envelope token; absent on a card that predates A-12. */
  updated_at?: string;
  tags?: string[];
  example?: string;
  party_example?: string;
  instructions?: InstructionSet[];
  post_instructions?: InstructionSet[];
  scenarios?: UniverseScenario[];
  characters?: UniverseCharacterCard[];
  lorebook?: Record<string, LorebookSpec>;
  images?: ImageAsset[];
  regex?: RegexRuleSet;
}

export interface CharacterEntry {
  content?: string;
  enabled?: boolean;
  transient?: boolean;
  priority?: number;
  ignore_budget?: boolean;
  scope?: LorebookScope;
  turn_type?: "user" | "universe" | "any";
  match_turns?: number;
  match_token_window?: number;
  on_turn_count?: number;
  keyword?: { list: string[]; fuzzy?: boolean };
  score_match?: { k?: number; b?: number; tk?: number };
  probability?: number;
}

export interface UniverseCharacterCard {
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
}

export interface UniverseCharacterResponse {
  universe: UniverseCard;
  character: UniverseCharacterCard;
}

export function listUniverses(): Promise<UniverseSummary[]> {
  return apiJSON<{ universes: UniverseSummary[] }>("/universes").then(
    (body) => body.universes,
  );
}

export function getUniverse(name: string): Promise<UniverseCard> {
  return apiJSON<UniverseCard>(`/universes/${encodeURIComponent(name)}`);
}

/**
 * Saves one card. `overwrite` is the explicit confirm query and is the one
 * unconditional write: it never sends a token even when one was loaded. A
 * non-overwrite save sends the token only when it is non-empty (A-12).
 */
export function saveUniverse(
  name: string,
  card: UniverseCard,
  options: { overwrite: boolean; expectedUpdatedAt: Token },
): Promise<UniverseCard> {
  const query = options.overwrite ? "?overwrite=true" : "";
  const token = options.overwrite ? "" : options.expectedUpdatedAt;
  return apiJSON<UniverseCard>(`/universes/${encodeURIComponent(name)}${query}`, {
    method: "PUT",
    body: withToken(card, token),
  });
}

export function copyUniverse(name: string, newName: string): Promise<UniverseCard> {
  return apiJSON<UniverseCard>(`/universes/${encodeURIComponent(name)}/copy`, {
    method: "POST",
    body: { name: newName },
  });
}

export function deleteUniverse(name: string): Promise<void> {
  return apiJSON<void>(`/universes/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export function createUniverseCharacter(
  universe: string,
  card: UniverseCharacterCard,
): Promise<UniverseCharacterResponse> {
  return apiJSON<UniverseCharacterResponse>(
    `/universes/${encodeURIComponent(universe)}/characters`,
    { method: "POST", body: card },
  );
}

export function updateUniverseCharacter(
  universe: string,
  key: string,
  card: UniverseCharacterCard,
): Promise<UniverseCharacterResponse> {
  return apiJSON<UniverseCharacterResponse>(
    `/universes/${encodeURIComponent(universe)}/characters/${encodeURIComponent(key)}`,
    { method: "PUT", body: card },
  );
}

export function copyUniverseCharacter(
  universe: string,
  key: string,
  name = "",
): Promise<UniverseCharacterResponse> {
  return apiJSON<UniverseCharacterResponse>(
    `/universes/${encodeURIComponent(universe)}/characters/${encodeURIComponent(key)}/copy`,
    { method: "POST", body: { name } },
  );
}

export function deleteUniverseCharacter(universe: string, key: string): Promise<void> {
  return apiJSON<void>(
    `/universes/${encodeURIComponent(universe)}/characters/${encodeURIComponent(key)}`,
    { method: "DELETE" },
  );
}

function imageQuery(tags: readonly string[], note: string): string {
  return queryString({
    tags: tags.length > 0 ? tags.join(",") : undefined,
    note: note.trim() === "" ? undefined : note,
  });
}

export function uploadUniverseImage(
  name: string,
  file: Blob,
  tags: readonly string[] = [],
  note = "",
): Promise<UniverseCard> {
  return apiUpload<UniverseCard>(
    `/universes/${encodeURIComponent(name)}/images${imageQuery(tags, note)}`,
    file,
  );
}

export function updateUniverseImage(
  name: string,
  file: string,
  tags: readonly string[],
  note = "",
): Promise<UniverseCard> {
  return apiJSON<UniverseCard>(
    `/universes/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`,
    { method: "PATCH", body: { tags: [...tags], note } },
  );
}

export function removeUniverseImage(name: string, file: string): Promise<UniverseCard> {
  return apiJSON<UniverseCard>(
    `/universes/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`,
    { method: "DELETE" },
  );
}

export function primaryUniverseImage(name: string, file: string): Promise<UniverseCard> {
  return apiJSON<UniverseCard>(`/universes/${encodeURIComponent(name)}/images/primary`, {
    method: "PUT",
    body: { file },
  });
}

// --- Characters ---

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
  /** RFC3339Nano envelope token; the sheet read has no usable integer token. */
  updated_at_token?: string;
  created?: string;
}

export type CharacterInput = Partial<Omit<Character, "id">> & { name: string };

export function listCharacters(): Promise<Character[]> {
  return apiJSON<{ characters: Character[] }>("/characters").then(
    (body) => body.characters,
  );
}

export function getCharacter(id: number): Promise<Character> {
  return apiJSON<Character>(`/characters/${id}`);
}

export function createCharacter(body: CharacterInput): Promise<Character> {
  return apiJSON<Character>("/characters", { method: "POST", body });
}

export function patchCharacter(
  id: number,
  body: CharacterInput,
  expectedUpdatedAt: Token,
): Promise<Character> {
  return apiJSON<Character>(`/characters/${id}`, {
    method: "PATCH",
    body: withToken(body, expectedUpdatedAt),
  });
}

export function deleteCharacter(id: number): Promise<void> {
  return apiJSON<void>(`/characters/${id}`, { method: "DELETE" });
}

/** Activates one universe card into the global library (idempotent). */
export function importCharacter(universe: string, key: string): Promise<Character> {
  return apiJSON<Character>("/characters/import", {
    method: "POST",
    body: { universe, key },
  });
}

export function uploadCharacterImage(
  id: number,
  file: Blob,
  tags: readonly string[] = [],
  note = "",
): Promise<Character> {
  return apiUpload<Character>(
    `/characters/${id}/images${imageQuery(tags, note)}`,
    file,
  );
}

export function updateCharacterImage(
  id: number,
  file: string,
  tags: readonly string[],
  note = "",
): Promise<Character> {
  return apiJSON<Character>(`/characters/${id}/images/${encodeURIComponent(file)}`, {
    method: "PATCH",
    body: { tags: [...tags], note },
  });
}

export function removeCharacterImage(id: number, file: string): Promise<Character> {
  return apiJSON<Character>(`/characters/${id}/images/${encodeURIComponent(file)}`, {
    method: "DELETE",
  });
}

export function primaryCharacterImage(id: number, file: string): Promise<Character> {
  return apiJSON<Character>(`/characters/${id}/images/primary`, {
    method: "PUT",
    body: { file },
  });
}

// --- Promptbook ---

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
  /** RFC3339Nano envelope token; absent on a row that predates A-12. */
  updated_at_token?: string;
  created?: string;
  shipped?: boolean;
  edited?: boolean;
}

export interface PromptbookInput {
  text: string;
  note?: string;
  placement?: "instruction" | "post";
  scope?: string[];
  created_by?: string;
  version?: string;
}

export function listPromptbook(): Promise<PromptbookEntry[]> {
  return apiJSON<{ entries: PromptbookEntry[] }>("/promptbook").then(
    (body) => body.entries,
  );
}

export function putPromptbook(
  name: string,
  body: PromptbookInput,
  expectedUpdatedAt: Token,
): Promise<PromptbookEntry> {
  return apiJSON<PromptbookEntry>(`/promptbook/${encodeURIComponent(name)}`, {
    method: "PUT",
    body: withToken(body, expectedUpdatedAt),
  });
}

/** Restores one existing shipped preset in place; a deleted preset stays gone. */
export function resetPromptbook(name: string): Promise<PromptbookEntry> {
  return apiJSON<PromptbookEntry>(`/promptbook/${encodeURIComponent(name)}/reset`, {
    method: "POST",
  });
}

export function deletePromptbook(name: string): Promise<void> {
  return apiJSON<void>(`/promptbook/${encodeURIComponent(name)}`, { method: "DELETE" });
}

// --- Users (admin) ---

export interface Account {
  id: number;
  username: string;
  role: "admin" | "user";
  password_set: boolean;
  invite_pending?: boolean;
  created_at: number;
  last_login_at?: number;
}

export interface UserInvite {
  token: string;
  url: string;
  expires_at: number;
}

export interface InviteResponse {
  user: Account;
  invite: UserInvite;
}

export interface UserCreateBody {
  username: string;
  password: string;
  role?: "admin" | "user";
}

export function listUsers(): Promise<Account[]> {
  return apiJSON<{ users: Account[] }>("/users").then((body) => body.users);
}

export function createUser(body: UserCreateBody): Promise<Account> {
  return apiJSON<Account>("/users", { method: "POST", body });
}

/** Role is last-write-wins by design: users carry no conflict UI (A-12). */
export function patchUserRole(id: number, role: "admin" | "user"): Promise<Account> {
  return apiJSON<Account>(`/users/${id}`, { method: "PATCH", body: { role } });
}

export function deleteUser(id: number): Promise<void> {
  return apiJSON<void>(`/users/${id}`, { method: "DELETE" });
}

export function resetUserPassword(
  id: number,
  body: { password: string },
): Promise<void> {
  return apiJSON<void>(`/users/${id}/password`, { method: "POST", body });
}

export function reissueInvite(id: number): Promise<InviteResponse> {
  return apiJSON<InviteResponse>(`/users/${id}/invite`, { method: "POST" });
}

export function cancelInvite(id: number): Promise<void> {
  return apiJSON<void>(`/users/${id}/invite`, { method: "DELETE" });
}

// --- Regex (a `user.config.regex` leaf, not its own route) ---

export type RegexTarget =
  | "user_message"
  | "party_message"
  | "party_generation_request"
  | "to_user_response"
  | "to_party_response"
  | "to_party_generation";

export interface RegexRule {
  id?: string;
  name: string;
  note?: string;
  targets?: RegexTarget[];
  boundary_begin?: string;
  boundary_end?: string;
  find: string;
  replace: string;
  command?: string;
  flags?: string;
  capture_once?: boolean;
  instruction?: boolean;
  lore?: boolean;
  scenario?: boolean;
  history?: boolean;
  older_than?: number;
  enabled?: boolean;
}

export interface RegexRuleSet {
  to_provider?: RegexRule[];
  from_provider?: RegexRule[];
}

/**
 * The one regex write body: the whole set plus the profile conditional token.
 * The caller sends it through `patchProfile`, so the profile row stays the only
 * owner; an empty token sends no `expected_updated_at`.
 */
export function regexPatchBody(
  rules: RegexRuleSet,
  expectedUpdatedAt: Token,
): ProfilePatchBody {
  return withToken({ config: { regex: rules } }, expectedUpdatedAt);
}

// --- Guided generation ---

export type GuidedDraftKind = "universe" | "character" | "scenario" | "greeting";

/** Card-level context sent for a scenario or greeting draft. */
export interface GuidedScenarioUniverse {
  name: string;
  note?: string;
  tags?: string[];
  example?: string;
  party_example?: string;
  instructions: InstructionSet[];
  post_instructions: InstructionSet[];
}

export interface GuidedScenarioSource {
  universe: GuidedScenarioUniverse;
  lore?: Record<string, LorebookSpec>;
  characters?: UniverseCharacterCard[];
  examples?: UniverseScenario[];
  taken_names?: string[];
  include_lore?: boolean;
  include_characters?: boolean;
}

export interface GuidedGreetingSource {
  universe: GuidedScenarioUniverse;
  scenario: UniverseScenario;
  lore?: Record<string, LorebookSpec>;
  characters?: UniverseCharacterCard[];
  existing?: string[];
  include_lore?: boolean;
  include_characters?: boolean;
}

/** One validated guided draft. Exactly one payload field is set. */
export interface GuidedCardResult {
  kind: GuidedDraftKind;
  name?: string;
  universe?: UniverseCard;
  character?: Character;
  scenario?: UniverseScenario;
  greetings?: string[];
}

export interface GuidedPreviewSection {
  role: string;
  tokens: number;
}

/** Read-only token count for the exact guided payload. */
export interface GuidedPreview {
  tokens: number;
  encoding: string;
  context_size?: number;
  output_cap?: number;
  sections: GuidedPreviewSection[];
}

/**
 * The shared preview/generation body (Lit `types-guided.ts GuidedRequest`).
 * The store freezes one of these per request so Retry re-sends the same data.
 */
export interface GuidedWireBody {
  kind: GuidedDraftKind;
  input: string;
  connection_id: number;
  scenario?: GuidedScenarioSource;
  greeting?: GuidedGreetingSource;
  template?: string;
  schema?: string;
}

export function guidedPreview(body: GuidedWireBody): Promise<GuidedPreview> {
  return apiJSON<GuidedPreview>("/guided/preview", { method: "POST", body });
}

/** Drafts one artifact; nothing is saved and the host owns insertion. */
export function guidedCard(body: GuidedWireBody): Promise<GuidedCardResult> {
  return apiJSON<GuidedCardResult>("/guided/card", { method: "POST", body });
}
