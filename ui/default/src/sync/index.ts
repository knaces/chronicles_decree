export { sync } from './facade';
export type {
  SyncFacade,
  ChatActionOptions,
  GuidedCardPayload,
  MediaUploadRequest,
  MediaRawUploadRequest,
  EntityMediaKind,
  SillyTavernImportOptions,
} from './facade';

export {
  deriveTurns,
  isTurnBoundary,
  isTailRow,
  sortRows,
} from './turns';
export type { DerivedTurn, TurnRowLike } from './turns';

export {
  applyMergePatch,
  composeMergePatches,
  isPlainJsonObject,
  isUiStateConflictError,
  isUiStateTooLargeError,
} from './ui-state';
export type { UiStateAddress, UiStateWriteResult } from './ui-state';

export { isSharedWorkerSupported } from './worker-client';
export {
  ApiError,
  ContractError,
  isStepUpRequired,
  refreshSession,
} from './transport';
export type {
  ApiErrorShape,
  ContractErrorShape,
  RpcErrorShape,
  ActionRouteId,
} from './transport';
export type {
  SyncStatus,
  SyncState,
  RpcRequest,
  RpcResponse,
  StatusPushMessage,
} from './worker-rpc';
export {
  RECORD_KINDS,
  SINGLETON_RECORD_ID,
  chatBookKey,
  chatEntryRecordId,
  chatEntryScopePrefix,
  chatScopeOfRecordId,
  chatScopePrefix,
  listScopedRecordDocs,
  removeScopedRecords,
  replaceScopedRecords,
} from './records';
export type { RecordKind, KnownRecordKind } from './records';
export { UI_NAMESPACES, UI_OWNER_ID } from '../contracts/uistate';
export type {
  ChatDoc,
  RowDoc,
  ImageDoc,
  JobDoc,
  LiveDoc,
  DraftDoc,
  UiStateDoc,
  RecordDoc,
  ExtensionDoc,
  LiveStageDoc,
  LiveArtifactDoc,
  GuidedArtifactRow,
  StageState,
} from './db';
export type { ActionSubmitResult } from './rpc-methods';
export type { OutboxRow } from './outbox';
export type { EmptyResponse } from '../contracts/common';
export type {
  ChatStateResponse as ChatState,
  ChatStateResponse,
  Chat,
  ChatRow,
  ChatImageResponse,
  ChatImagesResponse,
  ChatRowsResponse,
  ChatSettings,
  ChatListResponse,
  ChatExtensionsResponse,
  JobResponse,
  ActionResponse,
  ActionOwner,
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
  Party,
  StarredListResponse,
  StarredNote,
  CommandsResult,
  Card,
  Sheet,
  Book,
  EntryRecord,
  PromptbookEntry,
  QuickReply,
  ConnectionDTO,
  APIDTO,
  SecretDTO,
  Backup,
  BackupDetailResponse,
  FileInfo,
  JSONBundle,
  BundleImportResponse,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  GuidedCatalogResponse,
  GuidedPreviewResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexResponse,
  DefaultsResponse,
  TemplatesResponse,
  SystemConfigResponse,
  SyscontrolStatus,
  UIStateRow,
  UIStateReadResponse,
} from '../contracts/wire.generated';
