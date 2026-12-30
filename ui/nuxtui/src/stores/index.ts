// Pinia stores layer: the only state surface components/views consume. Pure
// helpers and view-model types are re-exported here for UI typing/tests.

export { useSessionStore } from './session';
export { useLogoutStore } from './logout';
export { useHealthStore } from './health';
export { useReadingStore } from './reading';
export { useUiStateStore } from './uiState';
export { useChatsStore } from './chats';
export { useUnsentDraftsStore } from './unsentDrafts';
export { useChatStore } from './chat';
export { usePartyRunStore } from './partyRun';
export type { PartyRunView } from './partyRun';
export { useSpeechStore } from './speech';
export { useAutoReadStore } from './autoRead';
export { useVectorsStore } from './vectors';
export { useMessageDraftStore } from './messageDraft';
export { useTokenCountsStore } from './tokenCounts';
export type { TokenCountResult } from './tokenCounts';
export type { SpeechState } from './speech';
export { useSoundStore } from './sound';
export { useMusicStore } from './music';
export type { MusicStatus } from './music';
export { useTrackMakerStore } from './trackMaker';
export type { MadeTrack, TrackOwner, TrackPrompt } from './trackMaker';
export { useBrowserVoicesStore } from './browserVoices';
export type { VoiceOwner } from './browserVoices';
export type { ComposerPhase, CompressedTextView, JobErrorNotice, MediaErrorOp, TurnRef } from './chat';
export { newNote, useChatLoreStore } from './chatLore';
export type { ChatNote } from './chatLore';
export { useProblemReportStore } from './problemReport';
export { useMediaStore } from './media';
export type { MediaDialogTarget } from './media';
export { useChatRowUiStore, COPY_FEEDBACK_MS } from './chatRowUi';
export type {
  ActiveRowConfirm,
  FocusContext,
  PruneScope,
  RowConfirmKind,
  RowConfirmState,
  RowEditState,
  RowUiState,
  StageUiState,
  TurnUiState,
} from './chatRowUi';
export {
  CHAT_PANELS_ROW_KEY,
  PANEL_DEFAULT_WIDTH,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  PANEL_WIDTH_DEBOUNCE_MS,
  mergeChatPanels,
  useChatWorkspaceStore,
} from './chatWorkspace';
export type { ChatPanelSide, ChatPanelsState, FloatingPanel, PanelLayout } from './chatWorkspace';
export { CHAT_CONNECTION_ROLE, useSettingsStore } from './settings';
export { useAccountStore } from './account';
export { useInstalledUisStore } from './installedUis';
export { useAdminStore } from './admin';
export type {
  AdminSystemConfigSnapshot,
  AuditQuery,
  CompanionControlAction,
} from './admin';
export { useSharedStore } from './shared';
export { previewStorage } from './storagePreview';
export { previewCompression, useManualCompression } from './compressPreview';
export type { CompressPreviewResult } from './compressPreview';
export { useCompressionStore } from './compression';
export type { CompressionCounters } from './compression';
export type { SharedScope } from './shared';
export { useConnectionsStore } from './connections';
export type {
  ConnectionFiltersState,
  ConnectionSelection,
  ConnectionsFilters,
} from './connections';

// Pure cores: role defaults, profile form model, connections drafts.
export {
  CONNECTION_ROLE_KEYS,
  EDITABLE_ROLE_KINDS,
  PARTY_PAIR_COMBINED_LABEL,
  PARTY_ROLE_PAIR_MESSAGE,
  ROLE_DEFAULT_DEFS,
  ROLE_KINDS,
  UNIVERSE_REACTION_KIND,
  UNIVERSE_REACTION_ROLE,
  assignedRoleLabels,
  connectionDefaultLabels,
  connectionRoleFit,
  overlayDraftOnEffective,
  readRoleConnectionId,
  resolveRoleDefault,
  roleConnectionOptions,
  validateRoleValues,
} from './settings-core';
export type {
  ConnectionRoleKey,
  EditableRoleKind,
  ResolveRoleDefaultInput,
  RoleConnectionOption,
  RoleDefaultDef,
  RoleDefaultResolution,
  RoleDefaultSource,
  RoleDefaultState,
  RoleKind,
  UniverseReactionRoleDef,
} from './settings-core';
export {
  BUDGET_SHARE_PATHS,
  BUDGET_SHARES_SUM_MESSAGE,
  COMPRESSION_ENGINE_IDS,
  COMPRESSION_LLM_CONNECTION_PATH,
  COMPRESSION_PROFILE_OPTIONS,
  browserEngineEnabled,
  compressionEnginesError,
  parseCompressionEngines,
  EFFECTIVE_SUMMARY_MAX_LENGTH,
  FINAL_ROLE_OPTIONS,
  IMAGE_FOCUS_OPTIONS,
  PROFILE_CONFIG_DRAFT_KIND,
  GUIDED_OVERRIDE_KINDS,
  GUIDED_OVERRIDE_LABELS,
  PROFILE_FIELD_DEFS,
  PROFILE_FORM_TABS,
  SCROLL_BUDGET_MODE_OPTIONS,
  SCROLL_BUDGET_PRESET_OPTIONS,
  SCROLL_CACHE_BILLING_MODE_OPTIONS,
  SCROLL_CACHE_MODE_OPTIONS,
  SPEECH_READ_OPTIONS,
  SCROLL_TURN_GROUPING_OPTIONS,
  buildProfileTabPatch,
  formatEffectiveSummary,
  isLeafStored,
  normalizeAdvancedProfileJson,
  profileDraftFromConflictCurrent,
  profileFieldDefs,
  validateLeafValue,
  profileProspectiveValues,
  profileSnapshotFromCurrent,
  profileTabDraftFromValues,
  provenanceByPath,
  removeDraftLeaf,
  seedStatusForPath,
  setDraftLeaf,
  validateProfileTab,
} from './profile-config-core';
export type {
  AdvancedProfileJsonResult,
  CompressionEngineEntry,
  CompressionEngineId,
  ProfileConflictDraft,
  ProfileFieldControl,
  ProfileFieldDef,
  ProfileFieldOption,
  ProfileFormTab,
  ProfileSnapshot,
  ProfileTabValidationInput,
} from './profile-config-core';
export {
  DEFAULT_CONTEXT_SIZE,
  API_PROTOCOLS,
  onlyPictures,
  onlyChats,
  onPlan,
  AUTH_MODES,
  CONNECTION_ENTITY_KINDS,
  CONNECTION_NEW_ENTITY_IDS,
  CONNECTION_SCROLL_CACHE_BILLING_MODES,
  CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES,
  CONNECTION_TYPES,
  connectionTypeWord,
  ENDPOINT_MODES,
  apiDisplayName,
  apiDraftFromEntity,
  apiDraftToInput,
  apiDraftToPatch,
  apiEndpointSummary,
  buildApiCreateBody,
  buildApiUpdateBody,
  buildConnectionCreateBody,
  buildConnectionUpdateBody,
  buildSecretPutBody,
  connectionDraftFromEntity,
  connectionDraftToInput,
  connectionDraftToPatch,
  connectionNewEntityId,
  connectionOptionLabel,
  connectionScrollCacheValue,
  connectionSummary,
  describeConnectionTest,
  draftValueFromServer,
  effectiveConcurrency,
  emptyApiDraft,
  emptyConnectionDraft,
  emptySecretDraft,
  filterApis,
  filterConnections,
  filterSecrets,
  groupConnectionsByCache,
  promptCacheKey,
  secretDraftFromEntity,
  secretDraftToPatch,
  setConnectionScrollCacheValue,
  validateApiDraft,
  validateConnectionDraft,
  validateSecretDraft,
} from './connections-core';
export {
  API_PROVIDERS,
  apiAddressType,
  apiProtocolLabel,
  apiProvider,
  apiProviderAddress,
  apiProviderAuth,
  applyApiProvider,
  atProviderAddress,
  clientAddress,
  clientAddressPort,
  hasOwnApiAddress,
  providerFor,
  withClientAddressPort,
} from './api-providers';
export type { ApiAddressType, ApiProvider, ApiProviderGroup } from './api-providers';
export type {
  ApiDraftValidationOptions,
  ApiDraftValue,
  ApiFilterOptions,
  ApiProtocol,
  AuthMode,
  CacheGroup,
  ConnectionDraftUnion,
  ConnectionDraftValidationOptions,
  ConnectionDraftValue,
  ConnectionEntityKind,
  ConnectionFilterOptions,
  ConnectionScrollCacheBillingMode,
  ConnectionScrollCacheKeepaliveMode,
  ConnectionLabelLike,
  ConnectionSummaryLike,
  ConnectionType,
  EffectiveConcurrency,
  EndpointMode,
  ScrollCacheModeKey,
  SecretDraftValidationOptions,
  SecretDraftValue,
  SecretFilterOptions,
} from './connections-core';
export { COLLECTION_KINDS, useCollectionsStore } from './collections';
export type { CollectionKind } from './collections';
export { DEFAULT_DRAFT_CHANNEL, draftKey, useDraftsStore } from './drafts';
export type {
  DraftAuto,
  DraftConflict,
  DraftEcho,
  DraftOpenInput,
  DraftSaveReason,
  DraftSaveResult,
  DraftState,
  PendingGuardState,
} from './drafts';
export { useAvatarsStore } from './avatars';
export { useStarterStore } from './starter';
export { useRetiredTagGroups } from './tag-selection';
export { LIBRARY_VIEW_KINDS, sortEntryRecords, useLibraryStore } from './library';
export type {
  LibraryConflict,
  LibrarySort,
  LibraryViewKind,
  LibraryViewState,
} from './library';
export { useJobsStore } from './jobs';
export type { CancelableJob } from './jobs';
export { useGuidedStore } from './guided';
export type { GuidedRequest, GuidedRequestResult } from './guided';
export { useDocumentLoreStore } from './documentLore';
export {
  GUIDED_CONNECTION_ROLE,
  GUIDED_GREETING_KIND,
  GUIDED_PREVIEW_DEBOUNCE_MS,
  applyGuidedMerges,
  buildGuidedHostContext,
  buildGuidedPayload,
  characterValueFromSheet,
  computeGuidedAcceptBlockReason,
  computeGuidedFinishBlockReason,
  computeGuidedGenerateBlockReason,
  computeGuidedMergeIssues,
  computeGuidedRetryBlockReason,
  guidedConnectionOptions,
  guidedConnectionWarning,
  guidedGreetingScenarioOptions,
  guidedHostDraftKey,
  guidedInvalidReasonLabel,
  guidedKindAppliesToHost,
  guidedNextKinds,
  guidedPreviewFits,
  guidedReachableKinds,
  guidedRequestStateColor,
  guidedRequestStateLabel,
  guidedRetryCountdownLabel,
  guidedScopeForKind,
  guidedScopeLabel,
  guidedShortenHint,
  guidedStartKind,
  guidedTruncationCauseLabel,
  isGuidedHostStale,
  mergeCharacterIntoSheet,
  mergeGreetingsIntoUniverse,
  mergeScenarioIntoUniverse,
  mergeUniverseShell,
  parseGuidedArtifactDraft,
  parseGuidedFitError,
  parseGuidedInvalidDetails,
  resolveGuidedHostState,
  snapshotGuidedHost,
  universeValueFromCard,
  validateSchemaOverrideText,
} from './guided-helpers';
export type {
  CharacterDraftValue,
  GuidedAcceptedArtifact,
  GuidedBlockReason,
  GuidedContextStepInput,
  GuidedFieldError,
  GuidedFinishGateInput,
  GuidedFitError,
  GuidedGenerateGateInput,
  GuidedHostBinding,
  GuidedLanding,
  GuidedHostKind,
  GuidedHostSnapshot,
  GuidedHostState,
  GuidedHostValue,
  GuidedInvalidDetails,
  GuidedInvalidReason,
  GuidedMergeIssue,
  GuidedRequestPayload,
  GuidedRequestState,
  GuidedStepInput,
  UniverseDraftValue,
} from './guided-helpers';

// Shared view-model/result types + wire aliases.
export * from './types';

// Pure rules/constants useful to UI components and tests.
export {
  OFFLINE_BLOCK_MS,
  SEND_BLOCK_REASONS,
  chatSendBlockReason,
  computeSendBlockReason,
  isOfflineBlocked,
} from './health-core';
export { isTextJobKind } from '@/shared/jobs';

export {
  COMPLETED_CAP,
  TOAST_CANCELLED_MS,
  TOAST_DONE_MS,
  activityOwnership,
  isActiveAction,
  isTerminalJob,
  jobActivityOpenTarget,
  jobCategory,
  queuedActionKind,
  selectActiveActivity,
  selectActiveJobs,
  selectCompletedJobs,
  selectQueuedActions,
  shouldToastTerminal,
  toastDurationMs,
} from './jobs-core';
export type {
  ActivityActionItem,
  ActivityActiveItem,
  ActivityJobItem,
  ActivityOwnership,
  ActivityOwnershipContext,
  ActivityTargetInput,
  ChatActionsRecordLike,
  JobActivityOpenTarget,
  JobActivityTargetContext,
  JobCategory,
  QueuedActionRow,
  TerminalToastContext,
} from './jobs-core';

export {
  COMPOSER_REASONS,
  allLiveStages,
  canContinueTail,
  canGenerateReply,
  canGenerateReplyTurn,
  canRegenerateParty,
  canRegeneratePrimary,
  canRegenerateTurn,
  clampGreetingIndex,
  classifyPendingSendOutbox,
  chatSettingValue,
  computeTailState,
  deriveComposerBusy,
  deriveComposerState,
  evaluateDraftAfterSend,
  greetingVariants,
  isGreetingBoundary,
  isTextOperation,
  normalizeChatActionError,
  parseGroupedPartyText,
  projectTurns,
  searchQueryParams,
  rowVariants,
  stepVariantIndex,
  buildContinuePayload,
  buildGenerateReplyPayload,
  buildPartyPayload,
  buildRegeneratePartyPayload,
  buildRegeneratePayload,
  buildRegeneratePrimaryPayload,
  buildRegenerateTurnPayload,
  buildSendPayload,
} from './chat-core';
export type {
  ComposerBusy,
  ComposerSendState,
  ComposerState,
  ConnectionValidity,
  DraftOutcomeDecision,
  GroupedPartySection,
  LiveStageVM,
  PendingSendOutcome,
  Phase,
  RegeneratePayloadOptions,
  RegenerateStageSpec,
  RowOrigin,
  RowRole,
  RowVariants,
  SendOutcomeKind,
  StageKind,
  TailState,
  TurnAnchor,
  TurnVM,
} from './chat-core';

export {
  DEFAULT_PREFS,
  PREF_KEYS,
  UI_NAMESPACE_NAMES,
  makeUiKey,
  mergePrefs,
  uiAddressKey,
  windowRecordKey,
} from './uistate-core';
export type {
  HistoryFilters,
  PrefKey,
  PrefsState,
  WindowRecord,
} from './uistate-core';
export type { ThemePreference } from '@/shared/theme';

export {
  formatUiErrorMeta,
  isWorkerLivenessError,
  resolveWorkerBootError,
  toUiError,
} from './helpers';
export type { UiErrorMeta, UiErrorMetaInput, WorkerBootErrorSource } from './helpers';

export {
  budgetSplit,
  calculatedBudgetValue,
  compressedWanted,
  cotWanted,
  percentShares,
  sharesWith,
} from './scroll-budget-core';
export type { BudgetSplit, SavedShare } from './scroll-budget-core';

export type { LiveDoc } from '@/sync';
export { filterChatList, scenarioLabel, sortChatList, unreadableLabel, whoKey } from './chat-list-core';
export type { ChatListItem, ChatSort } from './chat-list-core';
