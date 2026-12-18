// Pinia stores layer: the only state surface components/views consume. Pure
// helpers and view-model types are re-exported here for UI typing/tests.

export { useSessionStore } from './session';
export { useHealthStore } from './health';
export { useUiStateStore } from './uiState';
export type { RailSide } from './uiState';
export { useTourStore } from './tour';
export { useChatsStore } from './chats';
export { useChatStore } from './chat';
export type {
  ComposerPhase,
  JobErrorNotice,
  PartyPutInput,
  StarredPatchInput,
  TurnRef,
} from './chat';
export { useJobsStore } from './jobs';
export type { CancelableJob } from './jobs';
export { useCollectionsStore } from './collections';
export type {
  BulkProgress,
  CollectionAdapter,
  CollectionUpdateInput,
} from './collections';
export { useSettingsStore } from './settings';
export type {
  AccountQuery,
  ApiPatchInput,
  ConnectionPatchInput,
  SharedScope,
  SystemConfigPatchInput,
} from './settings';
export { useLorebookStore } from './lorebook';
export type { LorebookEntryUpdateInput } from './lorebook';
export { useChatLorebooksStore } from './chatLorebooks';
export type {
  ChatLorebookEntryCreateInput,
  ChatLorebookEntryUpdateInput,
  ChatLorebookUpdateInput,
} from './chatLorebooks';
export { chatBookKey } from '@/sync';
export type {
  LorebookBulkAction,
  LorebookBulkFailure,
  LorebookBulkProgress,
  LorebookBulkResult,
  LorebookEntry,
} from './lorebook-core';
export { useGuidedStore } from './guided';
export type {
  GuidedGenerateOptions,
  GuidedHostBinding,
  GuidedPreviewState,
} from './guided';
export { useMediaStore } from './media';
export type {
  GalleryAsset,
  GalleryAssetPatch,
  GalleryGenerateParams,
  GalleryKind,
  GalleryRawUploadRequest,
  GalleryState,
  GalleryUploadRequest,
  ImageDraftPatch,
  ImageInspectorState,
  ImageMetadataPatch,
  ImageMoveNeighbors,
  LightboxState,
} from './media';
export { useExtensionsStore } from './extensions';
export type {
  ExtensionDefinitionView,
  ExtensionNamespaceDef,
  ExtensionNamespaceView,
  ExtensionRecord,
  ExtensionRecordGroup,
  ExtensionsViewerMode,
  ExtensionsViewerState,
} from './extensions';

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

export {
  COMPOSER_REASONS,
  allLiveStages,
  canContinueTail,
  canGenerateReply,
  clampGreetingIndex,
  classifyPendingSendOutbox,
  chatSettingValue,
  computeTailState,
  deriveComposerBusy,
  deriveComposerState,
  evaluateDraftAfterSend,
  greetingVariants,
  isTextJobKind,
  normalizeChatActionError,
  parseGroupedPartyText,
  projectTurns,
  searchQueryParams,
  stepGreetingIndex,
  stepVariantIndex,
  variantsForRow,
  buildContinuePayload,
  buildGenerateReplyPayload,
  buildPartyPayload,
  buildRegeneratePartyPayload,
  buildRegeneratePayload,
  buildRegeneratePrimaryPayload,
  buildRegenerateTurnPayload,
  buildSendPayload,
  regenerateCounts,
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
  VariantGroup,
} from './chat-core';

export {
  COMPLETED_CAP,
  DOCK_CAP,
  TOAST_CANCELLED_MS,
  TOAST_DONE_MS,
  dockWorstStatus,
  groupNotifications,
  isTerminalJob,
  isJobState,
  jobCategory,
  jobLocation,
  selectActiveJobs,
  selectCompletedJobs,
  selectDockJobs,
  selectQueuedJobs,
  shouldToast,
  toastDurationMs,
} from './jobs-core';
export type {
  DockWorstStatus,
  JobCategory,
  JobKind,
  JobLocation,
  NotificationFilter,
} from './jobs-core';

export {
  COLLECTION_KINDS,
  MAX_BULK,
  asEntity,
  diffPatch,
  filterEntities,
  stripReadonly,
  writableFields,
} from './collections-core';
export type {
  BulkFailure,
  BulkRunResult,
  CollectionDraft,
  CollectionEntity,
  CollectionKind,
  CollectionSort,
  CollectionWorkspaceState,
  DirtyDraftSummary,
} from './collections-core';

export {
  artifactDataAsJson,
  clearAcceptedMarkers,
  freezeGuidedBody,
  guidedHostSnapshot,
  guidedKindForHost,
  guidedRequestReducer,
  isGuidedHostStale,
  latestArtifact,
  mergeAcceptedArtifacts,
  summarizeGuidedHostContext,
} from './guided-core';
export type {
  GuidedArtifact,
  GuidedGreetingMode,
  GuidedHostContext,
  GuidedMergeResult,
  GuidedRequest,
  GuidedRequestStatus,
  GuidedScopeKind,
} from './guided-core';

export {
  DEFAULT_LAYOUT,
  DEFAULT_PREFS,
  PREF_KEYS,
  UI_NAMESPACE_NAMES,
  editorStateKey,
  mergeLayout,
  mergePrefs,
  surfaceStateKey,
  uiAddressKey,
  windowRecordKey,
} from './uistate-core';
export type {
  DebugPrefs,
  HistoryFilters,
  LayoutState,
  PrefKey,
  PrefsState,
  WindowRecord,
} from './uistate-core';

export {
  missingEntryIds,
  removeLorebookEntries,
  removeLorebookEntry,
  reorderEntryIdsForMove,
  replaceLorebookEntry,
  sortLorebookEntries,
  uniqueIds,
  upsertLorebookEntry,
} from './lorebook-core';

export {
  CANONICAL_DISPLAY_PREFIX_ERROR,
  CANONICAL_NAME_HELP,
  canonicalCodeOf,
  canonicalDisplayError,
  dateCodeForIsoDate,
  dateCodeToIsoDate,
  hasCanonicalPrefix,
  isoDateFromCanonicalName,
  isoDateFromDate,
  isValidIsoDate,
  localDateFromIsoDate,
  normalizeCanonicalDraftValue,
  stripCanonicalPrefix,
  todayIsoDate,
} from './canonical-name';
export type { CanonicalDraftOptions } from './canonical-name';

export {
  API_SECTION_CONFIG_KEYS,
  CONNECTION_ROLE_KEYS,
  buildAccountUpdateRequest,
  buildProfileConfigPatch,
  buildRolesConfigPatch,
  buildSectionPatchRequest,
  connectionRolesFromValues,
  normalizeRuleSet,
  provenanceByPath,
  toRulePayload,
  toRuleSetPayload,
} from './settings-core';
export type {
  ApiSectionName,
  CompressionSettingsValues,
  ConnectionRoleKey,
  ConnectionRoles,
  GenerationSettingsValues,
  ImageSettingsValues,
  ProfileSectionKey,
  ProfileSectionSettings,
  ProvenanceEntry,
  ProvenanceMap,
  RegexRuleSet,
  RegexSection,
  ScrollSettingsValues,
} from './settings-core';

export { normalizeExtensionDefinitions } from './extensions';
export { toUiError } from './helpers';
