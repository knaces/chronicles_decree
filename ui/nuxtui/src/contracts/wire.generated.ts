// Generated file; do not edit.
// Source: docs/generated/http-contract.json (emitted by server docsgen).
// Regenerate: run server docsgen, then `npm run contracts:gen` in ui/nuxtui.
import { z } from 'zod';

export const APIDTOSchema = z.looseObject({
  auth_header: z.string(),
  auth_mode: z.string(),
  base_url: z.string(),
  created_at: z.number().int(),
  endpoint_mode: z.string(),
  extra_headers: z.record(z.string(), z.string()),
  fixed_host: z.string(),
  fixed_port: z.number().int(),
  id: z.string(),
  max_concurrency: z.number().int(),
  name: z.string(),
  protocol: z.string(),
  revision: z.number().int(),
  secret_name: z.string(),
  updated_at: z.number().int(),
});
export type APIDTO = z.infer<typeof APIDTOSchema>;

export const APIInputSchema = z.looseObject({
  auth_header: z.string().optional(),
  auth_mode: z.string(),
  base_url: z.string(),
  endpoint_mode: z.string(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  fixed_host: z.string().optional(),
  fixed_port: z.number().int().optional(),
  max_concurrency: z.number().int(),
  name: z.string(),
  protocol: z.string(),
  secret_name: z.string().optional(),
});
export type APIInput = z.infer<typeof APIInputSchema>;

export const APIInputStrictSchema = z.strictObject({
  auth_header: z.string().optional(),
  auth_mode: z.string(),
  base_url: z.string(),
  endpoint_mode: z.string(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  fixed_host: z.string().optional(),
  fixed_port: z.number().int().optional(),
  max_concurrency: z.number().int(),
  name: z.string(),
  protocol: z.string(),
  secret_name: z.string().optional(),
});
export type APIInputStrict = z.infer<typeof APIInputStrictSchema>;

export const APIPatchRequestSchema = z.looseObject({
  auth_header: z.string().nullable().optional(),
  auth_mode: z.string().nullable().optional(),
  base_url: z.string().nullable().optional(),
  endpoint_mode: z.string().nullable().optional(),
  expected_revision: z.number().int(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  fixed_host: z.string().nullable().optional(),
  fixed_port: z.number().int().nullable().optional(),
  max_concurrency: z.number().int().nullable().optional(),
  name: z.string().nullable().optional(),
  protocol: z.string().nullable().optional(),
  secret_name: z.string().nullable().optional(),
});
export type APIPatchRequest = z.infer<typeof APIPatchRequestSchema>;

export const APIPatchRequestStrictSchema = z.strictObject({
  auth_header: z.string().nullable().optional(),
  auth_mode: z.string().nullable().optional(),
  base_url: z.string().nullable().optional(),
  endpoint_mode: z.string().nullable().optional(),
  expected_revision: z.number().int(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  fixed_host: z.string().nullable().optional(),
  fixed_port: z.number().int().nullable().optional(),
  max_concurrency: z.number().int().nullable().optional(),
  name: z.string().nullable().optional(),
  protocol: z.string().nullable().optional(),
  secret_name: z.string().nullable().optional(),
});
export type APIPatchRequestStrict = z.infer<typeof APIPatchRequestStrictSchema>;

export const APIResponseSchema = z.looseObject({
  api: APIDTOSchema,
});
export type APIResponse = z.infer<typeof APIResponseSchema>;

export const APIsResponseSchema = z.looseObject({
  apis: z.array(APIDTOSchema),
});
export type APIsResponse = z.infer<typeof APIsResponseSchema>;

export const AcceptInvitationRequestSchema = z.looseObject({
  password: z.string(),
  token: z.string(),
});
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;

export const AcceptInvitationRequestStrictSchema = z.strictObject({
  password: z.string(),
  token: z.string(),
});
export type AcceptInvitationRequestStrict = z.infer<typeof AcceptInvitationRequestStrictSchema>;

export const AccountSchema = z.looseObject({
  active: z.boolean(),
  created_at: z.number().int(),
  has_password: z.boolean(),
  id: z.string(),
  idle_logout_minutes: z.number().int(),
  is_admin: z.boolean(),
  media_limit_bytes: z.number().int(),
  revision: z.number().int(),
  ui: z.string(),
  updated_at: z.number().int(),
  username: z.string(),
});
export type Account = z.infer<typeof AccountSchema>;

export const AccountLoadSchema = z.looseObject({
  account_id: z.string(),
  online: z.boolean(),
  running: z.number().int(),
  waiting: z.number().int(),
});
export type AccountLoad = z.infer<typeof AccountLoadSchema>;

export const MediaOwnerSizeSchema = z.looseObject({
  bytes: z.number().int(),
  id: z.string(),
  kind: z.string(),
});
export type MediaOwnerSize = z.infer<typeof MediaOwnerSizeSchema>;

export const AccountMediaResponseSchema = z.looseObject({
  audio: z.array(MediaOwnerSizeSchema),
  bytes: z.number().int(),
  kinds: z.record(z.string(), z.number().int()),
  largest: z.array(MediaOwnerSizeSchema),
  limit_bytes: z.number().int(),
});
export type AccountMediaResponse = z.infer<typeof AccountMediaResponseSchema>;

export const AccountResponseSchema = z.looseObject({
  account: AccountSchema,
});
export type AccountResponse = z.infer<typeof AccountResponseSchema>;

export const SessionInfoSchema = z.looseObject({
  bound_ip_prefix: z.string(),
  bound_user_agent_hash: z.string(),
  created_at: z.number().int(),
  current: z.boolean(),
  device_id: z.string(),
  expires_at: z.number().int(),
  generation: z.number().int(),
  grace_until: z.number().int(),
  id: z.string(),
  issued_at: z.number().int(),
  revision: z.number().int(),
  revoked_at: z.number().int(),
  signing_key_id: z.string(),
  step_up_at: z.number().int(),
  updated_at: z.number().int(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

export const AccountSessionsResponseSchema = z.looseObject({
  current_family_id: z.string(),
  sessions: z.array(SessionInfoSchema),
});
export type AccountSessionsResponse = z.infer<typeof AccountSessionsResponseSchema>;

export const AccountStatsSchema = z.looseObject({
  account_id: z.string(),
  chats: z.number().int(),
  devices: z.number().int(),
  last_active_at: z.number().int(),
  media_bytes: z.number().int(),
});
export type AccountStats = z.infer<typeof AccountStatsSchema>;

export const AccountStatsResponseSchema = z.looseObject({
  accounts: z.array(AccountStatsSchema),
});
export type AccountStatsResponse = z.infer<typeof AccountStatsResponseSchema>;

export const AccountUIRequestSchema = z.looseObject({
  ui: z.string(),
});
export type AccountUIRequest = z.infer<typeof AccountUIRequestSchema>;

export const AccountUIRequestStrictSchema = z.strictObject({
  ui: z.string(),
});
export type AccountUIRequestStrict = z.infer<typeof AccountUIRequestStrictSchema>;

export const UsageTotalsSchema = z.looseObject({
  audio_seconds: z.number(),
  cache_prompt_tokens: z.number().int(),
  cache_read_tokens: z.number().int(),
  cache_write_tokens: z.number().int(),
  calls: z.number().int(),
  canceled: z.number().int(),
  completion_tokens: z.number().int(),
  cost_calls: z.number().int(),
  cost_usd: z.number(),
  duration_ms: z.number().int(),
  errors: z.number().int(),
  est_completion_tokens: z.number().int(),
  est_cost_usd: z.number(),
  est_prompt_tokens: z.number().int(),
  first_token_calls: z.number().int(),
  first_token_ms: z.number().int(),
  images: z.number().int(),
  input_chars: z.number().int(),
  priced_calls: z.number().int(),
  prompt_tokens: z.number().int(),
  reasoning_tokens: z.number().int(),
  reported_calls: z.number().int(),
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

export const AccountUsageResponseSchema = z.looseObject({
  totals: UsageTotalsSchema,
});
export type AccountUsageResponse = z.infer<typeof AccountUsageResponseSchema>;

export const AccountsResponseSchema = z.looseObject({
  accounts: z.array(AccountSchema),
});
export type AccountsResponse = z.infer<typeof AccountsResponseSchema>;

export const ActionOwnerSchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
});
export type ActionOwner = z.infer<typeof ActionOwnerSchema>;

export const ActionRequestSchema = z.looseObject({
  payload: z.unknown(),
  type: z.string(),
});
export type ActionRequest = z.infer<typeof ActionRequestSchema>;

export const ActionRequestStrictSchema = z.strictObject({
  payload: z.unknown(),
  type: z.string(),
});
export type ActionRequestStrict = z.infer<typeof ActionRequestStrictSchema>;

export const ActionResponseSchema = z.looseObject({
  body_hash: z.string().optional(),
  created_at: z.number().int(),
  id: z.string(),
  idempotency_key: z.string().optional(),
  job_id: z.string(),
  outcome: z.record(z.string(), z.unknown()).optional(),
  owner: ActionOwnerSchema,
  payload: z.unknown(),
  revision: z.number().int(),
  seq: z.number().int(),
  state: z.string(),
  terminal_at: z.number().int().optional(),
  type: z.string(),
  updated_at: z.number().int(),
});
export type ActionResponse = z.infer<typeof ActionResponseSchema>;

export const ActivityRequestSchema = z.looseObject({
  idle_ms: z.number().int(),
});
export type ActivityRequest = z.infer<typeof ActivityRequestSchema>;

export const ActivityRequestStrictSchema = z.strictObject({
  idle_ms: z.number().int(),
});
export type ActivityRequestStrict = z.infer<typeof ActivityRequestStrictSchema>;

export const AdminAuditEventSchema = z.looseObject({
  account_id: z.string(),
  created_at: z.number().int(),
  detail: z.record(z.string(), z.unknown()),
  event: z.string(),
  id: z.string(),
});
export type AdminAuditEvent = z.infer<typeof AdminAuditEventSchema>;

export const AdminAuditResponseSchema = z.looseObject({
  events: z.array(AdminAuditEventSchema),
});
export type AdminAuditResponse = z.infer<typeof AdminAuditResponseSchema>;

export const ServerLoadSchema = z.looseObject({
  cpu_ms: z.number().int(),
  cpus: z.number().int(),
  disk_free_bytes: z.number().int(),
  memory_bytes: z.number().int(),
});
export type ServerLoad = z.infer<typeof ServerLoadSchema>;

export const AdminLoadResponseSchema = z.looseObject({
  accounts: z.array(AccountLoadSchema),
  at: z.number().int(),
  server: ServerLoadSchema,
});
export type AdminLoadResponse = z.infer<typeof AdminLoadResponseSchema>;

export const AdminOpsAcceptedResponseSchema = z.looseObject({
  accepted: z.boolean(),
});
export type AdminOpsAcceptedResponse = z.infer<typeof AdminOpsAcceptedResponseSchema>;

export const AdminSigningKeySchema = z.looseObject({
  created_at: z.number().int(),
  id: z.string(),
  retired_at: z.number().int(),
});
export type AdminSigningKey = z.infer<typeof AdminSigningKeySchema>;

export const AttemptErrorResponseSchema = z.looseObject({
  code: z.string().optional(),
  message: z.string().optional(),
  stage: z.string(),
});
export type AttemptErrorResponse = z.infer<typeof AttemptErrorResponseSchema>;

export const AudioDeleteResponseSchema = z.looseObject({
  bytes: z.number().int(),
});
export type AudioDeleteResponse = z.infer<typeof AudioDeleteResponseSchema>;

export const ServerSetupSchema = z.looseObject({
  companion_command: z.string(),
  companion_installed: z.boolean(),
  companion_used: z.boolean(),
  data_dir: z.string(),
  listen: z.string(),
  listen_fixed: z.string(),
  meaning_allowed: z.boolean(),
  network_address: z.string(),
  os: z.string(),
  password_needed: z.boolean(),
  remote: z.boolean(),
  server_compression: z.boolean(),
});
export type ServerSetup = z.infer<typeof ServerSetupSchema>;

export const AuthStatusResponseSchema = z.looseObject({
  account: AccountSchema.nullable().optional(),
  authenticated: z.boolean(),
  auto_login: z.boolean(),
  has_accounts: z.boolean(),
  login_required: z.boolean(),
  mode: z.string(),
  restore_id: z.string().optional(),
  server: ServerSetupSchema.nullable().optional(),
  session_id: z.string().optional(),
  setup_allowed: z.boolean(),
  setup_code_required: z.boolean().optional(),
  step_up_required: z.boolean(),
  user_count: z.number().int(),
});
export type AuthStatusResponse = z.infer<typeof AuthStatusResponseSchema>;

export const AvatarSchema = z.looseObject({
  asset_id: z.string(),
  entity_id: z.string(),
  entity_kind: z.string(),
});
export type Avatar = z.infer<typeof AvatarSchema>;

export const AvatarQuerySchema = z.looseObject({
  chat_id: z.string().optional(),
  entity_id: z.string().optional(),
  entity_kind: z.string().optional(),
  prompt: z.string(),
  without_avatars: z.array(z.string()).optional(),
});
export type AvatarQuery = z.infer<typeof AvatarQuerySchema>;

export const AvatarQueryStrictSchema = z.strictObject({
  chat_id: z.string().optional(),
  entity_id: z.string().optional(),
  entity_kind: z.string().optional(),
  prompt: z.string(),
  without_avatars: z.array(z.string()).optional(),
});
export type AvatarQueryStrict = z.infer<typeof AvatarQueryStrictSchema>;

export const AvatarReferenceSchema = z.looseObject({
  asset_id: z.string(),
  entity_id: z.string(),
  entity_kind: z.string(),
  name: z.string(),
});
export type AvatarReference = z.infer<typeof AvatarReferenceSchema>;

export const BackgroundSchema = z.looseObject({
  before: z.array(z.string()).optional(),
  fit: z.string().optional(),
  opacity: z.number().int().optional(),
  picture: z.string().optional(),
});
export type Background = z.infer<typeof BackgroundSchema>;

export const BackupSchema = z.looseObject({
  bytes: z.number().int(),
  created_at: z.number().int(),
  files: z.number().int(),
  name: z.string(),
});
export type Backup = z.infer<typeof BackupSchema>;

export const FileEntrySchema = z.looseObject({
  path: z.string(),
  sha256: z.string(),
  size: z.number().int(),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const ManifestSchema = z.looseObject({
  app_version: z.string().optional(),
  created_at: z.number().int(),
  files: z.array(FileEntrySchema),
  format: z.string(),
  version: z.number().int(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

export const BackupDetailResponseSchema = z.looseObject({
  backup: BackupSchema,
  manifest: ManifestSchema,
});
export type BackupDetailResponse = z.infer<typeof BackupDetailResponseSchema>;

export const BackupResponseSchema = z.looseObject({
  backup: BackupSchema,
});
export type BackupResponse = z.infer<typeof BackupResponseSchema>;

export const BackupsResponseSchema = z.looseObject({
  backups: z.array(BackupSchema),
});
export type BackupsResponse = z.infer<typeof BackupsResponseSchema>;

export const BlockSchema = z.looseObject({
  compressed: z.boolean().optional(),
  member: z.string().optional(),
  name: z.string().optional(),
  role: z.string().optional(),
  scope: z.array(z.string()).optional(),
  section: z.string(),
  source: z.string(),
  speaker: z.string().optional(),
  text: z.string(),
  tokens: z.number().int(),
  turn_id: z.string().optional(),
});
export type Block = z.infer<typeof BlockSchema>;

export const BookSizeSchema = z.looseObject({
  always_entries: z.number().int(),
  always_tokens: z.number().int(),
  entries: z.number().int(),
  ignore_budget_entries: z.number().int(),
  ignore_budget_tokens: z.number().int(),
  tokens: z.number().int(),
});
export type BookSize = z.infer<typeof BookSizeSchema>;

export const BookSchema = z.looseObject({
  created_at: z.number().int(),
  created_by: z.string(),
  created_date: z.string(),
  display_name: z.string(),
  home: z.string(),
  id: z.string(),
  name: z.string(),
  note: z.string(),
  revision: z.number().int(),
  size: BookSizeSchema.nullable().optional(),
  tags: z.array(z.string()),
  updated_at: z.number().int(),
  version: z.string(),
});
export type Book = z.infer<typeof BookSchema>;

export const BookInputSchema = z.looseObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  name: z.string(),
  note: z.string().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type BookInput = z.infer<typeof BookInputSchema>;

export const BookInputStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  name: z.string(),
  note: z.string().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type BookInputStrict = z.infer<typeof BookInputStrictSchema>;

export const BudgetHardSchema = z.looseObject({
  current_turn: z.number().int(),
  instructions: z.number().int(),
  lore: z.number().int(),
  recent_rounds: z.number().int(),
});
export type BudgetHard = z.infer<typeof BudgetHardSchema>;

export const BudgetHintSchema = z.looseObject({
  cause: z.string(),
  kind: z.string(),
  message: z.string(),
});
export type BudgetHint = z.infer<typeof BudgetHintSchema>;

export const BudgetTargetsSchema = z.looseObject({
  compression: z.number().int(),
  reserved: z.number().int(),
  summary: z.number().int(),
  verbatim: z.number().int(),
});
export type BudgetTargets = z.infer<typeof BudgetTargetsSchema>;

export const BudgetUsedSchema = z.looseObject({
  compression: z.number().int(),
  lore: z.number().int(),
  summary: z.number().int(),
  verbatim: z.number().int(),
});
export type BudgetUsed = z.infer<typeof BudgetUsedSchema>;

export const HistoryPartSchema = z.looseObject({
  tokens: z.number().int(),
  turns: z.number().int(),
});
export type HistoryPart = z.infer<typeof HistoryPartSchema>;

export const HistoryReportSchema = z.looseObject({
  compressed: HistoryPartSchema,
  cot: HistoryPartSchema,
  first_turn: z.number().int(),
  last_turn: z.number().int(),
  verbatim: HistoryPartSchema,
  without_cot: z.number().int(),
});
export type HistoryReport = z.infer<typeof HistoryReportSchema>;

export const BudgetReportSchema = z.looseObject({
  at: z.number().int().optional(),
  available: z.number().int(),
  compression: z.string().optional(),
  hard: BudgetHardSchema,
  hard_error: z.string().optional(),
  hints: z.array(BudgetHintSchema).optional(),
  history: HistoryReportSchema.nullable().optional(),
  lore_ceiling: z.number().int().optional(),
  lore_dropped: z.array(z.string()).optional(),
  mcw: z.number().int(),
  mode: z.string(),
  preset: z.string(),
  scale: z.number().optional(),
  summary_on: z.boolean().optional(),
  targets: BudgetTargetsSchema,
  used: BudgetUsedSchema,
  warnings: z.array(z.string()).optional(),
});
export type BudgetReport = z.infer<typeof BudgetReportSchema>;

export const BudgetSharesSchema = z.looseObject({
  compression: z.number().nullable().optional(),
  reserved: z.number().nullable().optional(),
  verbatim: z.number().nullable().optional(),
});
export type BudgetShares = z.infer<typeof BudgetSharesSchema>;

export const BudgetSharesStrictSchema = z.strictObject({
  compression: z.number().nullable().optional(),
  reserved: z.number().nullable().optional(),
  verbatim: z.number().nullable().optional(),
});
export type BudgetSharesStrict = z.infer<typeof BudgetSharesStrictSchema>;

export const BuildReasonCountSchema = z.looseObject({
  count: z.number().int(),
  reason: z.string(),
});
export type BuildReasonCount = z.infer<typeof BuildReasonCountSchema>;

export const BuildTimingSchema = z.looseObject({
  build_ms: z.number(),
  first_token_ms: z.number(),
  first_token_turns: z.number().int(),
});
export type BuildTiming = z.infer<typeof BuildTimingSchema>;

export const JSONBundleSchema = z.looseObject({
  format: z.string(),
  items: z.array(z.unknown()),
  kind: z.string(),
  version: z.number().int(),
});
export type JSONBundle = z.infer<typeof JSONBundleSchema>;

export const JSONBundleStrictSchema = z.strictObject({
  format: z.string(),
  items: z.array(z.unknown()),
  kind: z.string(),
  version: z.number().int(),
});
export type JSONBundleStrict = z.infer<typeof JSONBundleStrictSchema>;

export const BundleImportRequestSchema = z.looseObject({
  bundle: JSONBundleSchema.nullable().optional(),
  file: z.string().optional(),
  mode: z.string(),
  text: z.string().optional(),
});
export type BundleImportRequest = z.infer<typeof BundleImportRequestSchema>;

export const BundleImportRequestStrictSchema = z.strictObject({
  bundle: JSONBundleStrictSchema.nullable().optional(),
  file: z.string().optional(),
  mode: z.string(),
  text: z.string().optional(),
});
export type BundleImportRequestStrict = z.infer<typeof BundleImportRequestStrictSchema>;

export const CatalogResultSchema = z.looseObject({
  action: z.string(),
  error: z.string().optional(),
  id: z.string().optional(),
  index: z.number().int(),
  name: z.string(),
});
export type CatalogResult = z.infer<typeof CatalogResultSchema>;

export const TallySchema = z.looseObject({
  added: z.number().int(),
  duplicate: z.number().int(),
  overwritten: z.number().int(),
  renamed: z.number().int(),
  skipped: z.number().int(),
  updated: z.number().int(),
});
export type Tally = z.infer<typeof TallySchema>;

export const BundleImportResponseSchema = z.looseObject({
  results: z.array(CatalogResultSchema),
  tally: TallySchema,
  unresolved: z.array(z.string()),
});
export type BundleImportResponse = z.infer<typeof BundleImportResponseSchema>;

export const EntryInputSchema = z.looseObject({
  id: z.string().optional(),
  key: z.string(),
  position: z.number().int().nullable().optional(),
  spec: z.unknown(),
});
export type EntryInput = z.infer<typeof EntryInputSchema>;

export const EntryInputStrictSchema = z.strictObject({
  id: z.string().optional(),
  key: z.string(),
  position: z.number().int().nullable().optional(),
  spec: z.unknown(),
});
export type EntryInputStrict = z.infer<typeof EntryInputStrictSchema>;

export const BundleItemSchema = z.looseObject({
  created_by: z.string().optional(),
  entries: z.array(EntryInputSchema).optional(),
  name: z.string(),
  note: z.string().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type BundleItem = z.infer<typeof BundleItemSchema>;

export const CacheIntentRequestSchema = z.looseObject({
  interaction: z.string(),
  visible: z.boolean(),
  window_id: z.string(),
});
export type CacheIntentRequest = z.infer<typeof CacheIntentRequestSchema>;

export const CacheIntentRequestStrictSchema = z.strictObject({
  interaction: z.string(),
  visible: z.boolean(),
  window_id: z.string(),
});
export type CacheIntentRequestStrict = z.infer<typeof CacheIntentRequestStrictSchema>;

export const CapabilitiesResponseSchema = z.looseObject({
  api_version: z.string(),
  build_version: z.string(),
  features: z.record(z.string(), z.boolean()),
});
export type CapabilitiesResponse = z.infer<typeof CapabilitiesResponseSchema>;

export const KeywordSchema = z.looseObject({
  fuzzy: z.boolean().nullable().optional(),
  list: z.array(z.string()),
  word_order: z.string().optional(),
});
export type Keyword = z.infer<typeof KeywordSchema>;

export const KeywordStrictSchema = z.strictObject({
  fuzzy: z.boolean().nullable().optional(),
  list: z.array(z.string()),
  word_order: z.string().optional(),
});
export type KeywordStrict = z.infer<typeof KeywordStrictSchema>;

export const MatchSpecSchema = z.looseObject({
  keyword: KeywordSchema.nullable().optional(),
  match_token_window: z.number().int().nullable().optional(),
  match_turns: z.number().int().nullable().optional(),
  relevance: z.boolean().nullable().optional(),
});
export type MatchSpec = z.infer<typeof MatchSpecSchema>;

export const MatchSpecStrictSchema = z.strictObject({
  keyword: KeywordStrictSchema.nullable().optional(),
  match_token_window: z.number().int().nullable().optional(),
  match_turns: z.number().int().nullable().optional(),
  relevance: z.boolean().nullable().optional(),
});
export type MatchSpecStrict = z.infer<typeof MatchSpecStrictSchema>;

export const ScopeSpecSchema = z.looseObject({
  active_party: z.boolean().nullable().optional(),
  chat: z.boolean().nullable().optional(),
  instructions: z.boolean().nullable().optional(),
  lorebooks: z.boolean().nullable().optional(),
  recursion_max: z.number().int().nullable().optional(),
  recursion_only: z.number().int().nullable().optional(),
});
export type ScopeSpec = z.infer<typeof ScopeSpecSchema>;

export const ScopeSpecStrictSchema = z.strictObject({
  active_party: z.boolean().nullable().optional(),
  chat: z.boolean().nullable().optional(),
  instructions: z.boolean().nullable().optional(),
  lorebooks: z.boolean().nullable().optional(),
  recursion_max: z.number().int().nullable().optional(),
  recursion_only: z.number().int().nullable().optional(),
});
export type ScopeSpecStrict = z.infer<typeof ScopeSpecStrictSchema>;

export const CharacterEntrySchema = z.looseObject({
  cooldown: z.number().int().nullable().optional(),
  description: z.string(),
  enabled: z.boolean().nullable().optional(),
  ignore_budget: z.boolean().nullable().optional(),
  match: MatchSpecSchema.nullable().optional(),
  note: z.string().optional(),
  on_turn_count: z.number().int().nullable().optional(),
  priority: z.number().int().nullable().optional(),
  probability: z.number().nullable().optional(),
  probability_gate: z.boolean().nullable().optional(),
  scope: ScopeSpecSchema.optional(),
  sticky: z.number().int().nullable().optional(),
  surfaces: z.array(z.string()).optional(),
  transient: z.boolean().nullable().optional(),
  turn_type: z.string().optional(),
});
export type CharacterEntry = z.infer<typeof CharacterEntrySchema>;

export const CharacterEntryStrictSchema = z.strictObject({
  cooldown: z.number().int().nullable().optional(),
  description: z.string(),
  enabled: z.boolean().nullable().optional(),
  ignore_budget: z.boolean().nullable().optional(),
  match: MatchSpecStrictSchema.nullable().optional(),
  note: z.string().optional(),
  on_turn_count: z.number().int().nullable().optional(),
  priority: z.number().int().nullable().optional(),
  probability: z.number().nullable().optional(),
  probability_gate: z.boolean().nullable().optional(),
  scope: ScopeSpecStrictSchema.optional(),
  sticky: z.number().int().nullable().optional(),
  surfaces: z.array(z.string()).optional(),
  transient: z.boolean().nullable().optional(),
  turn_type: z.string().optional(),
});
export type CharacterEntryStrict = z.infer<typeof CharacterEntryStrictSchema>;

export const ExtensionDefinitionSchema = z.looseObject({ ext_uid: z.string().optional() });
export type ExtensionDefinition = z.infer<typeof ExtensionDefinitionSchema>;

export const ExtensionDefinitionStrictSchema = z.looseObject({ ext_uid: z.string() });
export type ExtensionDefinitionStrict = z.infer<typeof ExtensionDefinitionStrictSchema>;

export const InstructionSetSchema = z.looseObject({
  default_toggle: z.boolean().optional(),
  instructions: z.string(),
  name: z.string(),
  note: z.string().optional(),
  required: z.boolean().optional(),
  scope: z.array(z.string()).optional(),
});
export type InstructionSet = z.infer<typeof InstructionSetSchema>;

export const InstructionSetStrictSchema = z.strictObject({
  default_toggle: z.boolean().optional(),
  instructions: z.string(),
  name: z.string(),
  note: z.string().optional(),
  required: z.boolean().optional(),
  scope: z.array(z.string()).optional(),
});
export type InstructionSetStrict = z.infer<typeof InstructionSetStrictSchema>;

export const LoreEntrySchema = z.looseObject({
  id: z.string().optional(),
  key: z.string(),
  position: z.number().int(),
  spec: z.unknown(),
});
export type LoreEntry = z.infer<typeof LoreEntrySchema>;

export const LoreEntryStrictSchema = z.strictObject({
  id: z.string().optional(),
  key: z.string(),
  position: z.number().int(),
  spec: z.unknown(),
});
export type LoreEntryStrict = z.infer<typeof LoreEntryStrictSchema>;

export const SheetDataSchema = z.looseObject({
  appearance: z.string().optional(),
  description: CharacterEntrySchema,
  entries: z.array(LoreEntrySchema).optional(),
  example: z.string().optional(),
  extensions: z.array(ExtensionDefinitionSchema).optional(),
  instructions: z.array(InstructionSetSchema).optional(),
  note: z.string().optional(),
  personality: z.string().optional(),
  post_instructions: z.array(InstructionSetSchema).optional(),
  regex: z.unknown().optional(),
  voice: z.string().optional(),
});
export type SheetData = z.infer<typeof SheetDataSchema>;

export const SheetDataStrictSchema = z.strictObject({
  appearance: z.string().optional(),
  description: CharacterEntryStrictSchema,
  entries: z.array(LoreEntryStrictSchema).optional(),
  example: z.string().optional(),
  extensions: z.array(ExtensionDefinitionStrictSchema).optional(),
  instructions: z.array(InstructionSetStrictSchema).optional(),
  note: z.string().optional(),
  personality: z.string().optional(),
  post_instructions: z.array(InstructionSetStrictSchema).optional(),
  regex: z.unknown().optional(),
  voice: z.string().optional(),
});
export type SheetDataStrict = z.infer<typeof SheetDataStrictSchema>;

export const CharacterSchema = z.looseObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: SheetDataSchema,
  key: z.string(),
  name: z.string(),
  persona: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type Character = z.infer<typeof CharacterSchema>;

export const CharacterStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: SheetDataStrictSchema,
  key: z.string(),
  name: z.string(),
  persona: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type CharacterStrict = z.infer<typeof CharacterStrictSchema>;

export const ScenarioSchema = z.looseObject({
  cover: z.string().optional(),
  greetings: z.array(z.string()).optional(),
  image_style: z.string().optional(),
  instruction: z.string().optional(),
  music_style: z.string().optional(),
  name: z.string(),
  note: z.string().optional(),
  post_instruction: z.string().optional(),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

export const ScenarioStrictSchema = z.strictObject({
  cover: z.string().optional(),
  greetings: z.array(z.string()).optional(),
  image_style: z.string().optional(),
  instruction: z.string().optional(),
  music_style: z.string().optional(),
  name: z.string(),
  note: z.string().optional(),
  post_instruction: z.string().optional(),
});
export type ScenarioStrict = z.infer<typeof ScenarioStrictSchema>;

export const CardDataSchema = z.looseObject({
  characters: z.array(CharacterSchema).optional(),
  characters_default_on: z.boolean().optional(),
  example: z.string().optional(),
  extensions: z.array(ExtensionDefinitionSchema).optional(),
  instructions: z.array(InstructionSetSchema).optional(),
  lorebook: z.array(LoreEntrySchema).optional(),
  lorebook_default_off: z.boolean().optional(),
  note: z.string().optional(),
  post_instructions: z.array(InstructionSetSchema).optional(),
  regex: z.unknown().optional(),
  scenarios: z.array(ScenarioSchema).optional(),
  voice: z.string().optional(),
  world_turn: z.string().optional(),
});
export type CardData = z.infer<typeof CardDataSchema>;

export const CardDataStrictSchema = z.strictObject({
  characters: z.array(CharacterStrictSchema).optional(),
  characters_default_on: z.boolean().optional(),
  example: z.string().optional(),
  extensions: z.array(ExtensionDefinitionStrictSchema).optional(),
  instructions: z.array(InstructionSetStrictSchema).optional(),
  lorebook: z.array(LoreEntryStrictSchema).optional(),
  lorebook_default_off: z.boolean().optional(),
  note: z.string().optional(),
  post_instructions: z.array(InstructionSetStrictSchema).optional(),
  regex: z.unknown().optional(),
  scenarios: z.array(ScenarioStrictSchema).optional(),
  voice: z.string().optional(),
  world_turn: z.string().optional(),
});
export type CardDataStrict = z.infer<typeof CardDataStrictSchema>;

export const CardSchema = z.looseObject({
  created_at: z.number().int(),
  created_by: z.string(),
  created_date: z.string(),
  data: CardDataSchema,
  display_name: z.string(),
  fingerprint: z.string(),
  id: z.string(),
  lorebook_size: BookSizeSchema.nullable().optional(),
  name: z.string(),
  revision: z.number().int(),
  tags: z.array(z.string()),
  updated_at: z.number().int(),
  version: z.string(),
});
export type Card = z.infer<typeof CardSchema>;

export const CardInputSchema = z.looseObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: CardDataSchema,
  name: z.string(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type CardInput = z.infer<typeof CardInputSchema>;

export const CardInputStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: CardDataStrictSchema,
  name: z.string(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type CardInputStrict = z.infer<typeof CardInputStrictSchema>;

export const SheetInputSchema = z.looseObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: SheetDataSchema,
  name: z.string(),
  persona: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type SheetInput = z.infer<typeof SheetInputSchema>;

export const SheetInputStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: SheetDataStrictSchema,
  name: z.string(),
  persona: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type SheetInputStrict = z.infer<typeof SheetInputStrictSchema>;

export const CardPicturePromptRequestSchema = z.looseObject({
  character: SheetInputSchema.nullable().optional(),
  universe: CardInputSchema.nullable().optional(),
});
export type CardPicturePromptRequest = z.infer<typeof CardPicturePromptRequestSchema>;

export const CardPicturePromptRequestStrictSchema = z.strictObject({
  character: SheetInputStrictSchema.nullable().optional(),
  universe: CardInputStrictSchema.nullable().optional(),
});
export type CardPicturePromptRequestStrict = z.infer<typeof CardPicturePromptRequestStrictSchema>;

export const CardPromptSchema = z.looseObject({
  height: z.number().int(),
  prompt: z.string(),
  width: z.number().int(),
});
export type CardPrompt = z.infer<typeof CardPromptSchema>;

export const SchemaSchema = z.looseObject({
  type: z.string(),
  properties: z.record(z.string(), z.lazy((): z.ZodType => SchemaSchema)).optional(),
  additionalProperties: z.boolean().optional(),
  items: z.lazy((): z.ZodType => SchemaSchema).optional(),
  enum: z.array(z.unknown()).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  exclusiveMinimum: z.number().optional(),
  optional: z.boolean().optional(),
});
export type Schema = z.infer<typeof SchemaSchema>;

export const CatalogSchema = z.looseObject({
  id: z.string(),
  schema: SchemaSchema,
  scope: z.string(),
  source: z.string(),
  values: z.record(z.string(), z.unknown()),
  version: z.string(),
});
export type Catalog = z.infer<typeof CatalogSchema>;

export const ChangePasswordRequestSchema = z.looseObject({
  current_password: z.string(),
  new_password: z.string(),
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

export const ChangePasswordRequestStrictSchema = z.strictObject({
  current_password: z.string(),
  new_password: z.string(),
});
export type ChangePasswordRequestStrict = z.infer<typeof ChangePasswordRequestStrictSchema>;

export const SheetSchema = z.looseObject({
  created_at: z.number().int(),
  created_by: z.string(),
  created_date: z.string(),
  data: SheetDataSchema,
  display_name: z.string(),
  fingerprint: z.string(),
  id: z.string(),
  name: z.string(),
  persona: z.boolean(),
  revision: z.number().int(),
  tags: z.array(z.string()),
  updated_at: z.number().int(),
  version: z.string(),
});
export type Sheet = z.infer<typeof SheetSchema>;

export const CharacterResponseSchema = z.looseObject({
  character: SheetSchema,
});
export type CharacterResponse = z.infer<typeof CharacterResponseSchema>;

export const CharacterUpdateRequestSchema = z.looseObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: SheetDataSchema,
  expected_revision: z.number().int(),
  name: z.string(),
  persona: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type CharacterUpdateRequest = z.infer<typeof CharacterUpdateRequestSchema>;

export const CharacterUpdateRequestStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: SheetDataStrictSchema,
  expected_revision: z.number().int(),
  name: z.string(),
  persona: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type CharacterUpdateRequestStrict = z.infer<typeof CharacterUpdateRequestStrictSchema>;

export const CharactersResponseSchema = z.looseObject({
  characters: z.array(SheetSchema),
  favorite_ids: z.array(z.string()).optional(),
});
export type CharactersResponse = z.infer<typeof CharactersResponseSchema>;

export const PreviewSchema = z.looseObject({
  cast: z.array(z.string()).optional(),
  last_author: z.string().optional(),
  last_text: z.string().optional(),
  scenario: z.string().optional(),
  turns: z.number().int().optional(),
  universe_id: z.string().optional(),
});
export type Preview = z.infer<typeof PreviewSchema>;

export const ChatSchema = z.looseObject({
  active_at: z.number().int(),
  created_at: z.number().int(),
  id: z.string(),
  name: z.string(),
  preview: PreviewSchema,
  revision: z.number().int(),
  unreadable: z.string().optional(),
  updated_at: z.number().int(),
});
export type Chat = z.infer<typeof ChatSchema>;

export const ChatBranchRequestSchema = z.looseObject({
  name: z.string(),
  through_row_id: z.string(),
});
export type ChatBranchRequest = z.infer<typeof ChatBranchRequestSchema>;

export const ChatBranchRequestStrictSchema = z.strictObject({
  name: z.string(),
  through_row_id: z.string(),
});
export type ChatBranchRequestStrict = z.infer<typeof ChatBranchRequestStrictSchema>;

export const ChatCreateRequestSchema = z.looseObject({
  connection_id: z.string(),
  greeting_index: z.number().int().nullable().optional(),
  lorebook_refs: z.array(z.string()).optional(),
  name: z.string(),
  party_character_ids: z.array(z.string()).optional(),
  promptbook_refs: z.array(z.string()),
  scenario: z.string(),
  settings: z.record(z.string(), z.unknown()).optional(),
  type: z.string().optional(),
  universe_characters: z.array(z.string()).optional(),
  universe_id: z.string(),
  universe_lorebook: z.boolean().nullable().optional(),
  user_character_id: z.string().nullable().optional(),
});
export type ChatCreateRequest = z.infer<typeof ChatCreateRequestSchema>;

export const ChatCreateRequestStrictSchema = z.strictObject({
  connection_id: z.string(),
  greeting_index: z.number().int().nullable().optional(),
  lorebook_refs: z.array(z.string()).optional(),
  name: z.string(),
  party_character_ids: z.array(z.string()).optional(),
  promptbook_refs: z.array(z.string()),
  scenario: z.string(),
  settings: z.record(z.string(), z.unknown()).optional(),
  type: z.string().optional(),
  universe_characters: z.array(z.string()).optional(),
  universe_id: z.string(),
  universe_lorebook: z.boolean().nullable().optional(),
  user_character_id: z.string().nullable().optional(),
});
export type ChatCreateRequestStrict = z.infer<typeof ChatCreateRequestStrictSchema>;

export const ChatDeleteRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
});
export type ChatDeleteRequest = z.infer<typeof ChatDeleteRequestSchema>;

export const ChatDeleteRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
});
export type ChatDeleteRequestStrict = z.infer<typeof ChatDeleteRequestStrictSchema>;

export const ChosenPictureSchema = z.looseObject({
  entity_id: z.string(),
  entity_kind: z.string(),
  media_id: z.string(),
  name: z.string(),
});
export type ChosenPicture = z.infer<typeof ChosenPictureSchema>;

export const ShownBackgroundSchema = z.looseObject({
  entity_id: z.string(),
  entity_kind: z.string(),
  fit: z.string().optional(),
  media_id: z.string(),
  name: z.string(),
  opacity: z.number().int().optional(),
  row_id: z.string(),
});
export type ShownBackground = z.infer<typeof ShownBackgroundSchema>;

export const PictureSchema = z.looseObject({
  media_id: z.string(),
  name: z.string(),
});
export type Picture = z.infer<typeof PictureSchema>;

export const SpeakerSchema = z.looseObject({
  entity_id: z.string(),
  entity_kind: z.string(),
  member_id: z.string(),
  pictures: z.array(PictureSchema),
});
export type Speaker = z.infer<typeof SpeakerSchema>;

export const ChatExpressionsResponseSchema = z.looseObject({
  background: ShownBackgroundSchema.nullable().optional(),
  chosen: z.array(ChosenPictureSchema),
  random: z.boolean(),
  speakers: z.array(SpeakerSchema),
});
export type ChatExpressionsResponse = z.infer<typeof ChatExpressionsResponseSchema>;

export const ExtensionLayoutEntryViewSchema = z.looseObject({
  entry: z.string(),
  nodes: z.unknown(),
});
export type ExtensionLayoutEntryView = z.infer<typeof ExtensionLayoutEntryViewSchema>;

export const ExtensionLayoutViewSchema = z.looseObject({
  display: z.string(),
  entries: z.array(ExtensionLayoutEntryViewSchema),
  error: z.string().optional(),
  ext_uid: z.string(),
});
export type ExtensionLayoutView = z.infer<typeof ExtensionLayoutViewSchema>;

export const ExtensionOwnerViewSchema = z.looseObject({
  character_id: z.string(),
  ext_uid: z.string(),
  name: z.string(),
});
export type ExtensionOwnerView = z.infer<typeof ExtensionOwnerViewSchema>;

export const ExtensionPictureViewSchema = z.looseObject({
  entity_id: z.string(),
  entity_kind: z.string(),
  entry: z.string(),
  ext_uid: z.string(),
  media_id: z.string(),
  name: z.string(),
  namespace: z.string(),
});
export type ExtensionPictureView = z.infer<typeof ExtensionPictureViewSchema>;

export const ExtensionRecordViewSchema = z.looseObject({
  created_at: z.number().int(),
  entry: z.string(),
  ext_uid: z.string(),
  namespace: z.string(),
  revision: z.number().int(),
  updated_at: z.number().int(),
  value: z.unknown(),
});
export type ExtensionRecordView = z.infer<typeof ExtensionRecordViewSchema>;

export const ChatExtensionsResponseSchema = z.looseObject({
  definitions: z.array(z.unknown()),
  layouts: z.array(ExtensionLayoutViewSchema),
  owners: z.array(ExtensionOwnerViewSchema),
  pictures: z.array(ExtensionPictureViewSchema),
  records: z.array(ExtensionRecordViewSchema),
});
export type ChatExtensionsResponse = z.infer<typeof ChatExtensionsResponseSchema>;

export const ChatGPTAttemptResponseSchema = z.looseObject({
  error: z.string(),
  id: z.string(),
  same_computer: z.boolean(),
  secret_name: z.string(),
  state: z.string(),
  url: z.string(),
});
export type ChatGPTAttemptResponse = z.infer<typeof ChatGPTAttemptResponseSchema>;

export const ChatGPTFinishRequestSchema = z.looseObject({
  address: z.string(),
});
export type ChatGPTFinishRequest = z.infer<typeof ChatGPTFinishRequestSchema>;

export const ChatGPTFinishRequestStrictSchema = z.strictObject({
  address: z.string(),
});
export type ChatGPTFinishRequestStrict = z.infer<typeof ChatGPTFinishRequestStrictSchema>;

export const ChatGPTSignInDTOSchema = z.looseObject({
  email: z.string(),
  plan_allowed: z.boolean(),
  secret_name: z.string(),
  signed_in: z.boolean(),
});
export type ChatGPTSignInDTO = z.infer<typeof ChatGPTSignInDTOSchema>;

export const ChatGPTSignInsResponseSchema = z.looseObject({
  sign_ins: z.array(ChatGPTSignInDTOSchema),
});
export type ChatGPTSignInsResponse = z.infer<typeof ChatGPTSignInsResponseSchema>;

export const ChatGPTSignOutResponseSchema = z.looseObject({
  confirmed: z.boolean(),
});
export type ChatGPTSignOutResponse = z.infer<typeof ChatGPTSignOutResponseSchema>;

export const ChatGPTStartRequestSchema = z.looseObject({
  secret_name: z.string().optional(),
});
export type ChatGPTStartRequest = z.infer<typeof ChatGPTStartRequestSchema>;

export const ChatGPTStartRequestStrictSchema = z.strictObject({
  secret_name: z.string().optional(),
});
export type ChatGPTStartRequestStrict = z.infer<typeof ChatGPTStartRequestStrictSchema>;

export const ChatImageAnchorRequestSchema = z.looseObject({
  anchor_turn_id: z.string().nullable(),
  expected_revision: z.number().int(),
});
export type ChatImageAnchorRequest = z.infer<typeof ChatImageAnchorRequestSchema>;

export const ChatImageAnchorRequestStrictSchema = z.strictObject({
  anchor_turn_id: z.string().nullable(),
  expected_revision: z.number().int(),
});
export type ChatImageAnchorRequestStrict = z.infer<typeof ChatImageAnchorRequestStrictSchema>;

export const ChatImageGalleryRequestSchema = z.looseObject({
  avatar: z.boolean().optional(),
  entity_id: z.string(),
  entity_kind: z.string(),
  tags: z.array(z.string()).nullable().optional(),
});
export type ChatImageGalleryRequest = z.infer<typeof ChatImageGalleryRequestSchema>;

export const ChatImageGalleryRequestStrictSchema = z.strictObject({
  avatar: z.boolean().optional(),
  entity_id: z.string(),
  entity_kind: z.string(),
  tags: z.array(z.string()).nullable().optional(),
});
export type ChatImageGalleryRequestStrict = z.infer<typeof ChatImageGalleryRequestStrictSchema>;

export const ChatImageGroupDeleteResponseSchema = z.looseObject({
  deleted_ids: z.array(z.string()),
});
export type ChatImageGroupDeleteResponse = z.infer<typeof ChatImageGroupDeleteResponseSchema>;

export const ChatImageMoveNeighborSchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
});
export type ChatImageMoveNeighbor = z.infer<typeof ChatImageMoveNeighborSchema>;

export const ChatImageMoveNeighborStrictSchema = z.strictObject({
  id: z.string(),
  kind: z.string(),
});
export type ChatImageMoveNeighborStrict = z.infer<typeof ChatImageMoveNeighborStrictSchema>;

export const ChatImageMoveRequestSchema = z.looseObject({
  after: ChatImageMoveNeighborSchema.nullable().optional(),
  before: ChatImageMoveNeighborSchema.nullable().optional(),
  expected_revision: z.number().int(),
});
export type ChatImageMoveRequest = z.infer<typeof ChatImageMoveRequestSchema>;

export const ChatImageMoveRequestStrictSchema = z.strictObject({
  after: ChatImageMoveNeighborStrictSchema.nullable().optional(),
  before: ChatImageMoveNeighborStrictSchema.nullable().optional(),
  expected_revision: z.number().int(),
});
export type ChatImageMoveRequestStrict = z.infer<typeof ChatImageMoveRequestStrictSchema>;

export const ChatImageResponseSchema = z.looseObject({
  anchor_turn_id: z.string().nullable(),
  background: z.boolean().optional(),
  cfg: z.number(),
  created_at: z.number().int(),
  error: z.string(),
  file_height: z.number().int().optional(),
  file_width: z.number().int().optional(),
  focus: z.string(),
  height: z.number().int(),
  id: z.string(),
  mime: z.string(),
  model: z.string(),
  negative: z.string(),
  origin: z.string(),
  position: z.number().int(),
  prompt: z.string(),
  provider: z.string(),
  removed: z.boolean().optional(),
  reply_row_id: z.string().optional(),
  revision: z.number().int(),
  seed: z.number().int(),
  short_id: z.string(),
  status: z.string(),
  steps: z.number().int(),
  tags: z.array(z.string()),
  updated_at: z.number().int(),
  variant_of: z.string(),
  width: z.number().int(),
});
export type ChatImageResponse = z.infer<typeof ChatImageResponseSchema>;

export const ChatImageUpdateRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  focus: z.string(),
  negative: z.string(),
  prompt: z.string(),
  short_id: z.string().optional(),
  tags: z.array(z.string()),
});
export type ChatImageUpdateRequest = z.infer<typeof ChatImageUpdateRequestSchema>;

export const ChatImageUpdateRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  focus: z.string(),
  negative: z.string(),
  prompt: z.string(),
  short_id: z.string().optional(),
  tags: z.array(z.string()),
});
export type ChatImageUpdateRequestStrict = z.infer<typeof ChatImageUpdateRequestStrictSchema>;

export const ChatImagesResponseSchema = z.looseObject({
  has_more: z.boolean(),
  images: z.array(ChatImageResponseSchema),
  next_before_position: z.number().int().optional(),
});
export type ChatImagesResponse = z.infer<typeof ChatImagesResponseSchema>;

export const ChatListResponseSchema = z.looseObject({
  chats: z.array(ChatSchema),
});
export type ChatListResponse = z.infer<typeof ChatListResponseSchema>;

export const ChatLorebookEntrySchema = z.looseObject({
  character_id: z.string(),
  created_at: z.number().int(),
  id: z.string(),
  key: z.string(),
  position: z.number().int(),
  revision: z.number().int(),
  spec: z.unknown(),
  updated_at: z.number().int(),
});
export type ChatLorebookEntry = z.infer<typeof ChatLorebookEntrySchema>;

export const ChatLorebookEntryCreateRequestSchema = z.looseObject({
  character_id: z.string().optional(),
  key: z.string(),
  position: z.number().int(),
  spec: z.unknown(),
});
export type ChatLorebookEntryCreateRequest = z.infer<typeof ChatLorebookEntryCreateRequestSchema>;

export const ChatLorebookEntryCreateRequestStrictSchema = z.strictObject({
  character_id: z.string().optional(),
  key: z.string(),
  position: z.number().int(),
  spec: z.unknown(),
});
export type ChatLorebookEntryCreateRequestStrict = z.infer<typeof ChatLorebookEntryCreateRequestStrictSchema>;

export const ChatLorebookEntryDeleteRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
});
export type ChatLorebookEntryDeleteRequest = z.infer<typeof ChatLorebookEntryDeleteRequestSchema>;

export const ChatLorebookEntryDeleteRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
});
export type ChatLorebookEntryDeleteRequestStrict = z.infer<typeof ChatLorebookEntryDeleteRequestStrictSchema>;

export const ChatLorebookEntryResponseSchema = z.looseObject({
  entry: ChatLorebookEntrySchema,
  size: BookSizeSchema.nullable().optional(),
});
export type ChatLorebookEntryResponse = z.infer<typeof ChatLorebookEntryResponseSchema>;

export const ChatLorebookEntryUpdateRequestSchema = z.looseObject({
  character_id: z.string().optional(),
  expected_revision: z.number().int(),
  key: z.string(),
  position: z.number().int(),
  spec: z.unknown(),
});
export type ChatLorebookEntryUpdateRequest = z.infer<typeof ChatLorebookEntryUpdateRequestSchema>;

export const ChatLorebookEntryUpdateRequestStrictSchema = z.strictObject({
  character_id: z.string().optional(),
  expected_revision: z.number().int(),
  key: z.string(),
  position: z.number().int(),
  spec: z.unknown(),
});
export type ChatLorebookEntryUpdateRequestStrict = z.infer<typeof ChatLorebookEntryUpdateRequestStrictSchema>;

export const ChatLorebookResponseSchema = z.looseObject({
  entries: z.array(ChatLorebookEntrySchema),
  size: BookSizeSchema.nullable().optional(),
});
export type ChatLorebookResponse = z.infer<typeof ChatLorebookResponseSchema>;

export const ChatResponseSchema = z.looseObject({
  chat: ChatSchema,
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

export const MusicSchema = z.looseObject({
  at: z.number().int(),
  play: z.string(),
});
export type Music = z.infer<typeof MusicSchema>;

export const RenameSchema = z.looseObject({
  from: z.string(),
  member_id: z.string(),
  to: z.string(),
});
export type Rename = z.infer<typeof RenameSchema>;

export const ChatRowMetaSchema = z.looseObject({
  asked: z.boolean().optional(),
  background: BackgroundSchema.nullable().optional(),
  choices: z.array(z.string()).optional(),
  cut_off: z.boolean().optional(),
  expression: z.string().optional(),
  hidden: z.boolean().optional(),
  job_id: z.string().optional(),
  music: MusicSchema.nullable().optional(),
  phase: z.string().optional(),
  pictures: z.array(z.string()).optional(),
  renames: z.array(RenameSchema).optional(),
});
export type ChatRowMeta = z.infer<typeof ChatRowMetaSchema>;

export const ChatRowSchema = z.looseObject({
  author: z.string(),
  created_at: z.number().int(),
  id: z.string(),
  member_id: z.string(),
  meta: ChatRowMetaSchema,
  origin: z.string(),
  parent: z.string(),
  position: z.number().int(),
  revision: z.number().int(),
  role: z.string(),
  text: z.string(),
  turn_ordinal: z.number().int(),
  updated_at: z.number().int(),
  variant_index: z.number().int(),
  variants: z.array(z.string()),
});
export type ChatRow = z.infer<typeof ChatRowSchema>;

export const ChatRowCompressedRequestSchema = z.looseObject({
  text: z.string(),
});
export type ChatRowCompressedRequest = z.infer<typeof ChatRowCompressedRequestSchema>;

export const ChatRowCompressedRequestStrictSchema = z.strictObject({
  text: z.string(),
});
export type ChatRowCompressedRequestStrict = z.infer<typeof ChatRowCompressedRequestStrictSchema>;

export const ChatRowCompressedResponseSchema = z.looseObject({
  model: z.string(),
  text: z.string(),
});
export type ChatRowCompressedResponse = z.infer<typeof ChatRowCompressedResponseSchema>;

export const ChatRowDeleteRangeRequestSchema = z.looseObject({
  end_row_id: z.string(),
  start_row_id: z.string(),
});
export type ChatRowDeleteRangeRequest = z.infer<typeof ChatRowDeleteRangeRequestSchema>;

export const ChatRowDeleteRangeRequestStrictSchema = z.strictObject({
  end_row_id: z.string(),
  start_row_id: z.string(),
});
export type ChatRowDeleteRangeRequestStrict = z.infer<typeof ChatRowDeleteRangeRequestStrictSchema>;

export const ChatRowDeleteRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
});
export type ChatRowDeleteRequest = z.infer<typeof ChatRowDeleteRequestSchema>;

export const ChatRowDeleteRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
});
export type ChatRowDeleteRequestStrict = z.infer<typeof ChatRowDeleteRequestStrictSchema>;

export const ChatRowEditRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  text: z.string(),
});
export type ChatRowEditRequest = z.infer<typeof ChatRowEditRequestSchema>;

export const ChatRowEditRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  text: z.string(),
});
export type ChatRowEditRequestStrict = z.infer<typeof ChatRowEditRequestStrictSchema>;

export const ChatRowHiddenRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  hidden: z.boolean(),
});
export type ChatRowHiddenRequest = z.infer<typeof ChatRowHiddenRequestSchema>;

export const ChatRowHiddenRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  hidden: z.boolean(),
});
export type ChatRowHiddenRequestStrict = z.infer<typeof ChatRowHiddenRequestStrictSchema>;

export const ChatRowMoveRequestSchema = z.looseObject({
  after_row_id: z.string(),
  before_row_id: z.string(),
});
export type ChatRowMoveRequest = z.infer<typeof ChatRowMoveRequestSchema>;

export const ChatRowMoveRequestStrictSchema = z.strictObject({
  after_row_id: z.string(),
  before_row_id: z.string(),
});
export type ChatRowMoveRequestStrict = z.infer<typeof ChatRowMoveRequestStrictSchema>;

export const ChatRowResponseSchema = z.looseObject({
  row: ChatRowSchema,
});
export type ChatRowResponse = z.infer<typeof ChatRowResponseSchema>;

export const ChatRowVariantRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  index: z.number().int(),
});
export type ChatRowVariantRequest = z.infer<typeof ChatRowVariantRequestSchema>;

export const ChatRowVariantRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  index: z.number().int(),
});
export type ChatRowVariantRequestStrict = z.infer<typeof ChatRowVariantRequestStrictSchema>;

export const ChatRowsResponseSchema = z.looseObject({
  has_more: z.boolean(),
  rows: z.array(ChatRowSchema),
});
export type ChatRowsResponse = z.infer<typeof ChatRowsResponseSchema>;

export const ChatSearchSnippetPartSchema = z.looseObject({
  match: z.boolean(),
  text: z.string(),
});
export type ChatSearchSnippetPart = z.infer<typeof ChatSearchSnippetPartSchema>;

export const ChatSearchHitSchema = z.looseObject({
  chat_id: z.string(),
  row: ChatRowSchema,
  snippet: z.array(ChatSearchSnippetPartSchema).optional(),
});
export type ChatSearchHit = z.infer<typeof ChatSearchHitSchema>;

export const ChatSearchResponseSchema = z.looseObject({
  hits: z.array(ChatSearchHitSchema),
  next_cursor: z.string().optional(),
});
export type ChatSearchResponse = z.infer<typeof ChatSearchResponseSchema>;

export const ChatSettingsSchema = z.looseObject({
  revision: z.number().int(),
  updated_at: z.number().int(),
  values: z.record(z.string(), z.unknown()),
});
export type ChatSettings = z.infer<typeof ChatSettingsSchema>;

export const ChatSettingsPatchRequestSchema = z.looseObject({
  clear: z.array(z.string()).optional(),
  expected_revision: z.number().int(),
  patch: z.record(z.string(), z.unknown()).optional(),
});
export type ChatSettingsPatchRequest = z.infer<typeof ChatSettingsPatchRequestSchema>;

export const ChatSettingsPatchRequestStrictSchema = z.strictObject({
  clear: z.array(z.string()).optional(),
  expected_revision: z.number().int(),
  patch: z.record(z.string(), z.unknown()).optional(),
});
export type ChatSettingsPatchRequestStrict = z.infer<typeof ChatSettingsPatchRequestStrictSchema>;

export const ChatSettingsResponseSchema = z.looseObject({
  settings: ChatSettingsSchema,
});
export type ChatSettingsResponse = z.infer<typeof ChatSettingsResponseSchema>;

export const JobTargetLockResponseSchema = z.looseObject({
  chat_id: z.string().optional(),
  member: z.string().optional(),
  turn: z.string().optional(),
  type: z.string().optional(),
});
export type JobTargetLockResponse = z.infer<typeof JobTargetLockResponseSchema>;

export const JobResponseSchema = z.looseObject({
  action_id: z.string(),
  attempt_errors: z.array(AttemptErrorResponseSchema).optional(),
  chat_id: z.string().optional(),
  code: z.string().optional(),
  created_at: z.number().int(),
  error: z.string().optional(),
  finished_at: z.number().int().optional(),
  id: z.string(),
  image_id: z.string().optional(),
  image_percent: z.number().int().optional(),
  images_ahead: z.number().int().optional(),
  kind: z.string(),
  owner: ActionOwnerSchema,
  phase: z.string().optional(),
  priority: z.number().int(),
  request_id: z.string().optional(),
  retry_after: z.number().int().optional(),
  retry_attempt: z.number().int().optional(),
  stages_committed: z.number().int().optional(),
  stages_total: z.number().int().optional(),
  started_at: z.number().int().optional(),
  state: z.string(),
  target_lock: JobTargetLockResponseSchema.nullable().optional(),
  turn_id: z.string().optional(),
  updated_at: z.number().int(),
  work: z.string().optional(),
});
export type JobResponse = z.infer<typeof JobResponseSchema>;

export const ChatStateResponseSchema = z.looseObject({
  actions: z.array(ActionResponseSchema),
  chat: ChatSchema,
  has_more_images: z.boolean(),
  has_more_rows: z.boolean(),
  images: z.array(ChatImageResponseSchema),
  jobs: z.array(JobResponseSchema),
  rows: z.array(ChatRowSchema),
  settings: ChatSettingsSchema,
});
export type ChatStateResponse = z.infer<typeof ChatStateResponseSchema>;

export const ChatUpdateRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  name: z.string(),
});
export type ChatUpdateRequest = z.infer<typeof ChatUpdateRequestSchema>;

export const ChatUpdateRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  name: z.string(),
});
export type ChatUpdateRequestStrict = z.infer<typeof ChatUpdateRequestStrictSchema>;

export const ClearPasswordRequestSchema = z.looseObject({
  current_password: z.string().optional(),
});
export type ClearPasswordRequest = z.infer<typeof ClearPasswordRequestSchema>;

export const ClearPasswordRequestStrictSchema = z.strictObject({
  current_password: z.string().optional(),
});
export type ClearPasswordRequestStrict = z.infer<typeof ClearPasswordRequestStrictSchema>;

export const CommandsResultSchema = z.looseObject({
  data: z.record(z.string(), z.unknown()).optional(),
  kind: z.string(),
  message: z.string().optional(),
});
export type CommandsResult = z.infer<typeof CommandsResultSchema>;

export const CompanionStatusSchema = z.looseObject({
  backoff_until: z.number().int().optional(),
  default_model: z.string().optional(),
  enabled: z.boolean(),
  endpoint: z.string(),
  error: z.string().optional(),
  last_probe_at: z.number().int().optional(),
  liveness: z.boolean(),
  managed: z.boolean(),
  model: z.string().optional(),
  models: z.array(z.string()).optional(),
  models_dir: z.string().optional(),
  packages_dir: z.string().optional(),
  ready: z.boolean(),
  remove_command: z.string().optional(),
  restarts: z.number().int(),
  running: z.boolean(),
  runtime: z.string(),
  runtime_note: z.string().optional(),
  script: z.string(),
  setup_command: z.string().optional(),
  shared: z.boolean(),
  state: z.string(),
});
export type CompanionStatus = z.infer<typeof CompanionStatusSchema>;

export const CompanionActionResponseSchema = z.looseObject({
  status: CompanionStatusSchema,
});
export type CompanionActionResponse = z.infer<typeof CompanionActionResponseSchema>;

export const CompressionAgainResponseSchema = z.looseObject({
  turns: z.number().int(),
});
export type CompressionAgainResponse = z.infer<typeof CompressionAgainResponseSchema>;

export const CompressionBrowserSettingsSchema = z.looseObject({
  drop_consecutive: z.boolean(),
  force_tokens: z.array(z.string()),
  model: z.string(),
  quantize: z.string(),
  rate: z.number(),
});
export type CompressionBrowserSettings = z.infer<typeof CompressionBrowserSettingsSchema>;

export const CompressionClaimSchema = z.looseObject({
  chat_id: z.string(),
  expires_at: z.number().int(),
  keep_words: z.array(z.string()),
  lease_token: z.string(),
  text: z.string(),
  turn_id: z.string(),
});
export type CompressionClaim = z.infer<typeof CompressionClaimSchema>;

export const CompressionClaimRequestSchema = z.looseObject({
  session_id: z.string(),
});
export type CompressionClaimRequest = z.infer<typeof CompressionClaimRequestSchema>;

export const CompressionClaimRequestStrictSchema = z.strictObject({
  session_id: z.string(),
});
export type CompressionClaimRequestStrict = z.infer<typeof CompressionClaimRequestStrictSchema>;

export const CompressionClaimResultSchema = z.looseObject({
  claims: z.array(CompressionClaimSchema),
  enabled: z.boolean(),
  settings: CompressionBrowserSettingsSchema,
});
export type CompressionClaimResult = z.infer<typeof CompressionClaimResultSchema>;

export const CompressionEngineStatusSchema = z.looseObject({
  enabled: z.boolean(),
  id: z.string(),
  ready: z.boolean(),
});
export type CompressionEngineStatus = z.infer<typeof CompressionEngineStatusSchema>;

export const CompressionPreviewRequestSchema = z.looseObject({
  text: z.string(),
});
export type CompressionPreviewRequest = z.infer<typeof CompressionPreviewRequestSchema>;

export const CompressionPreviewRequestStrictSchema = z.strictObject({
  text: z.string(),
});
export type CompressionPreviewRequestStrict = z.infer<typeof CompressionPreviewRequestStrictSchema>;

export const CompressionPreviewResponseSchema = z.looseObject({
  model: z.string(),
  text: z.string(),
});
export type CompressionPreviewResponse = z.infer<typeof CompressionPreviewResponseSchema>;

export const CompressionReleaseRequestSchema = z.looseObject({
  chat_id: z.string(),
  lease_token: z.string(),
  turn_id: z.string(),
});
export type CompressionReleaseRequest = z.infer<typeof CompressionReleaseRequestSchema>;

export const CompressionReleaseRequestStrictSchema = z.strictObject({
  chat_id: z.string(),
  lease_token: z.string(),
  turn_id: z.string(),
});
export type CompressionReleaseRequestStrict = z.infer<typeof CompressionReleaseRequestStrictSchema>;

export const CompressionStatusSchema = z.looseObject({
  enabled: z.boolean(),
  engines: z.array(CompressionEngineStatusSchema),
  ready: z.boolean(),
  reason: z.string(),
});
export type CompressionStatus = z.infer<typeof CompressionStatusSchema>;

export const CompressionWriteRequestSchema = z.looseObject({
  chat_id: z.string(),
  lease_token: z.string(),
  model: z.string(),
  source: z.string(),
  text: z.string(),
  turn_id: z.string(),
});
export type CompressionWriteRequest = z.infer<typeof CompressionWriteRequestSchema>;

export const CompressionWriteRequestStrictSchema = z.strictObject({
  chat_id: z.string(),
  lease_token: z.string(),
  model: z.string(),
  source: z.string(),
  text: z.string(),
  turn_id: z.string(),
});
export type CompressionWriteRequestStrict = z.infer<typeof CompressionWriteRequestStrictSchema>;

export const CompressionWriteResponseSchema = z.looseObject({
  written: z.boolean(),
});
export type CompressionWriteResponse = z.infer<typeof CompressionWriteResponseSchema>;

export const ProviderConfigDTOSchema = z.looseObject({
  allow: z.array(z.string()).optional(),
  allow_fallbacks: z.boolean().nullable().optional(),
  fallback: z.array(z.string()).optional(),
  order: z.array(z.string()).optional(),
  sticky: z.boolean().nullable().optional(),
});
export type ProviderConfigDTO = z.infer<typeof ProviderConfigDTOSchema>;

export const ConnectionDTOSchema = z.looseObject({
  api_id: z.string(),
  cache_identity: z.string().optional(),
  context_size: z.number().int(),
  created_at: z.number().int(),
  extra_headers: z.record(z.string(), z.string()),
  id: z.string(),
  listed_context: z.number().int().optional(),
  max_concurrency: z.number().int(),
  model: z.string(),
  model_context_window: z.number().int().optional(),
  model_max_output: z.number().int().optional(),
  model_settings: z.array(z.string()).optional(),
  name: z.string(),
  options: z.record(z.string(), z.unknown()),
  party: z.record(z.string(), z.unknown()),
  provider_config: ProviderConfigDTOSchema,
  reasoning_efforts: z.array(z.string()).optional(),
  revision: z.number().int(),
  scroll: z.record(z.string(), z.unknown()),
  takes_pdf: z.boolean().optional(),
  tokenizer: z.string(),
  type: z.string(),
  updated_at: z.number().int(),
});
export type ConnectionDTO = z.infer<typeof ConnectionDTOSchema>;

export const ConnectionDuplicateRequestSchema = z.looseObject({
  name: z.string().optional(),
});
export type ConnectionDuplicateRequest = z.infer<typeof ConnectionDuplicateRequestSchema>;

export const ConnectionDuplicateRequestStrictSchema = z.strictObject({
  name: z.string().optional(),
});
export type ConnectionDuplicateRequestStrict = z.infer<typeof ConnectionDuplicateRequestStrictSchema>;

export const ConnectionInputSchema = z.looseObject({
  api_id: z.string(),
  context_size: z.number().int(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  listed_context: z.number().int().optional(),
  max_concurrency: z.number().int(),
  model: z.string(),
  name: z.string().optional(),
  options: z.unknown().optional(),
  party: z.unknown().optional(),
  provider_config: z.unknown().optional(),
  scroll: z.unknown().optional(),
  tokenizer: z.string().optional(),
  type: z.string(),
});
export type ConnectionInput = z.infer<typeof ConnectionInputSchema>;

export const ConnectionInputStrictSchema = z.strictObject({
  api_id: z.string(),
  context_size: z.number().int(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  listed_context: z.number().int().optional(),
  max_concurrency: z.number().int(),
  model: z.string(),
  name: z.string().optional(),
  options: z.unknown().optional(),
  party: z.unknown().optional(),
  provider_config: z.unknown().optional(),
  scroll: z.unknown().optional(),
  tokenizer: z.string().optional(),
  type: z.string(),
});
export type ConnectionInputStrict = z.infer<typeof ConnectionInputStrictSchema>;

export const ConnectionMadeTodayResponseSchema = z.looseObject({
  count: z.number().int(),
});
export type ConnectionMadeTodayResponse = z.infer<typeof ConnectionMadeTodayResponseSchema>;

export const ConnectionPatchRequestSchema = z.looseObject({
  api_id: z.string().nullable().optional(),
  context_size: z.number().int().nullable().optional(),
  expected_revision: z.number().int(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  listed_context: z.number().int().nullable().optional(),
  max_concurrency: z.number().int().nullable().optional(),
  model: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  options: z.unknown().optional(),
  party: z.unknown().optional(),
  provider_config: z.unknown().optional(),
  scroll: z.unknown().optional(),
  tokenizer: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
});
export type ConnectionPatchRequest = z.infer<typeof ConnectionPatchRequestSchema>;

export const ConnectionPatchRequestStrictSchema = z.strictObject({
  api_id: z.string().nullable().optional(),
  context_size: z.number().int().nullable().optional(),
  expected_revision: z.number().int(),
  extra_headers: z.record(z.string(), z.string()).optional(),
  listed_context: z.number().int().nullable().optional(),
  max_concurrency: z.number().int().nullable().optional(),
  model: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  options: z.unknown().optional(),
  party: z.unknown().optional(),
  provider_config: z.unknown().optional(),
  scroll: z.unknown().optional(),
  tokenizer: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
});
export type ConnectionPatchRequestStrict = z.infer<typeof ConnectionPatchRequestStrictSchema>;

export const ConnectionReplaceRequestSchema = z.looseObject({
  with: z.string(),
});
export type ConnectionReplaceRequest = z.infer<typeof ConnectionReplaceRequestSchema>;

export const ConnectionReplaceRequestStrictSchema = z.strictObject({
  with: z.string(),
});
export type ConnectionReplaceRequestStrict = z.infer<typeof ConnectionReplaceRequestStrictSchema>;

export const ConnectionResponseSchema = z.looseObject({
  connection: ConnectionDTOSchema,
});
export type ConnectionResponse = z.infer<typeof ConnectionResponseSchema>;

export const ConnectionUseChatSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
});
export type ConnectionUseChat = z.infer<typeof ConnectionUseChatSchema>;

export const ConnectionUsesResponseSchema = z.looseObject({
  chats: z.array(ConnectionUseChatSchema),
  defaults: z.array(z.string()),
});
export type ConnectionUsesResponse = z.infer<typeof ConnectionUsesResponseSchema>;

export const ConnectionsResponseSchema = z.looseObject({
  connections: z.array(ConnectionDTOSchema),
});
export type ConnectionsResponse = z.infer<typeof ConnectionsResponseSchema>;

export const CreateAccountRequestSchema = z.looseObject({
  actor_password: z.string().optional(),
  invite: z.boolean().optional(),
  is_admin: z.boolean(),
  password: z.string().optional(),
  username: z.string(),
});
export type CreateAccountRequest = z.infer<typeof CreateAccountRequestSchema>;

export const CreateAccountRequestStrictSchema = z.strictObject({
  actor_password: z.string().optional(),
  invite: z.boolean().optional(),
  is_admin: z.boolean(),
  password: z.string().optional(),
  username: z.string(),
});
export type CreateAccountRequestStrict = z.infer<typeof CreateAccountRequestStrictSchema>;

export const DatabaseSchema = z.looseObject({
  account_id: z.string().optional(),
  bytes: z.number().int(),
  integrity: z.string().optional(),
  path: z.string(),
  problems: z.array(z.string()).optional(),
  tier: z.string(),
  wal_bytes: z.number().int(),
});
export type Database = z.infer<typeof DatabaseSchema>;

export const DatabaseSummarySchema = z.looseObject({
  bytes: z.number().int(),
  checked_at: z.number().int().optional(),
  databases: z.array(DatabaseSchema),
  integrity: z.string().optional(),
});
export type DatabaseSummary = z.infer<typeof DatabaseSummarySchema>;

export const DefaultsDefineSchema = z.looseObject({
  format: z.string(),
  path: z.string(),
});
export type DefaultsDefine = z.infer<typeof DefaultsDefineSchema>;

export const ProvenanceSchema = z.looseObject({
  leaf_hash: z.string(),
  path: z.string(),
  source_version: z.string(),
  status: z.string(),
  unit: z.string(),
  updated_at: z.number().int(),
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const DefaultsResponseSchema = z.looseObject({
  catalog_hash: z.string(),
  configs: z.array(CatalogSchema),
  defines: z.array(DefaultsDefineSchema),
  provenance: z.array(ProvenanceSchema),
  skipped: z.boolean(),
});
export type DefaultsResponse = z.infer<typeof DefaultsResponseSchema>;

export const DeleteAccountRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;

export const DeleteAccountRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
});
export type DeleteAccountRequestStrict = z.infer<typeof DeleteAccountRequestStrictSchema>;

export const DeleteRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
});
export type DeleteRequest = z.infer<typeof DeleteRequestSchema>;

export const DeleteRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
});
export type DeleteRequestStrict = z.infer<typeof DeleteRequestStrictSchema>;

export const DisplayTextSchema = z.looseObject({
  member_id: z.string().optional(),
  target: z.string(),
  text: z.string(),
});
export type DisplayText = z.infer<typeof DisplayTextSchema>;

export const DisplayTextStrictSchema = z.strictObject({
  member_id: z.string().optional(),
  target: z.string(),
  text: z.string(),
});
export type DisplayTextStrict = z.infer<typeof DisplayTextStrictSchema>;

export const ScenarioCoverSchema = z.looseObject({
  asset_id: z.string(),
  entity_id: z.string(),
  entity_kind: z.string(),
  scenario: z.string(),
  universe_id: z.string(),
});
export type ScenarioCover = z.infer<typeof ScenarioCoverSchema>;

export const EntityAvatarsResponseSchema = z.looseObject({
  avatars: z.array(AvatarSchema),
  covers: z.array(ScenarioCoverSchema),
});
export type EntityAvatarsResponse = z.infer<typeof EntityAvatarsResponseSchema>;

export const EntityMediaMadeSchema = z.looseObject({
  cfg: z.number().optional(),
  chat_id: z.string().optional(),
  height: z.number().int().optional(),
  model: z.string().optional(),
  negative: z.string().optional(),
  prompt: z.string(),
  provider: z.string().optional(),
  reply_row_id: z.string().optional(),
  seed: z.number().int().optional(),
  steps: z.number().int().optional(),
  width: z.number().int().optional(),
});
export type EntityMediaMade = z.infer<typeof EntityMediaMadeSchema>;

export const SoundSchema = z.looseObject({
  ends: z.number(),
  loudness: z.number(),
  seconds: z.number(),
});
export type Sound = z.infer<typeof SoundSchema>;

export const SoundStrictSchema = z.strictObject({
  ends: z.number(),
  loudness: z.number(),
  seconds: z.number(),
});
export type SoundStrict = z.infer<typeof SoundStrictSchema>;

export const EntityMediaAssetResponseSchema = z.looseObject({
  created_at: z.number().int(),
  id: z.string(),
  made: EntityMediaMadeSchema.nullable().optional(),
  mime: z.string(),
  note: z.string(),
  revision: z.number().int(),
  short_id: z.string(),
  size_bytes: z.number().int(),
  sound: SoundSchema.nullable().optional(),
  tags: z.array(z.string()),
  updated_at: z.number().int(),
});
export type EntityMediaAssetResponse = z.infer<typeof EntityMediaAssetResponseSchema>;

export const EntityMediaListResponseSchema = z.looseObject({
  assets: z.array(EntityMediaAssetResponseSchema),
});
export type EntityMediaListResponse = z.infer<typeof EntityMediaListResponseSchema>;

export const EntityMediaReorderRequestSchema = z.looseObject({
  asset_ids: z.array(z.string()),
});
export type EntityMediaReorderRequest = z.infer<typeof EntityMediaReorderRequestSchema>;

export const EntityMediaReorderRequestStrictSchema = z.strictObject({
  asset_ids: z.array(z.string()),
});
export type EntityMediaReorderRequestStrict = z.infer<typeof EntityMediaReorderRequestStrictSchema>;

export const EntityMediaTagsRequestSchema = z.looseObject({
  add: z.array(z.string()).optional(),
  asset_ids: z.array(z.string()),
  remove: z.array(z.string()).optional(),
});
export type EntityMediaTagsRequest = z.infer<typeof EntityMediaTagsRequestSchema>;

export const EntityMediaTagsRequestStrictSchema = z.strictObject({
  add: z.array(z.string()).optional(),
  asset_ids: z.array(z.string()),
  remove: z.array(z.string()).optional(),
});
export type EntityMediaTagsRequestStrict = z.infer<typeof EntityMediaTagsRequestStrictSchema>;

export const EntityMediaUpdateRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  note: z.string(),
  short_id: z.string().optional(),
  tags: z.array(z.string()),
});
export type EntityMediaUpdateRequest = z.infer<typeof EntityMediaUpdateRequestSchema>;

export const EntityMediaUpdateRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  note: z.string(),
  short_id: z.string().optional(),
  tags: z.array(z.string()),
});
export type EntityMediaUpdateRequestStrict = z.infer<typeof EntityMediaUpdateRequestStrictSchema>;

export const EntitySourceSchema = z.looseObject({
  brought_at: z.number().int().optional(),
  edited: z.boolean(),
  name: z.string(),
  newer: z.boolean(),
  origin: z.string(),
  resettable: z.boolean(),
});
export type EntitySource = z.infer<typeof EntitySourceSchema>;

export const EntitySourceResponseSchema = z.looseObject({
  source: EntitySourceSchema,
});
export type EntitySourceResponse = z.infer<typeof EntitySourceResponseSchema>;

export const EntryRecordSchema = z.looseObject({
  book_id: z.string(),
  created_at: z.number().int(),
  id: z.string(),
  key: z.string(),
  position: z.number().int(),
  revision: z.number().int(),
  spec: z.unknown(),
  updated_at: z.number().int(),
});
export type EntryRecord = z.infer<typeof EntryRecordSchema>;

export const ExtensionPreviewRequestSchema = z.looseObject({
  character_id: z.string().optional(),
  definition: z.unknown(),
  universe_id: z.string().optional(),
});
export type ExtensionPreviewRequest = z.infer<typeof ExtensionPreviewRequestSchema>;

export const ExtensionPreviewRequestStrictSchema = z.strictObject({
  character_id: z.string().optional(),
  definition: z.unknown(),
  universe_id: z.string().optional(),
});
export type ExtensionPreviewRequestStrict = z.infer<typeof ExtensionPreviewRequestStrictSchema>;

export const FavoriteRequestSchema = z.looseObject({
  favorite: z.boolean(),
});
export type FavoriteRequest = z.infer<typeof FavoriteRequestSchema>;

export const FavoriteRequestStrictSchema = z.strictObject({
  favorite: z.boolean(),
});
export type FavoriteRequestStrict = z.infer<typeof FavoriteRequestStrictSchema>;

export const FileInfoSchema = z.looseObject({
  modified_at: z.number().int(),
  name: z.string(),
  size: z.number().int(),
});
export type FileInfo = z.infer<typeof FileInfoSchema>;

export const GuidedOverrideStateResponseSchema = z.looseObject({
  schema: z.boolean(),
  template: z.boolean(),
});
export type GuidedOverrideStateResponse = z.infer<typeof GuidedOverrideStateResponseSchema>;

export const GuidedScopeResponseSchema = z.looseObject({
  connection_required: z.boolean(),
  description: z.string().optional(),
  kind: z.string(),
  label: z.string(),
  next_kinds: z.array(z.string()).optional(),
  profile_schema_override: z.boolean(),
  profile_template_override: z.boolean(),
  request_overrides: z.boolean(),
  research: z.boolean().optional(),
  schema_source: z.string(),
  shipped_version: z.string().optional(),
  styles: z.array(z.string()).optional(),
  template_source: z.string(),
});
export type GuidedScopeResponse = z.infer<typeof GuidedScopeResponseSchema>;

export const GuidedShippedResponseSchema = z.looseObject({
  schema: z.record(z.string(), z.unknown()),
  template: z.string(),
});
export type GuidedShippedResponse = z.infer<typeof GuidedShippedResponseSchema>;

export const GuidedCatalogResponseSchema = z.looseObject({
  catalog_version: z.string(),
  connection_id: z.string().optional(),
  overrides: z.record(z.string(), GuidedOverrideStateResponseSchema),
  schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
  scopes: z.array(GuidedScopeResponseSchema),
  shipped: z.record(z.string(), GuidedShippedResponseSchema),
  templates: z.record(z.string(), z.string()),
  web_search_protocols: z.array(z.string()),
});
export type GuidedCatalogResponse = z.infer<typeof GuidedCatalogResponseSchema>;

export const GuidedPageRequestSchema = z.looseObject({
  url: z.string(),
});
export type GuidedPageRequest = z.infer<typeof GuidedPageRequestSchema>;

export const GuidedPageRequestStrictSchema = z.strictObject({
  url: z.string(),
});
export type GuidedPageRequestStrict = z.infer<typeof GuidedPageRequestStrictSchema>;

export const GuidedPageResponseSchema = z.looseObject({
  text: z.string(),
  title: z.string(),
  truncated: z.boolean(),
  url: z.string(),
});
export type GuidedPageResponse = z.infer<typeof GuidedPageResponseSchema>;

export const GuidedPreviewBlockResponseSchema = z.looseObject({
  name: z.string(),
  role: z.string(),
  text: z.string(),
  tokens: z.number().int(),
});
export type GuidedPreviewBlockResponse = z.infer<typeof GuidedPreviewBlockResponseSchema>;

export const GuidedSourceSchema = z.looseObject({
  text: z.string(),
  title: z.string().optional(),
  url: z.string().optional(),
});
export type GuidedSource = z.infer<typeof GuidedSourceSchema>;

export const GuidedSourceStrictSchema = z.strictObject({
  text: z.string(),
  title: z.string().optional(),
  url: z.string().optional(),
});
export type GuidedSourceStrict = z.infer<typeof GuidedSourceStrictSchema>;

export const GuidedPreviewRequestSchema = z.looseObject({
  brief: z.string(),
  connection_id: z.string().optional(),
  context: z.string().optional(),
  kind: z.string(),
  schema: z.string().optional(),
  sources: z.array(GuidedSourceSchema).optional(),
  style: z.string().optional(),
  template: z.string().optional(),
  web_search: z.boolean().optional(),
});
export type GuidedPreviewRequest = z.infer<typeof GuidedPreviewRequestSchema>;

export const GuidedPreviewRequestStrictSchema = z.strictObject({
  brief: z.string(),
  connection_id: z.string().optional(),
  context: z.string().optional(),
  kind: z.string(),
  schema: z.string().optional(),
  sources: z.array(GuidedSourceStrictSchema).optional(),
  style: z.string().optional(),
  template: z.string().optional(),
  web_search: z.boolean().optional(),
});
export type GuidedPreviewRequestStrict = z.infer<typeof GuidedPreviewRequestStrictSchema>;

export const GuidedPreviewResponseSchema = z.looseObject({
  blocks: z.array(GuidedPreviewBlockResponseSchema),
  connection_id: z.string(),
  context_size: z.number().int(),
  fits: z.boolean(),
  kind: z.string(),
  output_cap: z.number().int(),
  prompt: z.string(),
  prompt_tokens: z.number().int(),
  reason: z.string().optional(),
  schema_source: z.string(),
  template_source: z.string(),
});
export type GuidedPreviewResponse = z.infer<typeof GuidedPreviewResponseSchema>;

export const HealthResponseSchema = z.looseObject({
  status: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const HomeAccessRequestSchema = z.looseObject({
  address_mode: z.string(),
  enabled: z.boolean(),
  fixed_address: z.string(),
  name: z.string(),
  port: z.number().int(),
  provider: z.string(),
  replace: z.boolean().optional(),
  token: z.string().optional(),
});
export type HomeAccessRequest = z.infer<typeof HomeAccessRequestSchema>;

export const HomeAccessRequestStrictSchema = z.strictObject({
  address_mode: z.string(),
  enabled: z.boolean(),
  fixed_address: z.string(),
  name: z.string(),
  port: z.number().int(),
  provider: z.string(),
  replace: z.boolean().optional(),
  token: z.string().optional(),
});
export type HomeAccessRequestStrict = z.infer<typeof HomeAccessRequestStrictSchema>;

export const HomeAccessTailscaleRequestSchema = z.looseObject({
  on: z.boolean(),
});
export type HomeAccessTailscaleRequest = z.infer<typeof HomeAccessTailscaleRequestSchema>;

export const HomeAccessTailscaleRequestStrictSchema = z.strictObject({
  on: z.boolean(),
});
export type HomeAccessTailscaleRequestStrict = z.infer<typeof HomeAccessTailscaleRequestStrictSchema>;

export const SettingsSchema = z.looseObject({
  address_mode: z.string(),
  enabled: z.boolean(),
  fixed_address: z.string(),
  name: z.string(),
  port: z.number().int(),
  provider: z.string(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const TailscaleStatusSchema = z.looseObject({
  approve_url: z.string(),
  error: z.string(),
  state: z.string(),
  url: z.string(),
});
export type TailscaleStatus = z.infer<typeof TailscaleStatusSchema>;

export const HomeaccessStatusSchema = z.looseObject({
  address: z.string(),
  certificate_error: z.string(),
  certificate_expires_at: z.number().int(),
  error: z.string(),
  lan_address: z.string(),
  name_check: z.string(),
  settings: SettingsSchema,
  state: z.string(),
  tailscale: TailscaleStatusSchema,
  tailscale_address: z.string(),
  token_saved: z.boolean(),
  url: z.string(),
});
export type HomeaccessStatus = z.infer<typeof HomeaccessStatusSchema>;

export const IdleLogoutRequestSchema = z.looseObject({
  minutes: z.number().int(),
});
export type IdleLogoutRequest = z.infer<typeof IdleLogoutRequestSchema>;

export const IdleLogoutRequestStrictSchema = z.strictObject({
  minutes: z.number().int(),
});
export type IdleLogoutRequestStrict = z.infer<typeof IdleLogoutRequestStrictSchema>;

export const ImageChoiceDTOSchema = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
});
export type ImageChoiceDTO = z.infer<typeof ImageChoiceDTOSchema>;

export const ImageChoicesResponseSchema = z.looseObject({
  height: z.number().int().optional(),
  samplers: z.array(ImageChoiceDTOSchema),
  schedulers: z.array(ImageChoiceDTOSchema),
  width: z.number().int().optional(),
});
export type ImageChoicesResponse = z.infer<typeof ImageChoicesResponseSchema>;

export const InvitationResponseSchema = z.looseObject({
  expires_at: z.number().int(),
  token: z.string(),
});
export type InvitationResponse = z.infer<typeof InvitationResponseSchema>;

export const JobEventResponseSchema = z.looseObject({
  data: z.unknown(),
  event: z.string(),
  seq: z.number().int(),
});
export type JobEventResponse = z.infer<typeof JobEventResponseSchema>;

export const KickAllSessionsResponseSchema = z.looseObject({
  revoked: z.number().int(),
});
export type KickAllSessionsResponse = z.infer<typeof KickAllSessionsResponseSchema>;

export const LibraryDeleteRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
});
export type LibraryDeleteRequest = z.infer<typeof LibraryDeleteRequestSchema>;

export const LibraryDeleteRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
});
export type LibraryDeleteRequestStrict = z.infer<typeof LibraryDeleteRequestStrictSchema>;

export const LinkImportRequestSchema = z.looseObject({
  mode: z.string(),
  url: z.string(),
});
export type LinkImportRequest = z.infer<typeof LinkImportRequestSchema>;

export const LinkImportRequestStrictSchema = z.strictObject({
  mode: z.string(),
  url: z.string(),
});
export type LinkImportRequestStrict = z.infer<typeof LinkImportRequestStrictSchema>;

export const LoginRequestSchema = z.looseObject({
  password: z.string(),
  username: z.string(),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const LoginRequestStrictSchema = z.strictObject({
  password: z.string(),
  username: z.string(),
});
export type LoginRequestStrict = z.infer<typeof LoginRequestStrictSchema>;

export const LookupEntryDTOSchema = z.looseObject({
  capabilities: z.array(z.string()).optional(),
  context_window: z.number().int().optional(),
  max_output: z.number().int().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  raw: z.record(z.string(), z.unknown()).optional(),
});
export type LookupEntryDTO = z.infer<typeof LookupEntryDTOSchema>;

export const LookupResponseSchema = z.looseObject({
  entry: LookupEntryDTOSchema.nullable().optional(),
  found: z.boolean(),
  settings: z.array(z.string()).optional(),
  source: z.string(),
  warnings: z.array(z.string()),
});
export type LookupResponse = z.infer<typeof LookupResponseSchema>;

export const LoreActivationSchema = z.looseObject({
  appends: z.array(z.string()),
  baked: z.array(z.string()),
  budget: z.number().int(),
  deferred: z.array(z.string()),
  dropped: z.array(z.string()),
  transient: z.array(z.string()),
  used: z.number().int(),
  warnings: z.array(z.string()),
});
export type LoreActivation = z.infer<typeof LoreActivationSchema>;

export const LorebookDetailResponseSchema = z.looseObject({
  entries: z.array(EntryRecordSchema),
  lorebook: BookSchema,
});
export type LorebookDetailResponse = z.infer<typeof LorebookDetailResponseSchema>;

export const LorebookEntriesReorderRequestSchema = z.looseObject({
  entry_ids: z.array(z.string()),
  expected_revision: z.number().int(),
});
export type LorebookEntriesReorderRequest = z.infer<typeof LorebookEntriesReorderRequestSchema>;

export const LorebookEntriesReorderRequestStrictSchema = z.strictObject({
  entry_ids: z.array(z.string()),
  expected_revision: z.number().int(),
});
export type LorebookEntriesReorderRequestStrict = z.infer<typeof LorebookEntriesReorderRequestStrictSchema>;

export const LorebookEntriesResponseSchema = z.looseObject({
  entries: z.array(EntryRecordSchema),
});
export type LorebookEntriesResponse = z.infer<typeof LorebookEntriesResponseSchema>;

export const LorebookEntryDeleteResponseSchema = z.looseObject({
  size: BookSizeSchema.nullable().optional(),
});
export type LorebookEntryDeleteResponse = z.infer<typeof LorebookEntryDeleteResponseSchema>;

export const LorebookEntryResponseSchema = z.looseObject({
  entry: EntryRecordSchema,
  size: BookSizeSchema.nullable().optional(),
});
export type LorebookEntryResponse = z.infer<typeof LorebookEntryResponseSchema>;

export const LorebookEntryUpdateRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  key: z.string().nullable().optional(),
  position: z.number().int().nullable().optional(),
  spec: z.unknown().optional(),
});
export type LorebookEntryUpdateRequest = z.infer<typeof LorebookEntryUpdateRequestSchema>;

export const LorebookEntryUpdateRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  key: z.string().nullable().optional(),
  position: z.number().int().nullable().optional(),
  spec: z.unknown().optional(),
});
export type LorebookEntryUpdateRequestStrict = z.infer<typeof LorebookEntryUpdateRequestStrictSchema>;

export const LorebookResponseSchema = z.looseObject({
  lorebook: BookSchema,
});
export type LorebookResponse = z.infer<typeof LorebookResponseSchema>;

export const LorebookUpdateRequestSchema = z.looseObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  expected_revision: z.number().int(),
  name: z.string(),
  note: z.string().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type LorebookUpdateRequest = z.infer<typeof LorebookUpdateRequestSchema>;

export const LorebookUpdateRequestStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  expected_revision: z.number().int(),
  name: z.string(),
  note: z.string().optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type LorebookUpdateRequestStrict = z.infer<typeof LorebookUpdateRequestStrictSchema>;

export const LorebooksResponseSchema = z.looseObject({
  favorite_ids: z.array(z.string()).optional(),
  lorebooks: z.array(BookSchema),
});
export type LorebooksResponse = z.infer<typeof LorebooksResponseSchema>;

export const MainSchema = z.looseObject({
  kind: z.string().optional(),
  text: z.string().optional(),
  turn_ids: z.array(z.string()).optional(),
});
export type Main = z.infer<typeof MainSchema>;

export const MainStrictSchema = z.strictObject({
  kind: z.string().optional(),
  text: z.string().optional(),
  turn_ids: z.array(z.string()).optional(),
});
export type MainStrict = z.infer<typeof MainStrictSchema>;

export const ModelinfoStatusSchema = z.looseObject({
  error: z.string().optional(),
  fallback_error: z.string().optional(),
  fallback_fetched_at: z.number().int().optional(),
  fetched_at: z.number().int().optional(),
  refreshing: z.boolean(),
  source: z.string(),
});
export type ModelinfoStatus = z.infer<typeof ModelinfoStatusSchema>;

export const ModelCatalogResponseSchema = z.looseObject({
  status: ModelinfoStatusSchema,
});
export type ModelCatalogResponse = z.infer<typeof ModelCatalogResponseSchema>;

export const ModelInfoDTOSchema = z.looseObject({
  cached_input_cost_per_million: z.number().optional(),
  context_window: z.number().int().optional(),
  id: z.string(),
  input_cost_per_million: z.number().optional(),
  listed_context: z.number().int().optional(),
  max_output_tokens: z.number().int().optional(),
  metadata_source: z.string().optional(),
  mode: z.string().optional(),
  output_cost_per_million: z.number().optional(),
  owned_by: z.string().optional(),
  reasoning_efforts: z.array(z.string()).optional(),
  reference_images: z.number().int().nullable().optional(),
  retires_on: z.string().optional(),
  settings: z.array(z.string()).optional(),
  subscription_included: z.boolean().nullable().optional(),
  subscription_input_multiplier: z.number().optional(),
  supports_reasoning: z.boolean().optional(),
  supports_vision: z.boolean().optional(),
  takes_pdf: z.boolean().nullable().optional(),
});
export type ModelInfoDTO = z.infer<typeof ModelInfoDTOSchema>;

export const ModelsResponseSchema = z.looseObject({
  models: z.array(ModelInfoDTOSchema),
  plan_pays: z.boolean().optional(),
  warnings: z.array(z.string()),
});
export type ModelsResponse = z.infer<typeof ModelsResponseSchema>;

export const PlayingSchema = z.looseObject({
  at: z.number().int(),
  by_hand: z.boolean(),
  play: z.string(),
  track_ids: z.array(z.string()),
});
export type Playing = z.infer<typeof PlayingSchema>;

export const TrackSchema = z.looseObject({
  categories: z.array(z.string()),
  entity_id: z.string(),
  entity_kind: z.string(),
  id: z.string(),
  made_in: z.string().optional(),
  moods: z.array(z.string()),
  name: z.string(),
  revision: z.number().int(),
  short_id: z.string(),
  sound: SoundSchema.nullable().optional(),
});
export type Track = z.infer<typeof TrackSchema>;

export const WantedSchema = z.looseObject({
  mood: z.string(),
  row_id: z.string(),
  words: z.string().optional(),
});
export type Wanted = z.infer<typeof WantedSchema>;

export const MusicStateSchema = z.looseObject({
  categories: z.array(z.string()),
  making: z.array(z.string()),
  mode: z.string(),
  now: PlayingSchema.nullable().optional(),
  tracks: z.array(TrackSchema),
  wanted: z.array(WantedSchema),
});
export type MusicState = z.infer<typeof MusicStateSchema>;

export const ReleaseSchema = z.looseObject({
  date: z.string().optional(),
  link: z.string().optional(),
  version: z.string(),
});
export type Release = z.infer<typeof ReleaseSchema>;

export const TriedModelSchema = z.looseObject({
  for: z.array(z.string()),
  link: z.string().optional(),
  name: z.string(),
  note: z.string().optional(),
  size: z.string().optional(),
  where: z.string(),
});
export type TriedModel = z.infer<typeof TriedModelSchema>;

export const OnlineFileSchema = z.looseObject({
  models: z.array(TriedModelSchema),
  releases: z.record(z.string(), ReleaseSchema),
  updated: z.string(),
  version: z.number().int(),
});
export type OnlineFile = z.infer<typeof OnlineFileSchema>;

export const PartyMemberSchema = z.looseObject({
  character_id: z.string(),
  connection_id: z.string(),
  cooldown: z.number().int(),
  created_at: z.number().int(),
  enabled: z.boolean(),
  fuzzy: z.boolean(),
  id: z.string(),
  match_turns: z.number().int(),
  name: z.string(),
  overrides: z.record(z.string(), z.unknown()),
  present: z.boolean(),
  revision: z.number().int(),
  trigger_mode: z.string(),
  triggers: z.array(z.string()),
  updated_at: z.number().int(),
  word_order: z.string(),
});
export type PartyMember = z.infer<typeof PartyMemberSchema>;

export const PartyUserSchema = z.looseObject({
  character_id: z.string(),
  name: z.string(),
});
export type PartyUser = z.infer<typeof PartyUserSchema>;

export const PartySchema = z.looseObject({
  created_at: z.number().int(),
  fallback: z.string(),
  members: z.array(PartyMemberSchema),
  order: z.string(),
  response_mode: z.string(),
  revision: z.number().int(),
  universe_reaction: z.string(),
  updated_at: z.number().int(),
  user: PartyUserSchema,
});
export type Party = z.infer<typeof PartySchema>;

export const PartyCandidateResponseSchema = z.looseObject({
  member_id: z.string(),
  reason: z.string(),
  waited: z.number().int(),
});
export type PartyCandidateResponse = z.infer<typeof PartyCandidateResponseSchema>;

export const PartyMemberInputSchema = z.looseObject({
  character_id: z.string(),
  connection_id: z.string(),
  cooldown: z.number().int().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  fuzzy: z.boolean().nullable().optional(),
  id: z.string(),
  match_turns: z.number().int().nullable().optional(),
  name: z.string(),
  overrides: z.record(z.string(), z.unknown()),
  present: z.boolean().nullable().optional(),
  trigger_mode: z.string(),
  triggers: z.array(z.string()),
  word_order: z.string().nullable().optional(),
});
export type PartyMemberInput = z.infer<typeof PartyMemberInputSchema>;

export const PartyMemberInputStrictSchema = z.strictObject({
  character_id: z.string(),
  connection_id: z.string(),
  cooldown: z.number().int().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  fuzzy: z.boolean().nullable().optional(),
  id: z.string(),
  match_turns: z.number().int().nullable().optional(),
  name: z.string(),
  overrides: z.record(z.string(), z.unknown()),
  present: z.boolean().nullable().optional(),
  trigger_mode: z.string(),
  triggers: z.array(z.string()),
  word_order: z.string().nullable().optional(),
});
export type PartyMemberInputStrict = z.infer<typeof PartyMemberInputStrictSchema>;

export const PartyNextRequestSchema = z.looseObject({
  passed: z.record(z.string(), z.string()).optional(),
});
export type PartyNextRequest = z.infer<typeof PartyNextRequestSchema>;

export const PartyNextRequestStrictSchema = z.strictObject({
  passed: z.record(z.string(), z.string()).optional(),
});
export type PartyNextRequestStrict = z.infer<typeof PartyNextRequestStrictSchema>;

export const PartyNextResponseSchema = z.looseObject({
  after_row_id: z.string(),
  line: z.array(PartyCandidateResponseSchema),
  member_id: z.string(),
  name: z.string(),
});
export type PartyNextResponse = z.infer<typeof PartyNextResponseSchema>;

export const PartyUserInputSchema = z.looseObject({
  character_id: z.string(),
  name: z.string(),
});
export type PartyUserInput = z.infer<typeof PartyUserInputSchema>;

export const PartyUserInputStrictSchema = z.strictObject({
  character_id: z.string(),
  name: z.string(),
});
export type PartyUserInputStrict = z.infer<typeof PartyUserInputStrictSchema>;

export const PartyPutRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  fallback: z.string(),
  members: z.array(PartyMemberInputSchema),
  order: z.string(),
  response_mode: z.string(),
  universe_reaction: z.string(),
  user: PartyUserInputSchema,
});
export type PartyPutRequest = z.infer<typeof PartyPutRequestSchema>;

export const PartyPutRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  fallback: z.string(),
  members: z.array(PartyMemberInputStrictSchema),
  order: z.string(),
  response_mode: z.string(),
  universe_reaction: z.string(),
  user: PartyUserInputStrictSchema,
});
export type PartyPutRequestStrict = z.infer<typeof PartyPutRequestStrictSchema>;

export const PartyRenameRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  name: z.string(),
  tell: z.boolean(),
});
export type PartyRenameRequest = z.infer<typeof PartyRenameRequestSchema>;

export const PartyRenameRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  name: z.string(),
  tell: z.boolean(),
});
export type PartyRenameRequestStrict = z.infer<typeof PartyRenameRequestStrictSchema>;

export const PartyResponseSchema = z.looseObject({
  party: PartySchema,
});
export type PartyResponse = z.infer<typeof PartyResponseSchema>;

export const PayloadSchema = z.looseObject({
  blocks: z.array(BlockSchema),
  budget: BudgetReportSchema.nullable().optional(),
  cached: z.boolean().optional(),
  chat_id: z.string().optional(),
  context_size: z.number().int(),
  grouping: z.string().optional(),
  lore_activation: LoreActivationSchema.nullable().optional(),
  main: z.array(BlockSchema).optional(),
  main_key: z.string().optional(),
  prefix_hash: z.string().optional(),
  previous_response_id: z.string().optional(),
  profile: z.string().optional(),
  prompt_cache_key: z.string().optional(),
  rebuild_turns: z.number().int(),
  rebuilt: z.boolean().optional(),
  scope_id: z.string().optional(),
  surface: z.string().optional(),
  total_tokens: z.number().int(),
  turns_since_rebuild: z.number().int(),
  warnings: z.array(z.string()).optional(),
});
export type Payload = z.infer<typeof PayloadSchema>;

export const PendingRestoreSchema = z.looseObject({
  created_at: z.number().int(),
  source: z.string(),
  staged: z.string(),
});
export type PendingRestore = z.infer<typeof PendingRestoreSchema>;

export const PendingBackupResponseSchema = z.looseObject({
  pending: z.boolean(),
  restore: PendingRestoreSchema.nullable().optional(),
});
export type PendingBackupResponse = z.infer<typeof PendingBackupResponseSchema>;

export const PictureAvatarsResponseSchema = z.looseObject({
  avatars: z.array(AvatarReferenceSchema),
});
export type PictureAvatarsResponse = z.infer<typeof PictureAvatarsResponseSchema>;

export const ProblemReportRequestSchema = z.looseObject({
  api_id: z.string().optional(),
  call_id: z.string().optional(),
  chat_id: z.string().optional(),
  connection_id: z.string().optional(),
  include_texts: z.boolean().optional(),
  job_id: z.string().optional(),
  problem: z.string().optional(),
});
export type ProblemReportRequest = z.infer<typeof ProblemReportRequestSchema>;

export const ProblemReportRequestStrictSchema = z.strictObject({
  api_id: z.string().optional(),
  call_id: z.string().optional(),
  chat_id: z.string().optional(),
  connection_id: z.string().optional(),
  include_texts: z.boolean().optional(),
  job_id: z.string().optional(),
  problem: z.string().optional(),
});
export type ProblemReportRequestStrict = z.infer<typeof ProblemReportRequestStrictSchema>;

export const ProblemReportResponseSchema = z.looseObject({
  text: z.string(),
});
export type ProblemReportResponse = z.infer<typeof ProblemReportResponseSchema>;

export const ProfileConfigPatchRequestSchema = z.looseObject({
  clear: z.array(z.string()).optional(),
  expected_revision: z.number().int(),
  patch: z.record(z.string(), z.unknown()).optional(),
});
export type ProfileConfigPatchRequest = z.infer<typeof ProfileConfigPatchRequestSchema>;

export const ProfileConfigPatchRequestStrictSchema = z.strictObject({
  clear: z.array(z.string()).optional(),
  expected_revision: z.number().int(),
  patch: z.record(z.string(), z.unknown()).optional(),
});
export type ProfileConfigPatchRequestStrict = z.infer<typeof ProfileConfigPatchRequestStrictSchema>;

export const ProfileConfigResponseSchema = z.looseObject({
  revision: z.number().int(),
  values: z.record(z.string(), z.unknown()),
});
export type ProfileConfigResponse = z.infer<typeof ProfileConfigResponseSchema>;

export const ProfileEffectiveResponseSchema = z.looseObject({
  server_compression_available: z.boolean(),
  server_compression_block: z.string(),
  server_compression_ready: z.boolean(),
  values: z.record(z.string(), z.unknown()),
});
export type ProfileEffectiveResponse = z.infer<typeof ProfileEffectiveResponseSchema>;

export const ProfileExportRequestSchema = z.looseObject({
  parts: z.array(z.string()),
  password: z.string().optional(),
});
export type ProfileExportRequest = z.infer<typeof ProfileExportRequestSchema>;

export const ProfileExportRequestStrictSchema = z.strictObject({
  parts: z.array(z.string()),
  password: z.string().optional(),
});
export type ProfileExportRequestStrict = z.infer<typeof ProfileExportRequestStrictSchema>;

export const ProfilePartCountSchema = z.looseObject({
  count: z.number().int(),
  part: z.string(),
});
export type ProfilePartCount = z.infer<typeof ProfilePartCountSchema>;

export const ProfileFilePreviewSchema = z.looseObject({
  app_version: z.string(),
  exported_at: z.string(),
  parts: z.array(ProfilePartCountSchema),
});
export type ProfileFilePreview = z.infer<typeof ProfileFilePreviewSchema>;

export const ProfileImportFailureSchema = z.looseObject({
  error: z.string(),
  name: z.string(),
  part: z.string(),
});
export type ProfileImportFailure = z.infer<typeof ProfileImportFailureSchema>;

export const ProfilePartResultSchema = z.looseObject({
  part: z.string(),
  tally: TallySchema,
});
export type ProfilePartResult = z.infer<typeof ProfilePartResultSchema>;

export const ProfileImportResultSchema = z.looseObject({
  failures: z.array(ProfileImportFailureSchema),
  parts: z.array(ProfilePartResultSchema),
  unresolved: z.array(z.string()),
});
export type ProfileImportResult = z.infer<typeof ProfileImportResultSchema>;

export const RuleSchema = z.looseObject({
  boundary_begin: z.string().optional(),
  boundary_end: z.string().optional(),
  capture_once: z.boolean().optional(),
  command: z.string().optional(),
  enabled: z.boolean().nullable().optional(),
  find: z.string(),
  flags: z.string().optional(),
  history: z.boolean().optional(),
  id: z.string().optional(),
  instruction: z.boolean().optional(),
  lore: z.boolean().optional(),
  name: z.string(),
  note: z.string().optional(),
  older_than: z.number().int().nullable().optional(),
  replace: z.string(),
  scenario: z.boolean().optional(),
  scope: z.string().optional(),
  targets: z.array(z.string()).optional(),
});
export type Rule = z.infer<typeof RuleSchema>;

export const RuleStrictSchema = z.strictObject({
  boundary_begin: z.string().optional(),
  boundary_end: z.string().optional(),
  capture_once: z.boolean().optional(),
  command: z.string().optional(),
  enabled: z.boolean().nullable().optional(),
  find: z.string(),
  flags: z.string().optional(),
  history: z.boolean().optional(),
  id: z.string().optional(),
  instruction: z.boolean().optional(),
  lore: z.boolean().optional(),
  name: z.string(),
  note: z.string().optional(),
  older_than: z.number().int().nullable().optional(),
  replace: z.string(),
  scenario: z.boolean().optional(),
  scope: z.string().optional(),
  targets: z.array(z.string()).optional(),
});
export type RuleStrict = z.infer<typeof RuleStrictSchema>;

export const RuleSetSchema = z.looseObject({
  display: z.array(RuleSchema).optional(),
  request: z.array(RuleSchema).optional(),
  response: z.array(RuleSchema).optional(),
});
export type RuleSet = z.infer<typeof RuleSetSchema>;

export const RuleSetStrictSchema = z.strictObject({
  display: z.array(RuleStrictSchema).optional(),
  request: z.array(RuleStrictSchema).optional(),
  response: z.array(RuleStrictSchema).optional(),
});
export type RuleSetStrict = z.infer<typeof RuleSetStrictSchema>;

export const ProfileRegexPutRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  rules: RuleSetSchema,
});
export type ProfileRegexPutRequest = z.infer<typeof ProfileRegexPutRequestSchema>;

export const ProfileRegexPutRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  rules: RuleSetStrictSchema,
});
export type ProfileRegexPutRequestStrict = z.infer<typeof ProfileRegexPutRequestStrictSchema>;

export const ProfileRegexResponseSchema = z.looseObject({
  revision: z.number().int(),
  rules: RuleSetSchema,
});
export type ProfileRegexResponse = z.infer<typeof ProfileRegexResponseSchema>;

export const ProfileResetRequestSchema = z.looseObject({
  keep_connections: z.boolean().nullable().optional(),
  keep_secrets: z.boolean().nullable().optional(),
});
export type ProfileResetRequest = z.infer<typeof ProfileResetRequestSchema>;

export const ProfileResetRequestStrictSchema = z.strictObject({
  keep_connections: z.boolean().nullable().optional(),
  keep_secrets: z.boolean().nullable().optional(),
});
export type ProfileResetRequestStrict = z.infer<typeof ProfileResetRequestStrictSchema>;

export const ProfileResetResponseSchema = z.looseObject({
  catalog_hash: z.string(),
  revision: z.number().int(),
  values: z.record(z.string(), z.unknown()),
});
export type ProfileResetResponse = z.infer<typeof ProfileResetResponseSchema>;

export const PromptBuildSchema = z.looseObject({
  build_ms: z.number(),
  context_limit: z.number().int().optional(),
  context_size: z.number().int(),
  instructions: z.number().int(),
  lore: z.number().int(),
  reason: z.string().optional(),
  rebuilt: z.boolean(),
});
export type PromptBuild = z.infer<typeof PromptBuildSchema>;

export const PromptBuildsSchema = z.looseObject({
  append_time: BuildTimingSchema,
  appends: z.number().int(),
  hint: BudgetHintSchema.nullable().optional(),
  reasons: z.array(BuildReasonCountSchema),
  rebuild_time: BuildTimingSchema,
  rebuilds: z.number().int(),
  since: z.number().int().optional(),
  turns: z.number().int(),
  turns_between: z.number().optional(),
});
export type PromptBuilds = z.infer<typeof PromptBuildsSchema>;

export const PromptCommandsRequestSchema = z.looseObject({
  text: z.string(),
});
export type PromptCommandsRequest = z.infer<typeof PromptCommandsRequestSchema>;

export const PromptCommandsRequestStrictSchema = z.strictObject({
  text: z.string(),
});
export type PromptCommandsRequestStrict = z.infer<typeof PromptCommandsRequestStrictSchema>;

export const PromptLoreActivationSchema = z.looseObject({
  appends: z.array(z.string()),
  baked: z.array(z.string()),
  budget: z.number().int(),
  deferred: z.array(z.string()),
  dropped: z.array(z.string()),
  transient: z.array(z.string()),
  used: z.number().int(),
  warnings: z.array(z.string()),
});
export type PromptLoreActivation = z.infer<typeof PromptLoreActivationSchema>;

export const PromptContextResponseSchema = z.looseObject({
  blocks: z.array(BlockSchema),
  budget: BudgetReportSchema.nullable().optional(),
  chat_id: z.string(),
  lore_activation: PromptLoreActivationSchema.nullable().optional(),
  main: z.array(BlockSchema),
  party_prompts: z.record(z.string(), PayloadSchema),
  prefix_hash: z.string(),
  previous_response_id: z.string(),
  prompt_cache_key: z.string(),
  rebuild_hint: BudgetHintSchema.nullable().optional(),
  token_estimate: z.number().int(),
  warnings: z.array(z.string()),
});
export type PromptContextResponse = z.infer<typeof PromptContextResponseSchema>;

export const PromptDisplayRequestSchema = z.looseObject({
  items: z.array(DisplayTextSchema),
});
export type PromptDisplayRequest = z.infer<typeof PromptDisplayRequestSchema>;

export const PromptDisplayRequestStrictSchema = z.strictObject({
  items: z.array(DisplayTextStrictSchema),
});
export type PromptDisplayRequestStrict = z.infer<typeof PromptDisplayRequestStrictSchema>;

export const PromptDisplayResponseSchema = z.looseObject({
  texts: z.array(z.string()),
});
export type PromptDisplayResponse = z.infer<typeof PromptDisplayResponseSchema>;

export const PromptPayloadRequestSchema = z.looseObject({
  conn_id: z.string().optional(),
  grouping: z.string().optional(),
  main: MainSchema.nullable().optional(),
  profile: z.string().optional(),
  scope_id: z.string().optional(),
  surface: z.string().optional(),
});
export type PromptPayloadRequest = z.infer<typeof PromptPayloadRequestSchema>;

export const PromptPayloadRequestStrictSchema = z.strictObject({
  conn_id: z.string().optional(),
  grouping: z.string().optional(),
  main: MainStrictSchema.nullable().optional(),
  profile: z.string().optional(),
  scope_id: z.string().optional(),
  surface: z.string().optional(),
});
export type PromptPayloadRequestStrict = z.infer<typeof PromptPayloadRequestStrictSchema>;

export const PromptPayloadResponseSchema = z.looseObject({
  blocks: z.array(BlockSchema),
  budget: BudgetReportSchema.nullable().optional(),
  cached: z.boolean(),
  chat_id: z.string(),
  context_size: z.number().int(),
  grouping: z.string(),
  lore_activation: PromptLoreActivationSchema.nullable().optional(),
  main: z.array(BlockSchema),
  main_key: z.string(),
  prefix_hash: z.string(),
  previous_response_id: z.string(),
  profile: z.string(),
  prompt_cache_key: z.string(),
  rebuild_turns: z.number().int(),
  rebuilt: z.boolean(),
  scope_id: z.string(),
  surface: z.string(),
  token_estimate: z.number().int(),
  total_tokens: z.number().int(),
  turns_since_rebuild: z.number().int(),
  warnings: z.array(z.string()),
});
export type PromptPayloadResponse = z.infer<typeof PromptPayloadResponseSchema>;

export const PromptTokensRequestSchema = z.looseObject({
  connection_id: z.string().optional(),
  texts: z.array(z.string()),
});
export type PromptTokensRequest = z.infer<typeof PromptTokensRequestSchema>;

export const PromptTokensRequestStrictSchema = z.strictObject({
  connection_id: z.string().optional(),
  texts: z.array(z.string()),
});
export type PromptTokensRequestStrict = z.infer<typeof PromptTokensRequestStrictSchema>;

export const PromptTokensResponseSchema = z.looseObject({
  counts: z.array(z.number().int()),
  encoding: z.string(),
});
export type PromptTokensResponse = z.infer<typeof PromptTokensResponseSchema>;

export const PromptbookEntrySchema = z.looseObject({
  created_at: z.number().int(),
  created_by: z.string(),
  display_name: z.string(),
  fingerprint: z.string(),
  id: z.string(),
  name: z.string(),
  note: z.string(),
  placement: z.string(),
  revision: z.number().int(),
  scope: z.array(z.string()),
  tags: z.array(z.string()),
  text: z.string(),
  updated_at: z.number().int(),
  version: z.string(),
});
export type PromptbookEntry = z.infer<typeof PromptbookEntrySchema>;

export const PromptbookEntriesResponseSchema = z.looseObject({
  entries: z.array(PromptbookEntrySchema),
  favorite_ids: z.array(z.string()).optional(),
});
export type PromptbookEntriesResponse = z.infer<typeof PromptbookEntriesResponseSchema>;

export const PromptbookEntryResponseSchema = z.looseObject({
  entry: PromptbookEntrySchema,
});
export type PromptbookEntryResponse = z.infer<typeof PromptbookEntryResponseSchema>;

export const PromptbookInputSchema = z.looseObject({
  created_by: z.string().optional(),
  name: z.string(),
  note: z.string().optional(),
  placement: z.string(),
  scope: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type PromptbookInput = z.infer<typeof PromptbookInputSchema>;

export const PromptbookInputStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  name: z.string(),
  note: z.string().optional(),
  placement: z.string(),
  scope: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type PromptbookInputStrict = z.infer<typeof PromptbookInputStrictSchema>;

export const PromptbookUpdateRequestSchema = z.looseObject({
  created_by: z.string().optional(),
  expected_revision: z.number().int(),
  name: z.string(),
  note: z.string().optional(),
  placement: z.string(),
  scope: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type PromptbookUpdateRequest = z.infer<typeof PromptbookUpdateRequestSchema>;

export const PromptbookUpdateRequestStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  expected_revision: z.number().int(),
  name: z.string(),
  note: z.string().optional(),
  placement: z.string(),
  scope: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type PromptbookUpdateRequestStrict = z.infer<typeof PromptbookUpdateRequestStrictSchema>;

export const ProviderInfoDTOSchema = z.looseObject({
  available: z.boolean().nullable().optional(),
  cached_input_cost_per_million: z.number().optional(),
  context_window: z.number().int().optional(),
  description: z.string().optional(),
  id: z.string(),
  input_cost_per_million: z.number().optional(),
  name: z.string().optional(),
  output_cost_per_million: z.number().optional(),
  prompt_cache: z.boolean().nullable().optional(),
});
export type ProviderInfoDTO = z.infer<typeof ProviderInfoDTOSchema>;

export const ProvidersResponseSchema = z.looseObject({
  providers: z.array(ProviderInfoDTOSchema),
});
export type ProvidersResponse = z.infer<typeof ProvidersResponseSchema>;

export const PublicLinkCreateRequestSchema = z.looseObject({
  expires_at: z.number().int().optional(),
  kind: z.string(),
  media_id: z.string(),
  owner_id: z.string(),
});
export type PublicLinkCreateRequest = z.infer<typeof PublicLinkCreateRequestSchema>;

export const PublicLinkCreateRequestStrictSchema = z.strictObject({
  expires_at: z.number().int().optional(),
  kind: z.string(),
  media_id: z.string(),
  owner_id: z.string(),
});
export type PublicLinkCreateRequestStrict = z.infer<typeof PublicLinkCreateRequestStrictSchema>;

export const PublicLinkResponseSchema = z.looseObject({
  created_at: z.number().int(),
  expires_at: z.number().int(),
  id: z.string(),
  kind: z.string(),
  media_id: z.string(),
  owner_id: z.string(),
});
export type PublicLinkResponse = z.infer<typeof PublicLinkResponseSchema>;

export const PublicLinkCreatedResponseSchema = z.looseObject({
  link: PublicLinkResponseSchema,
  path: z.string(),
});
export type PublicLinkCreatedResponse = z.infer<typeof PublicLinkCreatedResponseSchema>;

export const PublicLinksResponseSchema = z.looseObject({
  allowed: z.boolean(),
  links: z.array(PublicLinkResponseSchema),
});
export type PublicLinksResponse = z.infer<typeof PublicLinksResponseSchema>;

export const PutSecretRequestSchema = z.looseObject({
  account: z.string().optional(),
  value: z.string(),
});
export type PutSecretRequest = z.infer<typeof PutSecretRequestSchema>;

export const PutSecretRequestStrictSchema = z.strictObject({
  account: z.string().optional(),
  value: z.string(),
});
export type PutSecretRequestStrict = z.infer<typeof PutSecretRequestStrictSchema>;

export const QuickReplySchema = z.looseObject({
  category: z.string(),
  created_at: z.number().int(),
  created_by: z.string(),
  display_name: z.string(),
  id: z.string(),
  name: z.string(),
  position: z.number(),
  revision: z.number().int(),
  scope: z.array(z.string()),
  shortcut: z.string(),
  tags: z.array(z.string()),
  text: z.string(),
  updated_at: z.number().int(),
  version: z.string(),
});
export type QuickReply = z.infer<typeof QuickReplySchema>;

export const QuickRepliesResponseSchema = z.looseObject({
  entries: z.array(QuickReplySchema),
});
export type QuickRepliesResponse = z.infer<typeof QuickRepliesResponseSchema>;

export const QuickReplyReorderRequestSchema = z.looseObject({
  ids: z.array(z.string()),
});
export type QuickReplyReorderRequest = z.infer<typeof QuickReplyReorderRequestSchema>;

export const QuickReplyReorderRequestStrictSchema = z.strictObject({
  ids: z.array(z.string()),
});
export type QuickReplyReorderRequestStrict = z.infer<typeof QuickReplyReorderRequestStrictSchema>;

export const QuickReplyResponseSchema = z.looseObject({
  entry: QuickReplySchema,
});
export type QuickReplyResponse = z.infer<typeof QuickReplyResponseSchema>;

export const QuickReplyUpdateRequestSchema = z.looseObject({
  category: z.string().optional(),
  created_by: z.string().optional(),
  expected_revision: z.number().int(),
  name: z.string(),
  scope: z.array(z.string()).optional(),
  shortcut: z.string().optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type QuickReplyUpdateRequest = z.infer<typeof QuickReplyUpdateRequestSchema>;

export const QuickReplyUpdateRequestStrictSchema = z.strictObject({
  category: z.string().optional(),
  created_by: z.string().optional(),
  expected_revision: z.number().int(),
  name: z.string(),
  scope: z.array(z.string()).optional(),
  shortcut: z.string().optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type QuickReplyUpdateRequestStrict = z.infer<typeof QuickReplyUpdateRequestStrictSchema>;

export const QuickreplyInputSchema = z.looseObject({
  category: z.string().optional(),
  created_by: z.string().optional(),
  name: z.string(),
  scope: z.array(z.string()).optional(),
  shortcut: z.string().optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type QuickreplyInput = z.infer<typeof QuickreplyInputSchema>;

export const QuickreplyInputStrictSchema = z.strictObject({
  category: z.string().optional(),
  created_by: z.string().optional(),
  name: z.string(),
  scope: z.array(z.string()).optional(),
  shortcut: z.string().optional(),
  tags: z.array(z.string()).optional(),
  text: z.string(),
  version: z.string().optional(),
});
export type QuickreplyInputStrict = z.infer<typeof QuickreplyInputStrictSchema>;

export const RestoreStagedResponseSchema = z.looseObject({
  pending: PendingRestoreSchema,
  restart_required: z.boolean(),
});
export type RestoreStagedResponse = z.infer<typeof RestoreStagedResponseSchema>;

export const RevokeOtherSessionsResponseSchema = z.looseObject({
  revoked: z.number().int(),
});
export type RevokeOtherSessionsResponse = z.infer<typeof RevokeOtherSessionsResponseSchema>;

export const RevokeSessionResponseSchema = z.looseObject({
  revoked: SessionInfoSchema,
});
export type RevokeSessionResponse = z.infer<typeof RevokeSessionResponseSchema>;

export const RotateSigningKeyResponseSchema = z.looseObject({
  key: AdminSigningKeySchema,
});
export type RotateSigningKeyResponse = z.infer<typeof RotateSigningKeyResponseSchema>;

export const SecretDTOSchema = z.looseObject({
  account: z.string(),
  created_at: z.number().int(),
  name: z.string(),
  revision: z.number().int(),
  updated_at: z.number().int(),
});
export type SecretDTO = z.infer<typeof SecretDTOSchema>;

export const SecretResponseSchema = z.looseObject({
  secret: SecretDTOSchema,
});
export type SecretResponse = z.infer<typeof SecretResponseSchema>;

export const SecretsResponseSchema = z.looseObject({
  secrets: z.array(SecretDTOSchema),
});
export type SecretsResponse = z.infer<typeof SecretsResponseSchema>;

export const SeedsApplyResponseSchema = z.looseObject({
  applied: z.array(z.string()),
  catalog_hash: z.string(),
});
export type SeedsApplyResponse = z.infer<typeof SeedsApplyResponseSchema>;

export const SeedsReimportRequestSchema = z.looseObject({
  leaves: z.array(z.string()).optional(),
  units: z.array(z.string()).optional(),
});
export type SeedsReimportRequest = z.infer<typeof SeedsReimportRequestSchema>;

export const SeedsReimportRequestStrictSchema = z.strictObject({
  leaves: z.array(z.string()).optional(),
  units: z.array(z.string()).optional(),
});
export type SeedsReimportRequestStrict = z.infer<typeof SeedsReimportRequestStrictSchema>;

export const SeedsReimportResponseSchema = z.looseObject({
  applied: z.array(z.string()),
  catalog_hash: z.string(),
  revision: z.number().int(),
  values: z.record(z.string(), z.unknown()),
});
export type SeedsReimportResponse = z.infer<typeof SeedsReimportResponseSchema>;

export const SeedsSkipResponseSchema = z.looseObject({
  catalog_hash: z.string(),
  skipped: z.boolean(),
});
export type SeedsSkipResponse = z.infer<typeof SeedsSkipResponseSchema>;

export const SessionResponseSchema = z.looseObject({
  access_expires_at: z.number().int(),
  account: AccountSchema,
  refresh_expires_at: z.number().int(),
});
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

export const SetupRequestSchema = z.looseObject({
  password: z.string().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  setup_code: z.string().optional(),
  username: z.string(),
});
export type SetupRequest = z.infer<typeof SetupRequestSchema>;

export const SetupRequestStrictSchema = z.strictObject({
  password: z.string().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  setup_code: z.string().optional(),
  username: z.string(),
});
export type SetupRequestStrict = z.infer<typeof SetupRequestStrictSchema>;

export const ShareDraftRequestSchema = z.looseObject({
  compression_profile: z.string().optional(),
  cot: z.boolean().nullable().optional(),
  mcw: z.number().int(),
  mode: z.string().optional(),
  preset: z.string().optional(),
  shares: BudgetSharesSchema.optional(),
});
export type ShareDraftRequest = z.infer<typeof ShareDraftRequestSchema>;

export const ShareDraftRequestStrictSchema = z.strictObject({
  compression_profile: z.string().optional(),
  cot: z.boolean().nullable().optional(),
  mcw: z.number().int(),
  mode: z.string().optional(),
  preset: z.string().optional(),
  shares: BudgetSharesStrictSchema.optional(),
});
export type ShareDraftRequestStrict = z.infer<typeof ShareDraftRequestStrictSchema>;

export const ShareDraftResponseSchema = z.looseObject({
  mcw: z.number().int(),
  mode: z.string(),
  preset: z.string(),
  targets: BudgetTargetsSchema,
  warnings: z.array(z.string()).optional(),
});
export type ShareDraftResponse = z.infer<typeof ShareDraftResponseSchema>;

export const SharedExportRequestSchema = z.looseObject({
  format: z.string().optional(),
  id: z.string(),
  kind: z.string(),
  overwrite: z.boolean().optional(),
  root: z.string().optional(),
});
export type SharedExportRequest = z.infer<typeof SharedExportRequestSchema>;

export const SharedExportRequestStrictSchema = z.strictObject({
  format: z.string().optional(),
  id: z.string(),
  kind: z.string(),
  overwrite: z.boolean().optional(),
  root: z.string().optional(),
});
export type SharedExportRequestStrict = z.infer<typeof SharedExportRequestStrictSchema>;

export const SharedFileResponseSchema = z.looseObject({
  file: FileInfoSchema,
});
export type SharedFileResponse = z.infer<typeof SharedFileResponseSchema>;

export const SharedFilesResponseSchema = z.looseObject({
  files: z.array(FileInfoSchema),
});
export type SharedFilesResponse = z.infer<typeof SharedFilesResponseSchema>;

export const SignOutAccountResponseSchema = z.looseObject({
  revoked: z.number().int(),
});
export type SignOutAccountResponse = z.infer<typeof SignOutAccountResponseSchema>;

export const SillyTavernExistingSchema = z.looseObject({
  action: z.string(),
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  revision: z.number().int(),
});
export type SillyTavernExisting = z.infer<typeof SillyTavernExistingSchema>;

export const SillyTavernImportResponseSchema = z.looseObject({
  results: z.array(CatalogResultSchema),
  tally: TallySchema,
  unresolved: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type SillyTavernImportResponse = z.infer<typeof SillyTavernImportResponseSchema>;

export const SillyTavernSourceSchema = z.looseObject({
  format: z.string(),
  kind: z.string(),
  spec: z.string(),
});
export type SillyTavernSource = z.infer<typeof SillyTavernSourceSchema>;

export const SillyTavernPreviewResponseSchema = z.looseObject({
  canonical_name: z.string(),
  display_name: z.string(),
  existing: z.array(SillyTavernExistingSchema),
  lorebook: BundleItemSchema.nullable(),
  source: SillyTavernSourceSchema,
  universe: CardInputSchema.nullable(),
  unresolved: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type SillyTavernPreviewResponse = z.infer<typeof SillyTavernPreviewResponseSchema>;

export const StarredCreateRequestSchema = z.looseObject({
  book_scope: z.string(),
  character_id: z.string().optional(),
  comment: z.string(),
  enabled: z.boolean().nullable().optional(),
  entry_id: z.string(),
  id: z.string().optional(),
  lorebook_id: z.string(),
  position: z.number().int().nullable().optional(),
  text: z.string(),
  title: z.string(),
});
export type StarredCreateRequest = z.infer<typeof StarredCreateRequestSchema>;

export const StarredCreateRequestStrictSchema = z.strictObject({
  book_scope: z.string(),
  character_id: z.string().optional(),
  comment: z.string(),
  enabled: z.boolean().nullable().optional(),
  entry_id: z.string(),
  id: z.string().optional(),
  lorebook_id: z.string(),
  position: z.number().int().nullable().optional(),
  text: z.string(),
  title: z.string(),
});
export type StarredCreateRequestStrict = z.infer<typeof StarredCreateRequestStrictSchema>;

export const StarredDeleteRequestSchema = z.looseObject({
  expected_revision: z.number().int(),
  with_entry: z.boolean().optional(),
});
export type StarredDeleteRequest = z.infer<typeof StarredDeleteRequestSchema>;

export const StarredDeleteRequestStrictSchema = z.strictObject({
  expected_revision: z.number().int(),
  with_entry: z.boolean().optional(),
});
export type StarredDeleteRequestStrict = z.infer<typeof StarredDeleteRequestStrictSchema>;

export const StarredEntrySchema = z.looseObject({
  book_scope: z.string(),
  comment: z.string(),
  created_at: z.number().int(),
  enabled: z.boolean(),
  entry_id: z.string(),
  id: z.string(),
  lorebook_id: z.string(),
  missing: z.boolean(),
  position: z.number().int(),
  revision: z.number().int(),
  text: z.string(),
  title: z.string(),
  updated_at: z.number().int(),
});
export type StarredEntry = z.infer<typeof StarredEntrySchema>;

export const StarredListResponseSchema = z.looseObject({
  notes: z.array(StarredEntrySchema),
});
export type StarredListResponse = z.infer<typeof StarredListResponseSchema>;

export const StarredPatchRequestSchema = z.looseObject({
  comment: z.string().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  expected_revision: z.number().int(),
  position: z.number().int().nullable().optional(),
  text: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
});
export type StarredPatchRequest = z.infer<typeof StarredPatchRequestSchema>;

export const StarredPatchRequestStrictSchema = z.strictObject({
  comment: z.string().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  expected_revision: z.number().int(),
  position: z.number().int().nullable().optional(),
  text: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
});
export type StarredPatchRequestStrict = z.infer<typeof StarredPatchRequestStrictSchema>;

export const StarredReorderRequestSchema = z.looseObject({
  ids: z.array(z.string()),
});
export type StarredReorderRequest = z.infer<typeof StarredReorderRequestSchema>;

export const StarredReorderRequestStrictSchema = z.strictObject({
  ids: z.array(z.string()),
});
export type StarredReorderRequestStrict = z.infer<typeof StarredReorderRequestStrictSchema>;

export const StarredResponseSchema = z.looseObject({
  note: StarredEntrySchema,
});
export type StarredResponse = z.infer<typeof StarredResponseSchema>;

export const StepUpRequestSchema = z.looseObject({
  password: z.string(),
});
export type StepUpRequest = z.infer<typeof StepUpRequestSchema>;

export const StepUpRequestStrictSchema = z.strictObject({
  password: z.string(),
});
export type StepUpRequestStrict = z.infer<typeof StepUpRequestStrictSchema>;

export const StepUpResponseSchema = z.looseObject({
  step_up: z.boolean(),
});
export type StepUpResponse = z.infer<typeof StepUpResponseSchema>;

export const SyscontrolStatusSchema = z.looseObject({
  companion: CompanionStatusSchema,
  compression: CompressionStatusSchema,
  listen: z.string(),
  pending_restore: z.unknown().optional(),
  restart_reasons: z.array(z.string()),
  restart_required: z.boolean(),
  restore_error: z.string().optional(),
  started_at: z.number().int(),
  version: z.string(),
});
export type SyscontrolStatus = z.infer<typeof SyscontrolStatusSchema>;

export const SystemConfigPatchRequestSchema = z.looseObject({
  clear: z.array(z.string()).optional(),
  expected_revision: z.number().int(),
  patch: z.record(z.string(), z.unknown()).optional(),
});
export type SystemConfigPatchRequest = z.infer<typeof SystemConfigPatchRequestSchema>;

export const SystemConfigPatchRequestStrictSchema = z.strictObject({
  clear: z.array(z.string()).optional(),
  expected_revision: z.number().int(),
  patch: z.record(z.string(), z.unknown()).optional(),
});
export type SystemConfigPatchRequestStrict = z.infer<typeof SystemConfigPatchRequestStrictSchema>;

export const SystemConfigPatchResponseSchema = z.looseObject({
  restart_required: z.boolean(),
  revision: z.number().int(),
  values: z.record(z.string(), z.unknown()),
});
export type SystemConfigPatchResponse = z.infer<typeof SystemConfigPatchResponseSchema>;

export const SystemConfigResponseSchema = z.looseObject({
  revision: z.number().int(),
  values: z.record(z.string(), z.unknown()),
});
export type SystemConfigResponse = z.infer<typeof SystemConfigResponseSchema>;

export const TemplateEntrySchema = z.looseObject({
  name: z.string(),
  note: z.string().optional(),
});
export type TemplateEntry = z.infer<typeof TemplateEntrySchema>;

export const TemplateItemSchema = z.looseObject({
  characters: z.number().int().optional(),
  description: z.string().optional(),
  display_name: z.string(),
  edited: z.boolean().optional(),
  entries: z.array(TemplateEntrySchema).optional(),
  imported: z.boolean(),
  lore: z.number().int().optional(),
  name: z.string(),
  newer: z.boolean().optional(),
  persona: z.boolean().optional(),
  picture: z.boolean().optional(),
  scenarios: z.number().int().optional(),
});
export type TemplateItem = z.infer<typeof TemplateItemSchema>;

export const TemplatesImportRequestSchema = z.looseObject({
  characters: z.array(z.string()),
  lorebooks: z.array(z.string()),
  mode: z.string(),
  universes: z.array(z.string()),
});
export type TemplatesImportRequest = z.infer<typeof TemplatesImportRequestSchema>;

export const TemplatesImportRequestStrictSchema = z.strictObject({
  characters: z.array(z.string()),
  lorebooks: z.array(z.string()),
  mode: z.string(),
  universes: z.array(z.string()),
});
export type TemplatesImportRequestStrict = z.infer<typeof TemplatesImportRequestStrictSchema>;

export const TemplatesImportResponseSchema = z.looseObject({
  tally: TallySchema,
  unresolved: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type TemplatesImportResponse = z.infer<typeof TemplatesImportResponseSchema>;

export const TemplatesResponseSchema = z.looseObject({
  characters: z.array(TemplateItemSchema),
  choice_pending: z.boolean(),
  lorebooks: z.array(TemplateItemSchema),
  universes: z.array(TemplateItemSchema),
  warnings: z.array(z.string()),
});
export type TemplatesResponse = z.infer<typeof TemplatesResponseSchema>;

export const TestConnectionResponseSchema = z.looseObject({
  error: z.string().optional(),
  latency_ms: z.number().int(),
  note: z.string().optional(),
  ok: z.boolean(),
});
export type TestConnectionResponse = z.infer<typeof TestConnectionResponseSchema>;

export const TrackKeepRequestSchema = z.looseObject({
  categories: z.array(z.string()),
});
export type TrackKeepRequest = z.infer<typeof TrackKeepRequestSchema>;

export const TrackKeepRequestStrictSchema = z.strictObject({
  categories: z.array(z.string()),
});
export type TrackKeepRequestStrict = z.infer<typeof TrackKeepRequestStrictSchema>;

export const TrackPromptRequestSchema = z.looseObject({
  mood: z.string().optional(),
  words: z.string().optional(),
});
export type TrackPromptRequest = z.infer<typeof TrackPromptRequestSchema>;

export const TrackPromptRequestStrictSchema = z.strictObject({
  mood: z.string().optional(),
  words: z.string().optional(),
});
export type TrackPromptRequestStrict = z.infer<typeof TrackPromptRequestStrictSchema>;

export const TrackPromptResponseSchema = z.looseObject({
  prompt: z.string(),
});
export type TrackPromptResponse = z.infer<typeof TrackPromptResponseSchema>;

export const UIInfoSchema = z.looseObject({
  hidden: z.boolean(),
  id: z.string(),
  problem: z.string(),
  shipped: z.boolean(),
});
export type UIInfo = z.infer<typeof UIInfoSchema>;

export const UIStateDeleteNamespaceResponseSchema = z.looseObject({
  deleted: z.number().int(),
});
export type UIStateDeleteNamespaceResponse = z.infer<typeof UIStateDeleteNamespaceResponseSchema>;

export const UIStateEventResponseSchema = z.looseObject({
  created_at: z.number().int(),
  key: z.string(),
  namespace: z.string(),
  op: z.string(),
  revision: z.number().int(),
  scope: z.string(),
  seq: z.number().int(),
  ui: z.string(),
});
export type UIStateEventResponse = z.infer<typeof UIStateEventResponseSchema>;

export const UIStateLimitsSchema = z.looseObject({
  bytes_per_profile: z.number().int(),
  bytes_per_ui: z.number().int(),
  row_bytes: z.number().int(),
  rows_per_ui: z.number().int(),
});
export type UIStateLimits = z.infer<typeof UIStateLimitsSchema>;

export const UIStatePutRequestSchema = z.looseObject({
  overwrite: z.boolean().optional(),
  patch: z.unknown().optional(),
  revision: z.number().int(),
  schema_version: z.number().int().optional(),
  value: z.unknown().optional(),
});
export type UIStatePutRequest = z.infer<typeof UIStatePutRequestSchema>;

export const UIStatePutRequestStrictSchema = z.strictObject({
  overwrite: z.boolean().optional(),
  patch: z.unknown().optional(),
  revision: z.number().int(),
  schema_version: z.number().int().optional(),
  value: z.unknown().optional(),
});
export type UIStatePutRequestStrict = z.infer<typeof UIStatePutRequestStrictSchema>;

export const UIStateReadRequestSchema = z.looseObject({
  scopes: z.array(z.string()).optional(),
  select: z.record(z.string(), z.array(z.string())),
  ui: z.string(),
});
export type UIStateReadRequest = z.infer<typeof UIStateReadRequestSchema>;

export const UIStateReadRequestStrictSchema = z.strictObject({
  scopes: z.array(z.string()).optional(),
  select: z.record(z.string(), z.array(z.string())),
  ui: z.string(),
});
export type UIStateReadRequestStrict = z.infer<typeof UIStateReadRequestStrictSchema>;

export const UIStateRowSchema = z.looseObject({
  bytes: z.number().int(),
  key: z.string(),
  namespace: z.string(),
  revision: z.number().int(),
  schema_version: z.number().int(),
  scope: z.string(),
  updated_at: z.number().int(),
  value: z.unknown(),
});
export type UIStateRow = z.infer<typeof UIStateRowSchema>;

export const UIStateReadResponseSchema = z.looseObject({
  limits: UIStateLimitsSchema,
  rows: z.array(UIStateRowSchema),
  ui: z.string(),
});
export type UIStateReadResponse = z.infer<typeof UIStateReadResponseSchema>;

export const UIsResponseSchema = z.looseObject({
  chosen: z.string(),
  landing: z.string(),
  only_account: z.boolean(),
  start: z.string(),
  start_fixed: z.boolean(),
  uis: z.array(UIInfoSchema),
});
export type UIsResponse = z.infer<typeof UIsResponseSchema>;

export const UniverseCharactersAddRequestSchema = z.looseObject({
  keys: z.array(z.string()),
});
export type UniverseCharactersAddRequest = z.infer<typeof UniverseCharactersAddRequestSchema>;

export const UniverseCharactersAddRequestStrictSchema = z.strictObject({
  keys: z.array(z.string()),
});
export type UniverseCharactersAddRequestStrict = z.infer<typeof UniverseCharactersAddRequestStrictSchema>;

export const UniverseResponseSchema = z.looseObject({
  universe: CardSchema,
});
export type UniverseResponse = z.infer<typeof UniverseResponseSchema>;

export const UniverseUpdateRequestSchema = z.looseObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: CardDataSchema,
  expected_revision: z.number().int(),
  name: z.string(),
  renamed_scenarios: z.record(z.string(), z.string()).optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type UniverseUpdateRequest = z.infer<typeof UniverseUpdateRequestSchema>;

export const UniverseUpdateRequestStrictSchema = z.strictObject({
  created_by: z.string().optional(),
  created_date: z.string().optional(),
  data: CardDataStrictSchema,
  expected_revision: z.number().int(),
  name: z.string(),
  renamed_scenarios: z.record(z.string(), z.string()).optional(),
  tags: z.array(z.string()).optional(),
  version: z.string().optional(),
});
export type UniverseUpdateRequestStrict = z.infer<typeof UniverseUpdateRequestStrictSchema>;

export const UniversesResponseSchema = z.looseObject({
  favorite_ids: z.array(z.string()).optional(),
  universes: z.array(CardSchema),
});
export type UniversesResponse = z.infer<typeof UniversesResponseSchema>;

export const UpdateAccountRequestSchema = z.looseObject({
  active: z.boolean().nullable().optional(),
  clear_password: z.boolean().optional(),
  expected_revision: z.number().int(),
  is_admin: z.boolean().nullable().optional(),
  media_limit_bytes: z.number().int().nullable().optional(),
  password: z.string().nullable().optional(),
  username: z.string().nullable().optional(),
});
export type UpdateAccountRequest = z.infer<typeof UpdateAccountRequestSchema>;

export const UpdateAccountRequestStrictSchema = z.strictObject({
  active: z.boolean().nullable().optional(),
  clear_password: z.boolean().optional(),
  expected_revision: z.number().int(),
  is_admin: z.boolean().nullable().optional(),
  media_limit_bytes: z.number().int().nullable().optional(),
  password: z.string().nullable().optional(),
  username: z.string().nullable().optional(),
});
export type UpdateAccountRequestStrict = z.infer<typeof UpdateAccountRequestStrictSchema>;

export const UsageCallSchema = z.looseObject({
  audio_seconds: z.number().optional(),
  build: PromptBuildSchema.nullable().optional(),
  cache_key: z.string().optional(),
  cache_read_tokens: z.number().int(),
  cache_reported: z.boolean(),
  cache_write_tokens: z.number().int(),
  completion_tokens: z.number().int(),
  connection: z.string(),
  connection_id: z.string(),
  cost_usd: z.number().nullable().optional(),
  created_at: z.number().int(),
  details_expired: z.boolean().optional(),
  duration_ms: z.number().int(),
  error: z.string().optional(),
  est_completion_tokens: z.number().int(),
  est_cost_usd: z.number().nullable().optional(),
  est_prompt_tokens: z.number().int(),
  finish_reason: z.string().optional(),
  first_token_ms: z.number().int().optional(),
  id: z.string(),
  images: z.number().int().optional(),
  input_chars: z.number().int().optional(),
  job_id: z.string().optional(),
  members: z.number().int().optional(),
  model: z.string(),
  operation: z.string().optional(),
  prefix_hash: z.string().optional(),
  prompt_tokens: z.number().int(),
  purpose: z.string(),
  raw_usage: z.unknown().optional(),
  reasoning_tokens: z.number().int(),
  reported: z.boolean(),
  response_id: z.string().optional(),
  served_model: z.string().optional(),
  served_provider: z.string().optional(),
  stage: z.string().optional(),
  status: z.string(),
});
export type UsageCall = z.infer<typeof UsageCallSchema>;

export const UsageChatTotalsSchema = z.looseObject({
  chat_id: z.string(),
  name: z.string(),
  totals: UsageTotalsSchema,
});
export type UsageChatTotals = z.infer<typeof UsageChatTotalsSchema>;

export const UsageDetailSchema = z.looseObject({
  call: UsageCallSchema,
  request: z.unknown().optional(),
});
export type UsageDetail = z.infer<typeof UsageDetailSchema>;

export const UsageGroupSchema = z.looseObject({
  key: z.string(),
  totals: UsageTotalsSchema,
});
export type UsageGroup = z.infer<typeof UsageGroupSchema>;

export const UsageOverviewSchema = z.looseObject({
  builds: PromptBuildsSchema,
  by_model: z.array(UsageGroupSchema),
  by_purpose: z.array(UsageGroupSchema),
  calls: z.array(UsageCallSchema),
  totals: UsageTotalsSchema,
});
export type UsageOverview = z.infer<typeof UsageOverviewSchema>;

export const UsageSummaryResponseSchema = z.looseObject({
  chats: z.array(UsageChatTotalsSchema),
  other: UsageTotalsSchema,
  totals: UsageTotalsSchema,
});
export type UsageSummaryResponse = z.infer<typeof UsageSummaryResponseSchema>;

export const VectorStatusSchema = z.looseObject({
  allowed: z.boolean(),
  ready: z.boolean(),
  reason: z.string().optional(),
  source: z.string(),
});
export type VectorStatus = z.infer<typeof VectorStatusSchema>;

export const VoiceDTOSchema = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
});
export type VoiceDTO = z.infer<typeof VoiceDTOSchema>;

export const VoicesResponseSchema = z.looseObject({
  voices: z.array(VoiceDTOSchema),
});
export type VoicesResponse = z.infer<typeof VoicesResponseSchema>;
