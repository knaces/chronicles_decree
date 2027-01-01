import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import { useObservable } from '@vueuse/rxjs';
import { BehaviorSubject, of, switchMap, startWith, map } from 'rxjs';
import { sync } from '@/sync';
import type { ActionSubmitResult, OutboxRow } from '@/sync';
import type {
  ChatDoc,
  DraftDoc,
  ExtensionDoc,
  ImageDoc,
  JobDoc,
  LiveDoc,
  RecordDoc,
  RowDoc,
} from '@/sync';
import type { JsonObject } from '../contracts/common';
import { CHAT_PICTURES } from '@/shared/pictures';
import { routePath } from '../contracts/endpoints';
import type {
  AttemptErrorResponse,
  CacheIntentRequestStrict,
  Chat,
  ChatBranchRequestStrict,
  ChatImageAnchorRequestStrict,
  ChatImageMoveRequestStrict,
  ChatImageUpdateRequestStrict,
  ChatRowDeleteRangeRequestStrict,
  ChatRowDeleteRequestStrict,
  ChatExpressionsResponse,
  ChatRowEditRequestStrict,
  ChatRowMoveRequestStrict,
  ChatSearchHit,
  ChatSettings,
  ChatSettingsPatchRequestStrict,
  CommandsResult,
  ExtensionLayoutView,
  ExtensionOwnerView,
  ExtensionPictureView,
  ExtensionRecordView,
  Party,
  PartyPutRequestStrict,
  PromptContextResponse,
  PromptPayloadRequestStrict,
  PromptPayloadResponse,
  ChatRowCompressedResponse,
} from '../contracts/wire.generated';
import {
  buildContinuePayload,
  buildGenerateReplyPayload,
  buildPartyPayload,
  buildRegeneratePartyPayload,
  buildRegeneratePrimaryPayload,
  buildRegenerateTurnPayload,
  buildSendPayload,
  COMPOSER_REASONS,
  canGenerateVariant,
  canRewriteReply,
  buildRewriteReplyPayload,
  canContinueTail,
  canGenerateReply as canGenerateReplyTail,
  chatSettingValue,
  clampGreetingIndex,
  classifyPendingSendOutbox,
  computeTailState,
  deriveComposerBusy,
  deriveComposerState,
  evaluateDraftAfterSend,
  greetingVariants,
  isGreetingBoundary,
  isPendingTextAction,
  isUnacceptedFailedSend,
  isTextJobKind,
  normalizeChatActionError,
  partyActivity as derivePartyActivity,
  projectTurns,
  withoutOrphanedImages,
  searchQueryParams,
  rowVariants,
  stepVariantIndex,
  unsettledSendText,
} from './chat-core';
import { isSideJobKind, jobKindFor } from '@/shared/jobs';
import { isPartyChat as isPartyChatType } from '@/shared/party-run';
import { isTerminalJob } from './jobs-core';
import type {
  ComposerBusy,
  ComposerSendState,
  ComposerState,
  ConnectionValidity,
  ImageRow,
  Row,
  TailState,
  TurnAnchor,
  TurnVM,
} from './chat-core';
import { jsonEqual, toUiError } from './helpers';
import { prefixedId } from '@/shared/ids';
import {
  INTERACTION_WINDOW_MS,
  PRESENCE_REPORT_THROTTLE_MS,
  evaluatePresenceGate,
  getPresenceWindowId,
  isActivePresenceInteraction,
  presenceClearPayload,
} from '@/shared/presence-gate';
import { INACTIVE_AFTER_MS, pageVisible } from '@/shared/page-visibility';
import type { PresenceInteractionKind } from '@/shared/presence-gate';
import { useChatsStore } from './chats';
import { useHealthStore } from './health';
import { conflictFromUi, runStoreMutation } from './mutation';
import { createLatestRequest } from './resource';
import { useSessionStore } from './session';
import { useUiStateStore } from './uiState';
import { UI_NAMESPACE_NAMES, makeUiKey } from './uistate-core';
import { CHAT_CONNECTION_ROLE, useSettingsStore } from './settings';
import type { ActionResult, ChatHealth, SendResult, UiError } from './types';

// Active chat store: canonical rows/images/live/jobs projected into turns and
// the live overlay, composer/draft state, context usage, and guarded actions.
// All shared data is read reactively from the Dexie mirror via sync
// observables; switching chats swaps one observable pipeline (old
// subscriptions are unsubscribed).

interface PendingSend {
  messageKey: string;
  /** Exact attempt text (draft is cleared/restored relative to this). */
  text: string;
  /** The attempt was the composer's content (also carried by peer outbox rows). */
  fromDraft?: boolean;
}

interface DraftEmission {
  chatId: string | null;
  doc: DraftDoc | undefined;
}

export interface JobErrorNotice {
  jobId: string;
  message: string;
  code: string | null;
  requestId: string | null;
  retryAttempt: number;
  attemptErrors: AttemptErrorResponse[];
  job: JobDoc;
}

/** Members asked to reply now whose answer was empty. */
export interface SilentReplyNotice {
  jobId: string;
  memberIds: string[];
  names: string[];
  /** The reply that was to get a new version; '' when a reply was to be added. */
  rowId: string;
}

export type ComposerPhase =
  | 'idle'
  | 'sending'
  | 'running'
  | 'stopping'
  | 'stop_and_send_pending';

/** Media paging/refresh/resync operation tracked for retry routing. */
export type MediaErrorOp = 'older' | 'refresh' | 'resync';

export type TurnRef = TurnVM | TurnAnchor | string | null | undefined;

/** `text` is empty when the message has none. */
export type CompressedTextView = ChatRowCompressedResponse;

export const useChatStore = defineStore('chat', () => {
  const health = useHealthStore();
  const settingsStore = useSettingsStore();

  // --- Active chat + observable pipeline ------------------------------------

  const chatId$ = new BehaviorSubject<string | null>(null);
  const activeChatId = ref<string | null>(null);

  const loading = ref(false);
  const error = ref<UiError | null>(null);
  const actionError = ref<UiError | null>(null);
  const commandError = ref<UiError | null>(null);
  const outOfSync = ref(false);
  const resyncNeeded = ref(false);
  const resyncing = ref(false);
  const rowErrors = ref<Record<string, string>>({});
  const saving = ref<Record<string, boolean>>({});
  const olderRowsLoading = ref(false);
  const olderImagesLoading = ref(false);
  // Media-scoped error + last media op (MediaPanel reads only these, never
  // generic chat.error; loadOlder/refreshActive stay media-only while generic
  // resyncChat also keeps chat.error for its chat-snapshot consumers).
  const lastMediaError = ref<UiError | null>(null);
  const lastMediaErrorOp = ref<MediaErrorOp | null>(null);

  const chatDocObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync.observeChat(id).pipe(
              map((doc) => doc ?? null),
              startWith(undefined),
            )
          : of(undefined),
      ),
    ),
    {
      // Undefined until Dexie answered; null when it does not have the chat.
      initialValue: undefined as ChatDoc | null | undefined,
      onError: (err: unknown) => {
        error.value = toUiError(err);
      },
    },
  );
  const rowsObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id ? sync.observeChatRows(id).pipe(startWith([] as RowDoc[])) : of([] as RowDoc[]),
      ),
    ),
    { initialValue: [] as RowDoc[] },
  );
  const imagesObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id ? sync.observeChatImages(id).pipe(startWith([] as ImageDoc[])) : of([] as ImageDoc[]),
      ),
    ),
    { initialValue: [] as ImageDoc[] },
  );
  const liveObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id ? sync.observeLiveForChat(id).pipe(startWith([] as LiveDoc[])) : of([] as LiveDoc[]),
      ),
    ),
    { initialValue: [] as LiveDoc[] },
  );
  const jobsObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id ? sync.observeChatJobs(id).pipe(startWith([] as JobDoc[])) : of([] as JobDoc[]),
      ),
    ),
    { initialValue: [] as JobDoc[] },
  );
  const draftEmissionObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync.observeDraft(id).pipe(
              map((doc): DraftEmission => ({ chatId: id, doc })),
              startWith({ chatId: id, doc: undefined } as DraftEmission),
            )
          : of({ chatId: null, doc: undefined } as DraftEmission),
      ),
    ),
    { initialValue: { chatId: null, doc: undefined } as DraftEmission },
  );
  const outboxObs = useObservable(sync.observeOutbox(), {
    initialValue: [] as OutboxRow[],
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });
  const outboxRows = computed(() => outboxObs.value ?? []);

  // --- Canonical + derived projections --------------------------------------

  /** Active chat document (summary/info + settings snapshot) or null. */
  const chat = computed<ChatDoc | null>(() => chatDocObs.value ?? null);
  /** Whether the chat's contents are stored here; null until Dexie answered. */
  const stored = computed<boolean | null>(() =>
    chatDocObs.value === undefined ? null : (chatDocObs.value?.synced_at ?? 0) > 0,
  );
  const settings = computed<ChatSettings | null>(() => chat.value?.settings ?? null);
  /** Equal members without a narrator (`stores/partyRun.ts` runs it). */
  const isPartyChat = computed(() => isPartyChatType(settings.value?.values));
  const rows = computed<RowDoc[]>(() => rowsObs.value ?? []);
  const images = computed<ImageRow[]>(() => withoutOrphanedImages(imagesObs.value ?? [], rows.value));
  const liveDocs = computed<LiveDoc[]>(() => liveObs.value ?? []);
  const chatJobs = computed<JobDoc[]>(() => jobsObs.value ?? []);

  const hasMoreRows = computed(() => chat.value?.has_more_rows ?? false);
  const hasMoreImages = computed(() => chat.value?.has_more_images ?? false);

  /** Turns = canonical rows grouped by boundary + live stage overlay. */
  const turns = computed<TurnVM[]>(() => projectTurns(rows.value, liveDocs.value));
  const currentTurn = computed<TurnVM | null>(() => {
    const list = turns.value;
    return list.length > 0 ? list[list.length - 1] ?? null : null;
  });
  const tailRows = computed<Row[]>(() => currentTurn.value?.tailRows ?? []);
  const tailState = computed<TailState>(() =>
    computeTailState(rows.value, turns.value, liveDocs.value),
  );

  /** Greeting swipe variants from chat settings values. */
  const greetingList = computed<string[]>(() => greetingVariants(settings.value));
  const greetingIndex = computed<number>(() => {
    const raw = chatSettingValue(settings.value, 'greeting_index');
    return clampGreetingIndex(
      typeof raw === 'number' ? raw : 0,
      greetingList.value.length,
    );
  });

  /** Index one variant step away from a reply row's selected one, or null. */
  function nextVariantIndex(rowId: string, delta: -1 | 1): number | null {
    const row = rows.value.find((candidate) => candidate.id === rowId);
    return row ? stepVariantIndex(rowVariants(row), delta) : null;
  }

  /** Save a change of one message against the revision on screen. */
  async function changeRow(
    rowId: string,
    change: (chatId: string, revision: number) => Promise<Row>,
  ): Promise<boolean> {
    const id = activeChatId.value;
    const row = rows.value.find((candidate) => candidate.id === rowId);
    if (!id || !row) return false;
    actionError.value = null;
    const fail = (ui: UiError): void => {
      const normalized = normalizeChatActionError(ui);
      actionError.value = normalized;
      health.noteError(normalized);
      if (normalized.status === 409) void resyncChat();
    };
    const result = await runStoreMutation(
      () => change(id, row.revision),
      { isCurrent: () => activeChatId.value === id, onError: fail, onConflict: fail },
    );
    return result.ok;
  }

  /** R1: make another variant the reply's text, on the last turn. */
  function selectVariant(rowId: string, index: number): Promise<boolean> {
    return changeRow(rowId, (id, expected_revision) =>
      sync.chats.selectVariant(id, rowId, { expected_revision, index }),
    );
  }

  /** R6: remove one variant of a reply. */
  function removeVariant(rowId: string, index: number): Promise<boolean> {
    return changeRow(rowId, (id, expected_revision) =>
      sync.chats.removeVariant(id, rowId, { expected_revision, index }),
    );
  }

  /** Keep a message in the chat but out of everything sent to a model, or undo that. */
  function setRowHidden(rowId: string, hidden: boolean): Promise<boolean> {
    return changeRow(rowId, (id, expected_revision) =>
      sync.chats.setRowHidden(id, rowId, { expected_revision, hidden }),
    );
  }

  // --- Text job / busy / composer -------------------------------------------

  const textJobs = computed<JobDoc[]>(() =>
    chatJobs.value.filter((job) => isTextJobKind(job.kind)),
  );
  const activeTextJob = computed<JobDoc | null>(() => {
    const live = textJobs.value.filter((job) => job.state === 'queued' || job.state === 'running');
    return live.find((job) => job.state === 'running') ?? live[0] ?? null;
  });

  const chatHealth = computed<ChatHealth>(() => health.getChatHealth(activeChatId.value));

  /** Explicit chat connection_id override (null when inheriting). */
  const connectionOverrideId = computed<string | null>(() => {
    const fromSettings = chatSettingValue(settings.value, 'connection_id');
    if (typeof fromSettings === 'string' && fromSettings.trim().length > 0) {
      return fromSettings.trim();
    }
    return null;
  });

  /** Profile Normal chat capability role default (`chat.connection_id`). */
  const normalChatDefaultConnectionId = computed<string | null>(() => {
    const id = settingsStore.defaultConnectionForRole(CHAT_CONNECTION_ROLE);
    return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
  });

  /** Effective chat connection: override else profile default (no silent substitute). */
  const selectedConnectionId = computed<string | null>(
    () => connectionOverrideId.value ?? normalChatDefaultConnectionId.value,
  );

  const connectionValidity = computed<ConnectionValidity>(() => {
    // Before settings are loaded, do not block on unknown connection data.
    if (!settingsStore.loaded) return 'unknown';
    const id = selectedConnectionId.value;
    if (!id) return 'missing';
    const connection = settingsStore.connectionById(id);
    if (!connection) return 'invalid';
    return connection.type === 'chat' ? 'ok' : 'invalid';
  });

  // --- Draft state (local-only, Dexie-backed per chat) ----------------------

  const draftText = ref('');
  const pendingRestore = ref<{ text: string } | null>(null);
  const attemptRestore = computed(() => pendingRestore.value);
  /** The open chat's latest local edit; older emissions never overwrite it. */
  let lastEdit: { pending: boolean; at: number } | null = null;

  /** Set the composer draft for the active chat (persists to Dexie immediately). */
  function setDraft(text: string): void {
    const id = activeChatId.value;
    if (!id) return;
    draftText.value = text;
    const edit = { pending: true, at: Date.now() };
    lastEdit = edit;
    const write = text.length === 0 ? sync.clearDraft(id) : sync.setDraft(id, text);
    void write.then(
      () => { edit.pending = false; },
      (err: unknown) => {
        edit.pending = false;
        health.noteError(toUiError(err));
      },
    );
  }

  /** Add text below what is already written in the message box. */
  function addToDraft(text: string): void {
    const written = draftText.value.trimEnd();
    setDraft(written ? `${written}\n${text}` : text);
  }

  function clearDraft(): void {
    setDraft('');
    pendingRestore.value = null;
  }

  function acceptRestore(): void {
    const restore = pendingRestore.value;
    if (!restore) return;
    pendingRestore.value = null;
    setDraft(restore.text);
  }

  function dismissRestore(): void {
    pendingRestore.value = null;
  }

  watch(draftEmissionObs, (emission) => {
    const id = activeChatId.value;
    if (!id || emission.chatId !== id) return;
    const doc = emission.doc;
    // A committed peer edit can delete the document or repeat our earlier text.
    if (lastEdit && (lastEdit.pending || (doc && doc.updatedAt < lastEdit.at))) return;
    const next = doc?.text ?? '';
    if (next !== draftText.value) draftText.value = next;
  }, { flush: 'sync' });

  // --- Pending sends --------------------------------------------------------

  /** Sends of the open chat that the outbox has not settled yet. */
  const pendingSends = ref<PendingSend[]>([]);
  /** Monotonic bump after a new pending send is enqueued (re-pins the stream). */
  const sendSeq = ref(0);
  /** messageKeys whose outcome this window already applied to its composer. */
  const settledSends = new Set<string>();
  const reportedActionFailures = new Set<string>();

  function dropPendingSend(messageKey: string): void {
    pendingSends.value = pendingSends.value.filter((entry) => entry.messageKey !== messageKey);
  }

  /** `fromDraft` is decided at submit time: the user may type while it enqueues. */
  function trackSend(messageKey: string, chatId: string, text: string, fromDraft: boolean): void {
    if (chatId !== activeChatId.value) return;
    dropPendingSend(messageKey);
    pendingSends.value.push({ messageKey, text, fromDraft });
    sendSeq.value += 1;
    readOutbox();
  }

  const isImageAction = (row: OutboxRow): boolean => jobKindFor(row.actionType ?? '') === 'image';

  const failedActionRows = computed(() => {
    const id = activeChatId.value;
    if (!id) return [];
    return outboxRows.value.filter(
      (row) =>
        row.state === 'failed' &&
        row.intentKind === 'action-stream' &&
        (row.chatId === id ||
          row.group === `chat:${id}:turn` ||
          row.group === `chat:${id}:cancel`) &&
        // These report where they were asked for.
        (isImageAction(row) || !isSideJobKind(jobKindFor(row.actionType ?? ''))),
    );
  });

  /** Drop a resolved failed send's inline error (only when it is still current). */
  function clearSendFailureError(row: OutboxRow): void {
    if (jsonEqual(error.value, normalizeChatActionError(row.error))) error.value = null;
  }

  /** Requeue one failed outbox row (retry) and clear its reported error state. */
  async function retryFailedAction(seq: number): Promise<boolean> {
    const row = outboxRows.value.find((candidate) => candidate.seq === seq);
    const party = isPartyChat.value;
    if (row?.error?.code === 'step_up_required') {
      const verified = await useSessionStore().requireStepUp();
      if (!verified) return false;
    }
    if (row) {
      reportedActionFailures.delete(row.messageKey);
      settledSends.delete(row.messageKey);
    }
    const ok = await sync.retryFailed(seq);
    if (!ok) return false;
    if (row) clearSendFailureError(row);
    actionError.value = null;
    if (row?.chatId && row.actionType === 'send' && party) await sync.partyRun.start(row.chatId);
    return true;
  }

  /** Permanently discard one failed outbox row (unblocks the group). */
  async function discardFailedAction(seq: number): Promise<boolean> {
    const row = outboxRows.value.find((candidate) => candidate.seq === seq);
    const ok = await sync.discardFailed(seq);
    if (!ok) return false;
    if (row) {
      reportedActionFailures.delete(row.messageKey);
      clearSendFailureError(row);
    }
    actionError.value = null;
    return true;
  }

  /** Apply a send's outcome to the open composer; the sync worker keeps the saved draft in step. */
  function settleSend(row: OutboxRow, sent: PendingSend): void {
    const outcome = classifyPendingSendOutbox(row);
    if (outcome.kind === 'waiting') return;
    dropPendingSend(sent.messageKey);
    settledSends.add(sent.messageKey);
    const accepted = outcome.kind === 'accepted' || outcome.kind === 'post-seal-failure';
    const decision = evaluateDraftAfterSend(
      accepted ? 'accepted' : 'pre-seal-failure',
      sent.text,
      draftText.value,
      sent.fromDraft,
    );
    if (decision.draft === 'clear') clearDraft();
    else if (decision.draft === 'strip') setDraft(decision.rest ?? '');
    else if (decision.draft === 'restore') setDraft(sent.text);
    else if (decision.restoreChip) pendingRestore.value = { text: decision.restoreChip };
    if ('error' in outcome) {
      reportedActionFailures.add(sent.messageKey);
      recordChatError(outcome.error);
    }
  }

  /** Follow the open chat's sends and report its failed actions once. */
  function readOutbox(): void {
    const id = activeChatId.value;
    if (!id) return;
    const images = outboxRows.value.filter((row) => row.chatId === id && isImageAction(row));
    for (const row of [...outboxRowsForActiveChat(), ...images]) {
      let sent = pendingSends.value.find((entry) => entry.messageKey === row.messageKey);
      if (!sent && !settledSends.has(row.messageKey)) {
        const text = unsettledSendText(row, id);
        if (text !== null) {
          sent = { messageKey: row.messageKey, text, fromDraft: row.fromDraft };
          pendingSends.value.push(sent);
        }
      }
      if (sent) {
        settleSend(row, sent);
        continue;
      }
      if (row.state !== 'failed' || !row.actionType || row.actionType === 'cancel') continue;
      if (reportedActionFailures.has(row.messageKey)) continue;
      reportedActionFailures.add(row.messageKey);
      const ui = normalizeChatActionError(row.error);
      actionError.value = ui;
      health.noteError(ui);
      if (ui.code === 'busy' || ui.status === 409) void resyncChat();
    }
  }

  // The chat matters too: failed rows may already exist when it opens.
  watch([outboxRows, activeChatId], readOutbox, { immediate: true });

  function outboxRowsForActiveChat() {
    const id = activeChatId.value;
    if (!id) return [];
    const group = `chat:${id}:turn`;
    return outboxRows.value.filter((row) => row.group === group);
  }

  // Outbox action rows bound to an already-terminal job are stale orphans (a
  // dead worker's un-reclaimed lease; the lease sweep re-drives them later),
  // never an in-flight generation.
  const terminalJobIds = computed(
    () => new Set(chatJobs.value.filter((job) => isTerminalJob(job)).map((job) => job.id)),
  );

  const composerBusy = computed<ComposerBusy>(() => {
    const pending =
      pendingSends.value.length > 0 ||
      outboxRowsForActiveChat().some((row) => isPendingTextAction(row, terminalJobIds.value));
    const active = activeTextJob.value;
    // A send backing off from the provider has not been accepted yet.
    const held = Boolean(active?.throttled) && pending;
    return deriveComposerBusy({
      activeJobState:
        !held && active && (active.state === 'running' || active.state === 'queued')
          ? active.state
          : null,
      hasPendingAction: pending,
    });
  });

  const isGenerating = computed(() => composerBusy.value !== 'idle');

  // A failed row pauses its whole outbox group. Never-accepted failed sends are
  // discarded by the next send; every other failure needs an explicit decision.
  const failedTurnRows = computed(() =>
    outboxRowsForActiveChat().filter((row) => row.state === 'failed'),
  );
  const failedActionBlocked = computed(() =>
    failedTurnRows.value.some((row) => !isUnacceptedFailedSend(row)),
  );

  /** Drop never-accepted failed sends so the next turn action is not stuck behind them. */
  async function discardUnacceptedSends(): Promise<void> {
    for (const row of failedTurnRows.value.filter(isUnacceptedFailedSend)) {
      if (row.seq !== undefined) await discardFailedAction(row.seq);
    }
  }

  const composerStateFor = (draft: string): ComposerState =>
    deriveComposerState({
      draft,
      busy: composerBusy.value,
      blockReason: health.sendBlockReason(activeChatId.value),
      offlineBlocked: health.offlineThresholdReached,
      connection: connectionValidity.value,
      failedActionBlocked: failedActionBlocked.value,
      sendsWhileBusy: isPartyChat.value,
    });
  const composerState = computed<ComposerState>(() => composerStateFor(draftText.value));

  /** Why this text cannot be sent now (null = it can). */
  function sendBlockFor(text: string): string | null {
    const state = composerStateFor(text);
    if (state.sendState === 'text') return null;
    return state.sendDisabledReason ?? `Cannot send in state "${state.sendState}"`;
  }

  const sendState = computed<ComposerSendState>(() => composerState.value.sendState);
  const canSend = computed(() => composerState.value.canSend);
  const canStop = computed(() => composerState.value.canStop);
  const sendDisabledReason = computed(() => composerState.value.sendDisabledReason);

  const composerPhase = computed<ComposerPhase>(() => {
    const id = activeChatId.value;
    const rowsGroup = outboxRowsForActiveChat();
    // Ending a reading or a draft is not a Stop of the reply.
    const sideActions = new Set(
      chatJobs.value.filter((job) => isSideJobKind(job.kind)).map((job) => job.action_id),
    );
    const cancelPending = outboxRows.value.some(
      (row) =>
        row.actionType === 'cancel' &&
        !sideActions.has(String(row.payload?.action_id ?? '')) &&
        (row.chatId === id || (id !== null && row.group === `chat:${id}:turn`)) &&
        (row.state === 'pending' || row.state === 'inflight'),
    );
    // A cancel ordered behind a send is a plain Stop, not Stop & Send.
    const stopOrdered = outboxRows.value.some(
      (row) => row.actionType === 'cancel' && row.chatId === id && row.afterMessageKey != null,
    );
    const sendActive = rowsGroup.some((row) => isPendingTextAction(row, terminalJobIds.value));
    const sendWaiting = rowsGroup.some(
      (row) =>
        row.actionType === 'send' &&
        row.state === 'pending' &&
        isPendingTextAction(row, terminalJobIds.value),
    );
    const active = activeTextJob.value;
    if (cancelPending && sendWaiting && !stopOrdered) return 'stop_and_send_pending';
    if (cancelPending) return 'stopping';
    if (active?.state === 'running' && sendWaiting) return 'stop_and_send_pending';
    if (active?.state === 'running') return 'running';
    if (sendActive || active?.state === 'queued') return 'sending';
    return 'idle';
  });

  const canContinue = computed(
    () =>
      !isPartyChat.value &&
      canContinueTail(tailState.value, isGenerating.value) &&
      // The model cannot see what it would continue.
      rows.value.at(-1)?.meta?.hidden !== true,
  );
  const canGenerateReply = computed(
    () => !isPartyChat.value && canGenerateReplyTail(tailState.value, isGenerating.value),
  );

  // --- Job error notice ------------------------------------------------------

  // Only the newest text job can raise a notice, so one dismissed id per chat
  // (a chat-scoped UI-state row) is enough to survive switches and reloads.
  const uiState = useUiStateStore();
  const dismissalKey = makeUiKey('job-error-dismissed');
  /** Optimistic copy while the UI-state write is echoing back. */
  const dismissedNow = reactive<Record<string, string>>({});
  const newestTextJob = computed<JobDoc | null>(() => {
    const id = activeChatId.value;
    if (!id) return null;
    const job = [...textJobs.value].sort(
      (a, b) =>
        (b.created_at ?? 0) - (a.created_at ?? 0) || b.localUpdatedAt - a.localUpdatedAt,
    )[0];
    if (!job) return null;
    const stored = uiState.getValue<string>(
      UI_NAMESPACE_NAMES.surfaces,
      dismissalKey,
      `chat:${id}`,
    );
    return dismissedNow[id] === job.id || stored === job.id ? null : job;
  });
  const jobErrorNotice = computed<JobErrorNotice | null>(() => {
    const job = newestTextJob.value;
    if (job?.state !== 'error') return null;
    return {
      jobId: job.id,
      message: job.error ?? 'Generation failed',
      code: job.code ?? null,
      requestId: job.request_id ?? null,
      retryAttempt: job.retry_attempt ?? 0,
      attemptErrors: job.attempt_errors ?? [],
      job,
    };
  });

  /** Members since removed are left out: they cannot be asked again. */
  const silentReplyNotice = computed<SilentReplyNotice | null>(() => {
    const job = newestTextJob.value;
    const silent = job?.state === 'done' ? job.outcome?.silent : null;
    // Silence is ordinary in a party chat; its bar goes on to the next member.
    if (!job || !Array.isArray(silent) || isPartyChat.value) return null;
    const members = (party.value?.members ?? []).filter((member) => silent.includes(member.id));
    if (members.length === 0) return null;
    return {
      jobId: job.id,
      memberIds: members.map((member) => member.id),
      names: members.map((member) => member.name),
      rowId: job.kind === 'regenerate' ? String(job.outcome?.row_id ?? '') : '',
    };
  });

  /** What each party member is doing, by member id. */
  const partyActivity = computed(() =>
    derivePartyActivity(party.value?.members ?? [], liveDocs.value, rows.value, newestTextJob.value),
  );

  /** Ask again for a reply the server lost, as a new action. */
  async function retryLostReply(): Promise<ActionResult<string>> {
    const retry = jobErrorNotice.value?.job.retry;
    if (!retry) return { ok: false, reason: 'Nothing to retry' };
    const submit = { regenerate: sync.regenerateChat, continue: sync.continueChat, party: sync.partyChat }[retry.type];
    const result = await submitChatAction((id, options) => submit(id, retry.payload, options), retry.type);
    if (result.ok) dismissJobError();
    return result;
  }

  function dismissJobError(jobId?: string): void {
    const chatId = activeChatId.value;
    const id = jobId ?? jobErrorNotice.value?.jobId;
    if (!chatId || !id) return;
    dismissedNow[chatId] = id;
    void uiState.setValue(UI_NAMESPACE_NAMES.surfaces, dismissalKey, `chat:${chatId}`, id);
  }

  // --- Presence intent (ephemeral per-window, never persisted) -------------
  //
  // Reports truthful per-window activity for server prompt-cache keepalive:
  // active only while visible with a recent real interaction (pure gate in
  // shared/presence-gate.ts). Dispatch is a direct fire-and-forget RPC via
  // sync.chats.cacheIntent -- never outbox, never retried, failures dropped.
  // Leading-edge report on inactive->active, then at most one report per
  // PRESENCE_REPORT_THROTTLE_MS (trailing flush keeps sparse-but-real
  // activity reported); no heartbeat while idle -- one clear on hide/blur/
  // pagehide/switch/close/idle-expiry, only if an active intent was sent.

  interface ChatPresenceSession {
    chatId: string;
    lastInteractionAt: number | null;
    interactionKind: PresenceInteractionKind;
    visible: boolean;
    lastReportedAt: number | null;
    reportedActive: boolean;
    pendingReport: boolean;
  }

  let presenceSession: ChatPresenceSession | null = null;
  let presenceIdleTimer: ReturnType<typeof setTimeout> | null = null;
  let presenceThrottleTimer: ReturnType<typeof setTimeout> | null = null;

  /** Fire-and-forget intent dispatch; transport failures are dropped by design. */
  function reportCacheIntent(chatId: string, payload: CacheIntentRequestStrict): void {
    try {
      void sync.chats.cacheIntent(chatId, payload).catch(() => undefined);
    } catch {
      // Specified presence policy: never retried, replayed, or surfaced.
    }
  }

  function cancelPresenceTimers(): void {
    if (presenceIdleTimer !== null) {
      clearTimeout(presenceIdleTimer);
      presenceIdleTimer = null;
    }
    if (presenceThrottleTimer !== null) {
      clearTimeout(presenceThrottleTimer);
      presenceThrottleTimer = null;
    }
  }

  function ensurePresenceSession(chatId: string, visible: boolean): ChatPresenceSession {
    if (!presenceSession || presenceSession.chatId !== chatId) {
      presenceSession = {
        chatId,
        lastInteractionAt: null,
        interactionKind: 'none',
        visible,
        lastReportedAt: null,
        reportedActive: false,
        pendingReport: false,
      };
    } else {
      presenceSession.visible = visible;
    }
    return presenceSession;
  }

  /** Drop the session entirely, best-effort clearing the old chat peer first. */
  function dropPresenceSession(): void {
    cancelPresenceTimers();
    if (!presenceSession) return;
    const { chatId, reportedActive, visible } = presenceSession;
    presenceSession = null;
    if (reportedActive) {
      reportCacheIntent(chatId, presenceClearPayload(getPresenceWindowId(), visible));
    }
  }

  function schedulePresenceTimers(now: number): void {
    cancelPresenceTimers();
    const session = presenceSession;
    if (!session || session.lastInteractionAt === null) return;
    const idleDelay = Math.max(0, session.lastInteractionAt + INTERACTION_WINDOW_MS - now);
    presenceIdleTimer = setTimeout(onPresenceIdleExpiry, idleDelay);
    if (session.pendingReport && session.lastReportedAt !== null) {
      const throttleDelay = Math.max(
        0,
        session.lastReportedAt + PRESENCE_REPORT_THROTTLE_MS - now,
      );
      presenceThrottleTimer = setTimeout(() => {
        if (presenceSession) flushPresenceReport(Date.now());
      }, throttleDelay);
    }
  }

  function flushPresenceReport(now: number): void {
    const session = presenceSession;
    if (!session) return;
    const gate = evaluatePresenceGate({
      visible: session.visible,
      interactionKind: session.interactionKind,
      lastInteractionAt: session.lastInteractionAt,
      now,
      windowId: getPresenceWindowId(),
      chatId: session.chatId,
    });
    if (!gate.active || !gate.payload) {
      schedulePresenceTimers(now);
      return;
    }
    if (
      session.lastReportedAt !== null &&
      now - session.lastReportedAt < PRESENCE_REPORT_THROTTLE_MS
    ) {
      session.pendingReport = true;
      schedulePresenceTimers(now);
      return;
    }
    reportCacheIntent(session.chatId, gate.payload);
    session.lastReportedAt = now;
    session.reportedActive = true;
    session.pendingReport = false;
    schedulePresenceTimers(now);
  }

  function onPresenceIdleExpiry(): void {
    const session = presenceSession;
    if (!session) return;
    const now = Date.now();
    const gate = evaluatePresenceGate({
      visible: session.visible,
      interactionKind: session.interactionKind,
      lastInteractionAt: session.lastInteractionAt,
      now,
      windowId: getPresenceWindowId(),
      chatId: session.chatId,
    });
    if (gate.active) {
      schedulePresenceTimers(now);
      return;
    }
    clearChatPresence({ visible: session.visible });
  }

  /**
   * Record a user interaction in the active chat. Only real interaction
   * kinds while visible advance/report presence; composer-focus and none
   * never record a timestamp and never report.
   */
  function recordChatPresenceInteraction(
    kind: PresenceInteractionKind,
    opts?: { visible?: boolean; now?: number },
  ): void {
    const id = activeChatId.value;
    if (!id) return;
    const now = opts?.now ?? Date.now();
    const visible = opts?.visible ?? pageVisible();
    if (presenceSession && presenceSession.chatId !== id) dropPresenceSession();
    const session = ensurePresenceSession(id, visible);
    session.visible = visible;
    if (!isActivePresenceInteraction(kind)) return;
    if (!visible) return;
    session.lastInteractionAt = now;
    session.interactionKind = kind;
    flushPresenceReport(now);
  }

  /**
   * Visibility flips never report on their own: hiding clears any sent
   * intent (and the interaction timestamp, so reappearing/focusing alone
   * cannot re-activate); becoming visible only re-arms the gate.
   */
  let hiddenSince: number | null = null;
  function setChatPresenceVisible(visible: boolean): void {
    if (!visible) {
      hiddenSince ??= Date.now();
      clearChatPresence({ visible: false });
      return;
    }
    // Syncing pauses while nobody looks, so the chat may have moved on.
    if (hiddenSince !== null && Date.now() - hiddenSince >= INACTIVE_AFTER_MS) void refreshActive();
    hiddenSince = null;
    if (presenceSession) presenceSession.visible = true;
  }

  /** Send the clear intent immediately when an active intent was sent; else no-op. */
  function clearChatPresence(opts?: { visible?: boolean }): void {
    if (!presenceSession) return;
    const session = presenceSession;
    const visible = opts?.visible ?? session.visible;
    const chatId = session.chatId;
    const wasReported = session.reportedActive;
    cancelPresenceTimers();
    session.lastInteractionAt = null;
    session.interactionKind = 'none';
    session.visible = visible;
    session.lastReportedAt = null;
    session.reportedActive = false;
    session.pendingReport = false;
    if (wasReported) {
      reportCacheIntent(chatId, presenceClearPayload(getPresenceWindowId(), visible));
    }
  }

  onScopeDispose(() => {
    cancelPresenceTimers();
    presenceSession = null;
  });

  // --- Local reset -----------------------------------------------------------

  function resetSaving(key: string, active: boolean): void {
    const next = { ...saving.value };
    if (active) next[key] = true;
    else delete next[key];
    saving.value = next;
  }

  function setRowError(key: string, message: string | null): void {
    const next = { ...rowErrors.value };
    if (message === null) delete next[key];
    else next[key] = message;
    rowErrors.value = next;
  }

  function clearMediaError(): void {
    lastMediaError.value = null;
    lastMediaErrorOp.value = null;
  }

  function recordMediaError(ui: UiError, op: MediaErrorOp): void {
    lastMediaError.value = ui;
    lastMediaErrorOp.value = op;
    health.noteError(ui);
  }

  function resetChatLocalState(): void {
    // Chat switch/close: best-effort clear of the old chat's presence peer
    // before local state resets (server TTL covers a missed clear).
    dropPresenceSession();
    error.value = null;
    clearMediaError();
    actionError.value = null;
    commandError.value = null;
    rowErrors.value = {};
    saving.value = {};
    olderRowsLoading.value = false;
    olderImagesLoading.value = false;
    outOfSync.value = false;
    resyncNeeded.value = false;
    resyncing.value = false;
    draftText.value = '';
    pendingRestore.value = null;
    lastEdit = null;
    pendingSends.value = [];
    reportedActionFailures.clear();
    clearSearch();
    partyLoading.value = false;
    partyError.value = null;
    partyLoaded.value = false;
    imageError.value = null;
    contextRequest.reset();
    contextPreview.value = null;
    payloadRequest.reset();
    payloadPreview.value = null;
    extensionsRequest.reset();
    extensionsLoaded.value = false;
    resyncPromise = null;
    resyncChatId = null;
  }

  function recordChatError(err: unknown): UiError {
    const ui = normalizeChatActionError(err);
    error.value = ui;
    health.noteError(ui);
    return ui;
  }

  // --- Open / close / resync -------------------------------------------------

  let resyncPromise: Promise<boolean> | null = null;
  let resyncChatId: string | null = null;

  /**
   * Show a chat: from Dexie at once when it is stored, while the server copy is
   * read again. Resolves whether that read worked.
   */
  async function openChat(id: string): Promise<boolean> {
    if (!id) return false;
    const switched = activeChatId.value !== id;
    if (switched) {
      activeChatId.value = id;
      chatId$.next(id);
      resetChatLocalState();
      health.markResyncing(id);
    }
    loading.value = true;
    error.value = null;
    const fail = (ui: UiError): void => {
      const normalized = recordChatError(ui);
      // The chat itself cannot be read: there is nothing to catch up with.
      const unreadable = normalized.code === 'chat_unreadable';
      outOfSync.value = resyncNeeded.value = !unreadable;
      health.setChatHealth(id, unreadable ? 'ok' : normalized.network ? 'offline' : 'stale');
    };
    const result = await runStoreMutation(() => sync.chats.open(id), {
      isCurrent: () => activeChatId.value === id,
      onSuccess: () => {
        outOfSync.value = false;
        resyncNeeded.value = false;
        health.markResynced(id);
        void useChatsStore().recordLastChat(id);
        void settingsStore.ensureLoaded();
        void loadParty(id);
        void loadContextPreview(id);
      },
      onError: fail,
      onConflict: fail,
    });
    if (activeChatId.value === id) loading.value = false;
    return result.ok;
  }

  function closeChat(): void {
    activeChatId.value = null;
    chatId$.next(null);
    resetChatLocalState();
  }

  async function runResync(
    op: 'refresh' | 'resync',
    recordGenericError: boolean,
  ): Promise<boolean> {
    const id = activeChatId.value;
    if (!id) return false;
    if (resyncPromise && resyncChatId === id) return resyncPromise;
    resyncChatId = id;
    resyncing.value = true;
    health.markResyncing(id);
    const run = (async (): Promise<boolean> => {
      try {
        const fail = (ui: UiError): void => {
          const normalized = normalizeChatActionError(ui);
          if (recordGenericError) error.value = normalized;
          recordMediaError(normalized, op);
          // The chat itself cannot be read: there is nothing to catch up with.
          const unreadable = normalized.code === 'chat_unreadable';
          outOfSync.value = resyncNeeded.value = !unreadable;
          health.setChatHealth(id, unreadable ? 'ok' : normalized.network ? 'offline' : 'stale');
        };
        const result = await runStoreMutation(() => sync.chats.open(id), {
          isCurrent: () => activeChatId.value === id,
          onSuccess: () => {
            outOfSync.value = false;
            resyncNeeded.value = false;
            error.value = null;
            clearMediaError();
            health.markResynced(id);
            void loadParty(id);
            void loadContextPreview(id);
          },
          onError: fail,
          onConflict: fail,
        });
        return result.ok;
      } finally {
        if (resyncChatId === id) {
          resyncing.value = false;
          resyncPromise = null;
          resyncChatId = null;
        }
      }
    })();
    resyncPromise = run;
    return run;
  }

  async function resyncChat(): Promise<boolean> {
    return runResync('resync', true);
  }

  /** Snapshot refresh + party/context reload for the active chat (media-scoped error). */
  async function refreshActive(): Promise<boolean> {
    return runResync('refresh', false);
  }

  // Destructive regenerate/party reconciliation runs in the shared worker
  // when the job starts (no per-window Pinia job watcher).

  // --- History paging --------------------------------------------------------

  async function loadOlderRows(limit?: number): Promise<Row[] | null> {
    const id = activeChatId.value;
    if (!id || olderRowsLoading.value || !hasMoreRows.value) return null;
    olderRowsLoading.value = true;
    const before = rows.value[0]?.position;
    try {
      const fail = (ui: UiError): void => {
        recordChatError(ui);
      };
      const result = await runStoreMutation(
        () => sync.chats.loadOlderRows(id, before, limit),
        { onError: fail, onConflict: fail },
      );
      return result.ok ? result.value.rows : null;
    } finally {
      olderRowsLoading.value = false;
    }
  }

  async function loadOlderImages(limit?: number): Promise<ImageRow[] | null> {
    const id = activeChatId.value;
    if (!id || olderImagesLoading.value || !hasMoreImages.value) return null;
    olderImagesLoading.value = true;
    const before = images.value[0]?.position;
    try {
      const fail = (ui: UiError): void => {
        recordMediaError(normalizeChatActionError(ui), 'older');
      };
      const result = await runStoreMutation(
        () => sync.chats.loadOlderImages(id, before, limit),
        {
          isCurrent: () => activeChatId.value === id,
          onSuccess: () => {
            clearMediaError();
          },
          onError: fail,
          onConflict: fail,
        },
      );
      return result.ok ? result.value.images : null;
    } finally {
      olderImagesLoading.value = false;
    }
  }

  /** Clear the recorded media error and dispatch the media op that failed. */
  async function retryMedia(): Promise<void> {
    const op = lastMediaErrorOp.value;
    if (!activeChatId.value || !op) return;
    clearMediaError();
    if (op === 'older') await loadOlderImages();
    else if (op === 'refresh') await refreshActive();
    else await resyncChat();
  }

  // --- Row actions -----------------------------------------------------------

  async function updateRow(
    rowId: string,
    text: string,
    expectedRevision?: number,
  ): Promise<Row | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const current = rows.value.find((candidate) => candidate.id === rowId);
    const expected = expectedRevision ?? current?.revision;
    if (expected === undefined) {
      setRowError(rowId, 'Row is no longer available');
      return null;
    }
    resetSaving(`row:${rowId}`, true);
    setRowError(rowId, null);
    const body: ChatRowEditRequestStrict = { expected_revision: expected, text };
    const fail = (ui: UiError): void => {
      setRowError(rowId, normalizeChatActionError(ui).message);
    };
    try {
      const result = await runStoreMutation(
        () => sync.chats.updateRow(id, rowId, body),
        { onError: fail, onConflict: fail },
      );
      // Pull the current row so the editor can offer rebase or discard.
      if (!result.ok && conflictFromUi(result.error)) await resyncChat();
      return result.ok ? result.value : null;
    } finally {
      resetSaving(`row:${rowId}`, false);
    }
  }

  async function deleteRow(rowId: string): Promise<boolean> {
    const id = activeChatId.value;
    if (!id) return false;
    const current = rows.value.find((candidate) => candidate.id === rowId);
    if (!current) {
      setRowError(rowId, 'Row is no longer available');
      return false;
    }
    resetSaving(`row:${rowId}`, true);
    setRowError(rowId, null);
    const body: ChatRowDeleteRequestStrict = { expected_revision: current.revision };
    const fail = (ui: UiError): void => {
      setRowError(rowId, normalizeChatActionError(ui).message);
    };
    try {
      const result = await runStoreMutation(
        () => sync.chats.deleteRow(id, rowId, body),
        { onError: fail, onConflict: fail },
      );
      if (!result.ok && conflictFromUi(result.error)) await resyncChat();
      return result.ok;
    } finally {
      resetSaving(`row:${rowId}`, false);
    }
  }

  async function deleteRowsRange(rowIds: string[]): Promise<boolean> {
    const id = activeChatId.value;
    if (!id || rowIds.length === 0) return false;
    const selected: Row[] = [];
    for (const rowId of rowIds) {
      const row = rows.value.find((candidate) => candidate.id === rowId);
      if (!row) {
        recordChatError({ message: 'Selected rows are no longer available', code: 'not_found' });
        return false;
      }
      selected.push(row);
    }
    selected.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const start = selected[0] as Row;
    const end = selected[selected.length - 1] as Row;
    const body: ChatRowDeleteRangeRequestStrict = {
      start_row_id: start.id,
      end_row_id: end.id,
    };
    resetSaving('rows:range', true);
    const fail = (ui: UiError): void => {
      recordChatError(ui);
    };
    try {
      const result = await runStoreMutation(() => sync.chats.deleteRowsRange(id, body), {
        onError: fail,
        onConflict: fail,
      });
      return result.ok;
    } finally {
      resetSaving('rows:range', false);
    }
  }

  async function moveRow(
    rowId: string,
    beforeRowId: string | null,
    afterRowId: string | null,
  ): Promise<Row | null> {
    const id = activeChatId.value;
    if (!id) return null;
    resetSaving(`row:${rowId}`, true);
    setRowError(rowId, null);
    const body: ChatRowMoveRequestStrict = {
      before_row_id: beforeRowId ?? '',
      after_row_id: afterRowId ?? '',
    };
    const fail = (ui: UiError): void => {
      setRowError(rowId, normalizeChatActionError(ui).message);
    };
    try {
      const result = await runStoreMutation(
        () => sync.chats.moveRow(id, rowId, body),
        { onError: fail, onConflict: fail },
      );
      return result.ok ? result.value : null;
    } finally {
      resetSaving(`row:${rowId}`, false);
    }
  }

  async function branchFrom(rowId: string, name?: string): Promise<Chat | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const trimmed = name?.trim() ?? '';
    const branchName =
      trimmed.length > 0
        ? trimmed
        : chat.value?.name
          ? `${chat.value.name} (branch)`
          : 'Branch';
    const body: ChatBranchRequestStrict = { through_row_id: rowId, name: branchName };
    actionError.value = null;
    const fail = (ui: UiError): void => {
      const normalized = normalizeChatActionError(ui);
      actionError.value = normalized;
      health.noteError(normalized);
    };
    const result = await runStoreMutation(() => sync.chats.branch(id, body), {
      isCurrent: () => activeChatId.value === id,
      onError: fail,
      onConflict: fail,
    });
    return result.ok ? result.value : null;
  }

  /**
   * A new chat that ends at `row` and uses its version `index` there. The copy
   * keeps row ids, the settings, and every revision.
   */
  async function branchWithVersion(row: Row, index: number): Promise<Chat | null> {
    const greeting = row.origin === 'greeting';
    const revision = settings.value?.revision ?? 0;
    const current = greeting ? greetingIndex.value : row.variant_index;
    const created = await branchFrom(row.id, `${chat.value?.name || 'Chat'} (version ${index + 1})`);
    if (!created || index === current) return created;
    const fail = (ui: UiError): void => {
      recordChatError(ui);
    };
    await runStoreMutation<unknown>(
      () =>
        greeting
          ? sync.chats.updateSettings(created.id, {
              expected_revision: revision,
              patch: { greeting_index: index },
            })
          : sync.chats.selectVariant(created.id, row.id, {
              expected_revision: row.revision,
              index,
            }),
      { isCurrent: () => true, onError: fail, onConflict: fail },
    );
    return created;
  }

  // --- Search ----------------------------------------------------------------

  const searchQuery = ref('');
  const searchHits = ref<ChatSearchHit[]>([]);
  const searchRequest = createLatestRequest();
  const searchCursor = ref('');
  const browsing = ref(false);

  async function searchChat(
    query: string,
    opts: { limit?: number } = {},
  ): Promise<ChatSearchHit[] | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const trimmed = query.trim();
    searchQuery.value = trimmed;
    if (!trimmed) {
      searchHits.value = [];
      searchRequest.reset();
      searchCursor.value = '';
      browsing.value = false;
      return [];
    }
    browsing.value = false;
    searchCursor.value = '';
    const queryParams = searchQueryParams({ q: trimmed, limit: opts.limit });
    const found = await searchRequest.run(
      () => sync.chats.search(id, queryParams),
      (res) => {
        searchHits.value = res.hits;
      },
    );
    return found?.hits ?? null;
  }

  /** Empty query: the chat's messages newest first, one page per call. */
  async function browseChat(): Promise<void> {
    const id = activeChatId.value;
    if (!id) return;
    const cursor = browsing.value ? searchCursor.value : '';
    if (browsing.value && (!cursor || searchRequest.loading.value)) return;
    if (!browsing.value) searchHits.value = [];
    browsing.value = true;
    searchQuery.value = '';
    await searchRequest.run(
      () => sync.chats.search(id, searchQueryParams({ q: '', cursor })),
      (res) => {
        searchHits.value = cursor ? [...searchHits.value, ...res.hits] : res.hits;
        searchCursor.value = res.next_cursor ?? '';
      },
      () => activeChatId.value === id && browsing.value,
    );
  }

  function clearSearch(): void {
    searchRequest.reset();
    searchQuery.value = '';
    searchHits.value = [];
    searchCursor.value = '';
    browsing.value = false;
  }

  // --- Send / stop / stop&send ----------------------------------------------

  /** The newest reply asked for in this window; other windows' never show here. */
  const lastReplyRequest = shallowRef<{ chatId: string; messageKey: string } | null>(null);

  function buildActionOptions(intentId: string, chatId: string, type: string) {
    return {
      clientIntentId: intentId,
      idempotencyKey: `chat:${chatId}:${type}:${intentId}`,
    };
  }

  /**
   * Queue a send for the active chat. Blocks empty/offline/blocked/running
   * states client-side (no rejected requests). Draft clears only on observed
   * 2xx/stream-start acceptance when unchanged; pre-seal 4xx restores it. A
   * given text is not the draft, even when the draft holds the same words.
   */
  async function send(text?: string, fromDraft = text === undefined): Promise<SendResult> {
    const id = activeChatId.value;
    if (!id) return { ok: false, reason: 'No active chat' };
    const attempt = text ?? draftText.value;
    const trimmed = attempt.trim();
    if (!trimmed) return { ok: false, reason: 'Message is empty' };

    const block = health.sendBlockReason(id);
    if (block) {
      error.value = { message: block, code: health.offlineThresholdReached ? 'offline' : 'blocked' };
      return { ok: false, reason: block, error: error.value };
    }
    const reason = sendBlockFor(attempt);
    if (reason !== null) return { ok: false, reason };

    const payload = buildSendPayload(trimmed);
    const intentId = prefixedId('intent');
    const options = { ...buildActionOptions(intentId, id, 'send'), fromDraft };
    const party = isPartyChat.value;
    error.value = null;
    try {
      await discardUnacceptedSends();
      const result: ActionSubmitResult = await sync.sendChat(id, payload, options);
      if (party) await sync.partyRun.start(id);
      lastReplyRequest.value = { chatId: id, messageKey: result.messageKey };
      trackSend(result.messageKey, id, attempt, fromDraft);
      return { ok: true, messageKey: result.messageKey };
    } catch (err) {
      const ui = normalizeChatActionError(err);
      error.value = ui;
      health.noteError(ui);
      return { ok: false, reason: ui.message, error: ui };
    }
  }

  /** Stop: enqueue a cancel action (neutral; text jobs only; marks no rows). */
  async function stop(): Promise<ActionResult> {
    const id = activeChatId.value;
    if (!id) return { ok: false, reason: 'No active chat' };
    if (!canStop.value) return { ok: false, reason: 'Nothing to stop' };
    const actionId = activeTextJob.value?.action_id ?? undefined;
    try {
      if (isPartyChat.value) await sync.partyRun.pause(id);
      const intentId = prefixedId('intent');
      // Separate cancel group: the turn group holds one inflight stream, so a
      // same-group cancel would wait for the running generation to finish.
      await sync.stopChat(id, {
        ...buildActionOptions(intentId, id, 'cancel'),
        group: `chat:${id}:cancel`,
        actionId,
      });
      return { ok: true };
    } catch (err) {
      const ui = normalizeChatActionError(err);
      actionError.value = ui;
      health.noteError(ui);
      return { ok: false, error: ui };
    }
  }

  /**
   * Stop & Send: cancel then send in the same turn group via the facade
   * stopAndSend intent (the cancel stops the running reply at once; the
   * server starts the send when that reply has settled). Draft stays until accepted.
   */
  async function stopAndSend(text?: string): Promise<SendResult> {
    const id = activeChatId.value;
    if (!id) return { ok: false, reason: 'No active chat' };
    const phase = composerPhase.value;
    if (phase === 'stopping' || phase === 'stop_and_send_pending') {
      return { ok: false, reason: 'Stop and send already pending' };
    }
    const attempt = text ?? draftText.value;
    const trimmed = attempt.trim();
    if (!trimmed) return { ok: false, reason: 'Message is empty' };
    const fromDraft = text === undefined;
    const active = activeTextJob.value;
    if (!active || active.state === 'done' || isPartyChat.value) return send(attempt, fromDraft);
    const block = health.sendBlockReason(id);
    if (block) {
      error.value = { message: block, code: health.offlineThresholdReached ? 'offline' : 'blocked' };
      return { ok: false, reason: block, error: error.value };
    }
    if (failedActionBlocked.value) {
      return { ok: false, reason: COMPOSER_REASONS.failedAction };
    }
    const payload = buildSendPayload(trimmed);
    const intentId = prefixedId('intent');
    const options = { ...buildActionOptions(intentId, id, 'send'), fromDraft };
    error.value = null;
    try {
      await discardUnacceptedSends();
      const res = await sync.stopAndSendChat(id, payload, { ...options, actionId: active.action_id ?? undefined });
      lastReplyRequest.value = { chatId: id, messageKey: res.send.messageKey };
      trackSend(res.send.messageKey, id, attempt, fromDraft);
      return { ok: true, messageKey: res.send.messageKey };
    } catch (err) {
      const ui = normalizeChatActionError(err);
      error.value = ui;
      health.noteError(ui);
      return { ok: false, reason: ui.message, error: ui };
    }
  }

  // --- Turn actions ----------------------------------------------------------

  function resolveTurn(refValue: TurnRef): TurnVM | TurnAnchor | null {
    if (!refValue) return currentTurn.value;
    if (typeof refValue === 'string') {
      const found = turns.value.find(
        (turn) =>
          turn.key === refValue ||
          turn.boundary?.id === refValue ||
          turn.rows.some((row) => row.id === refValue),
      );
      return found ?? null;
    }
    return refValue;
  }

  async function submitChatAction(
    call: (chatId: string, options: { clientIntentId: string; idempotencyKey: string }) => Promise<ActionSubmitResult>,
    actionType: string,
  ): Promise<ActionResult<string>> {
    const id = activeChatId.value;
    if (!id) return { ok: false, reason: 'No active chat' };
    const image = jobKindFor(actionType) === 'image';
    if (image ? failedActionRows.value.some(isImageAction) : failedTurnRows.value.length > 0) {
      // The paused group would hold this action forever; never drop an unsent
      // message on behalf of an unrelated action.
      const blocked: UiError = { message: COMPOSER_REASONS.failedAction, code: 'blocked' };
      actionError.value = blocked;
      return { ok: false, reason: blocked.message, error: blocked };
    }
    const intentId = prefixedId('intent');
    const options = buildActionOptions(intentId, id, actionType);
    actionError.value = null;
    let normalizedError: UiError | null = null;
    const fail = (ui: UiError): void => {
      const normalized = normalizeChatActionError(ui);
      normalizedError = normalized;
      health.noteError(normalized);
      // Another chat is open: only the caller tells of it.
      if (activeChatId.value !== id) return;
      actionError.value = normalized;
      if (normalized.code === 'busy' || normalized.status === 409) void resyncChat();
    };
    const result = await runStoreMutation(() => call(id, options), {
      onError: fail,
      onConflict: fail,
    });
    if (result.ok && (actionType === 'send' || actionType === 'regenerate')) {
      lastReplyRequest.value = { chatId: id, messageKey: result.value.messageKey };
    }
    return result.ok
      ? { ok: true, value: result.value.messageKey }
      : { ok: false, error: normalizedError ?? result.error };
  }

  /** R2: regenerate the primary reply of a turn (variants). */
  async function regeneratePrimary(
    turnRef?: TurnRef,
    direction?: string,
  ): Promise<ActionResult<string>> {
    const turn = resolveTurn(turnRef);
    if (!turn) return { ok: false, reason: 'No turn selected' };
    if (isGreetingBoundary(turn)) return { ok: false, reason: 'Greeting turns cannot be regenerated' };
    const payload = buildRegeneratePrimaryPayload(turn, direction);
    if (!payload) return { ok: false, reason: 'Turn has no boundary row' };
    return submitChatAction(
      (id, options) => sync.regenerateChat(id, payload, options),
      'regenerate',
    );
  }

  const swipePending = ref(false);

  const partyMemberIds = computed(() => (party.value?.members ?? []).map((member) => member.id));

  /** True when "next" on this row's last variant generates a new one (swipe). */
  function canSwipeVariant(rowId: string): boolean {
    if (answeredInPartyChat(rowId)) return false;
    const turn = turns.value.at(-1);
    return !versionBlocked() && !!turn && canGenerateVariant(turn, rowId, partyMemberIds.value);
  }

  /** In a party chat a message with another after it has been answered: it stays. */
  function answeredInPartyChat(rowId: string): boolean {
    return isPartyChat.value && rows.value.at(-1)?.id !== rowId;
  }

  function versionBlocked(): boolean {
    return (
      isGenerating.value ||
      swipePending.value ||
      outboxRowsForActiveChat().some((row) => row.state !== 'done')
    );
  }

  /** True for the reply of one party member on the newest turn. */
  function isRewritableReply(rowId: string): boolean {
    if (answeredInPartyChat(rowId)) return false;
    const turn = turns.value.at(-1);
    const row = turn?.tailRows.find((candidate) => candidate.id === rowId);
    return !!turn && !!row && canRewriteReply(turn, row, partyMemberIds.value);
  }

  /** Replies a second model is rewording now. */
  const rewordingRows = computed<ReadonlySet<string>>(
    () => new Set(liveDocs.value.filter((doc) => doc.kind === 'reword').map((doc) => doc.rewriteRowId ?? '')),
  );

  const hasRewordingModel = computed(
    () => Boolean(settingsStore.defaultConnectionForRole('reword.connection_id')),
  );

  /** A written reply of the last turn; the story did not go on from its words. */
  function canReword(rowId: string): boolean {
    const row = turns.value.at(-1)?.tailRows.find((candidate) => candidate.id === rowId);
    return !!row && row.role === 'assistant' && row.origin !== 'greeting' && row.text.trim() !== '';
  }

  /** Swipe: a new version of a member's reply, or of the turn's main reply. */
  async function swipeVariant(rowId: string): Promise<ActionResult<string>> {
    const rewrite = isRewritableReply(rowId);
    const turn = turns.value.at(-1);
    if (!turn || (rewrite ? versionBlocked() : !canSwipeVariant(rowId))) {
      return { ok: false, reason: 'A new version cannot be written here' };
    }
    const id = activeChatId.value;
    swipePending.value = true;
    try {
      // The members wait while the user tries versions.
      if (isPartyChat.value && id) await sync.partyRun.pause(id);
      if (activeChatId.value !== id) return { ok: false, reason: 'Another chat was opened' };
      if (!rewrite) return await regeneratePrimary(turn.key);
      return await submitChatAction(
        (id, options) => sync.regenerateChat(id, buildRewriteReplyPayload(rowId), options),
        'regenerate',
      );
    } finally {
      swipePending.value = false;
    }
  }

  /** Ask the rewording model for this reply. Returns what went wrong, or null. */
  async function rewordRow(rowId: string, direction: string): Promise<string | null> {
    const id = activeChatId.value;
    if (!id) return 'No chat is open.';
    try {
      await sync.rewordRow(id, rowId, direction.trim());
      return null;
    } catch (err) {
      return toUiError(err).message;
    }
  }

  async function compressedResult(work: Promise<CompressedTextView>): Promise<{ value?: CompressedTextView; error?: string }> {
    try {
      return { value: await work };
    } catch (err) {
      return { error: toUiError(err).message };
    }
  }

  /** The text older history sends in place of a message. */
  const readCompressed = (chatId: string, rowId: string) =>
    compressedResult(sync.chats.compressedText(chatId, rowId));
  /** Write it by hand; "" clears it. */
  const writeCompressed = (chatId: string, rowId: string, text: string) =>
    compressedResult(sync.chats.setCompressedText(chatId, rowId, text));

  /** R3: regenerate the party block of a turn. */
  async function regenerateParty(turnRef?: TurnRef): Promise<ActionResult<string>> {
    const turn = resolveTurn(turnRef);
    if (!turn) return { ok: false, reason: 'No turn selected' };
    if (isGreetingBoundary(turn)) return { ok: false, reason: 'Greeting turns cannot be regenerated' };
    const payload = buildRegeneratePartyPayload(turn);
    if (!payload) return { ok: false, reason: 'Turn has no row to keep before the party block' };
    return submitChatAction(
      (id, options) => sync.regenerateChat(id, payload, options),
      'regenerate',
    );
  }

  /** R4: regenerate the whole turn (main + party when enabled/present). */
  async function regenerateTurn(
    turnRef?: TurnRef,
    direction?: string,
  ): Promise<ActionResult<string>> {
    const turn = resolveTurn(turnRef);
    if (!turn) return { ok: false, reason: 'No turn selected' };
    if (isGreetingBoundary(turn)) return { ok: false, reason: 'Greeting turns cannot be regenerated' };
    const payload = buildRegenerateTurnPayload(turn, {
      hasEnabledParty: hasEnabledParty.value,
      direction,
    });
    if (!payload) return { ok: false, reason: 'Turn has no boundary row' };
    return submitChatAction(
      (id, options) => sync.regenerateChat(id, payload, options),
      'regenerate',
    );
  }

  /** R5: generate a reply on an empty (user-ended) tail. */
  async function generateReply(turnRef?: TurnRef): Promise<ActionResult<string>> {
    const turn = resolveTurn(turnRef);
    if (!turn) return { ok: false, reason: 'No turn selected' };
    if (isGreetingBoundary(turn)) {
      return { ok: false, reason: 'Generate reply is not available on a greeting turn' };
    }
    const payload = buildGenerateReplyPayload(turn);
    if (!payload) return { ok: false, reason: 'Generate reply is only available on an empty tail' };
    return submitChatAction(
      (id, options) => sync.regenerateChat(id, payload, options),
      'regenerate',
    );
  }

  /** Continue an eligible (assistant-ended) tail (`continue {}`). */
  async function continueTail(): Promise<ActionResult<string>> {
    if (!canContinue.value) return { ok: false, reason: 'Nothing to continue' };
    const payload = buildContinuePayload();
    return submitChatAction(
      (id, options) => sync.continueChat(id, payload, options),
      'continue',
    );
  }

  /** True when nothing of this chat is being written or waits to be. */
  const canGenerateParty = computed(
    () =>
      activeChatId.value !== null &&
      !isGenerating.value &&
      !outboxRowsForActiveChat().some((row) => row.state !== 'done' && row.state !== 'failed'),
  );

  /**
   * Out-of-turn party generation. `party {}` writes the party block of the turn
   * again (R3); with members, these reply after what the turn already has.
   */
  async function generateParty(memberIds: readonly string[] = []): Promise<ActionResult<string>> {
    if (isGenerating.value) return { ok: false, reason: 'Generation in progress' };
    const payload = buildPartyPayload(memberIds);
    return submitChatAction(
      (id, options) => sync.partyChat(id, payload, options),
      'party',
    );
  }

  /** One turn of the universe in a party chat, after its newest message. */
  async function askWorld(): Promise<ActionResult<string>> {
    if (isGenerating.value) return { ok: false, reason: 'Generation in progress' };
    return submitChatAction((id, options) => sync.partyChat(id, { world: true }, options), 'party');
  }

  // --- Images ----------------------------------------------------------------

  /** Chat `image` action with an explicit payload (validated server-side). */
  async function generateImage(payload: JsonObject): Promise<ActionResult<string>> {
    // It may wait behind other pictures, so it names its turn now. A message
    // still on its way has no turn yet: the picture follows it to the server.
    const sending = pendingSends.value[pendingSends.value.length - 1]?.messageKey;
    const turn = sending ? undefined : currentTurn.value?.boundary?.id;
    return submitChatAction(
      (id, options) =>
        sync.imageChat(id, turn ? { anchor_turn_id: turn, ...payload } : payload, { ...options, afterMessageKey: sending }),
      'image',
    );
  }

  /**
   * Regenerate an image (image.regenerate; images are not blocked by text
   * jobs). The result is a new variant; `inPlace` replaces the picture itself,
   * and the server keeps no copy of the old one.
   */
  async function regenerateImage(
    imageId: string,
    overrides: JsonObject = {},
    inPlace = false,
  ): Promise<ActionResult<string>> {
    const payload: JsonObject = { image_id: imageId };
    if (inPlace) payload.in_place = true;
    if (Object.keys(overrides).length > 0) payload.overrides = overrides;
    return submitChatAction(
      (id, options) => sync.imageRegenerateChat(id, payload, options),
      'image.regenerate',
    );
  }

  /** URL helper for an in-chat image: `/chats/{id}/images/{imageID}/bytes`. */
  function imageUrl(image: Pick<ImageRow, 'id'>, chatId?: string | null): string | null {
    const resolvedChatId = chatId ?? activeChatId.value;
    if (!resolvedChatId) return null;
    return routePath('chats.images.bytes', { id: resolvedChatId, imageID: image.id });
  }

  // --- Image row mutations (sync owns row mirroring; 409 -> resync) ---------

  const imageError = ref<UiError | null>(null);

  function clearImageError(): void {
    imageError.value = null;
  }

  /** Shared guarded image write: normalized error, 409 resync, success clears. */
  async function runImageMutation<T>(run: (chatId: string) => Promise<T>): Promise<T | null> {
    const id = activeChatId.value;
    if (!id) return null;
    imageError.value = null;
    const fail = (ui: UiError): void => {
      imageError.value = ui;
    };
    const conflict = (ui: UiError): void => {
      imageError.value = ui;
      void resyncChat();
    };
    const result = await runStoreMutation(() => run(id), {
      isCurrent: () => activeChatId.value === id,
      onSuccess: () => {
        imageError.value = null;
      },
      onError: fail,
      onConflict: conflict,
    });
    return result.ok ? result.value : null;
  }

  async function updateImage(
    imageId: string,
    body: ChatImageUpdateRequestStrict,
  ): Promise<ImageRow | null> {
    return runImageMutation((id) => sync.chats.updateImage(id, imageId, body));
  }

  async function deleteImage(imageId: string, expectedRevision: number): Promise<boolean> {
    const result = await runImageMutation(async (id) => {
      await sync.chats.deleteImage(id, imageId, { expected_revision: expectedRevision });
      return true;
    });
    return result === true;
  }

  async function deleteImageGroup(
    imageId: string,
    expectedRevision: number,
  ): Promise<string[] | null> {
    return runImageMutation(async (id) => {
      const res = await sync.chats.deleteImageGroup(id, imageId, {
        expected_revision: expectedRevision,
      });
      return Array.isArray(res.deleted_ids) ? res.deleted_ids : [];
    });
  }

  async function moveImage(
    imageId: string,
    body: ChatImageMoveRequestStrict,
  ): Promise<ImageRow | null> {
    return runImageMutation((id) => sync.chats.moveImage(id, imageId, body));
  }

  async function reanchorImage(
    imageId: string,
    body: ChatImageAnchorRequestStrict,
  ): Promise<ImageRow | null> {
    return runImageMutation((id) => sync.chats.reanchorImage(id, imageId, body));
  }

  // --- Settings / greeting / connection -------------------------------------

  /**
   * Patch chat settings (flat key map) with `expected_revision` CAS; `clear`
   * removes overrides back to inheritance. On conflict resyncs the snapshot.
   * Whoever waited for something first names the chat, as another may be open by now.
   */
  async function updateSettings(
    patch: JsonObject,
    opts: { clear?: string[]; expectedRevision?: number; chatId?: string } = {},
  ): Promise<ChatSettings | null> {
    const id = opts.chatId ?? activeChatId.value;
    if (!id) return null;
    const hasPatch = Object.keys(patch).length > 0;
    const clear = (opts.clear ?? []).map((key) => key.trim()).filter((key) => key.length > 0);
    if (!hasPatch && clear.length === 0) return settings.value;
    const body: ChatSettingsPatchRequestStrict = {
      expected_revision: opts.expectedRevision ?? settings.value?.revision ?? 0,
    };
    if (hasPatch) body.patch = patch;
    if (clear.length > 0) body.clear = clear;
    const fail = (ui: UiError): void => {
      recordChatError(ui);
    };
    const conflict = (ui: UiError): void => {
      recordChatError(ui);
      void resyncChat();
    };
    const result = await runStoreMutation(() => sync.chats.updateSettings(id, body), {
      isCurrent: () => activeChatId.value === id,
      onSuccess: () => {
        error.value = null;
      },
      onError: fail,
      onConflict: conflict,
    });
    return result.ok ? result.value : null;
  }

  async function setGreetingIndex(index: number): Promise<boolean> {
    const total = greetingList.value.length;
    if (total <= 0) return false;
    const clamped = clampGreetingIndex(index, total);
    const res = await updateSettings({ greeting_index: clamped });
    return res !== null;
  }

  /** Set the chat's connection override (null clears back to the profile chat.connection_id default). */
  async function setConnection(connectionId: string): Promise<boolean> {
    return (await updateSettings({ connection_id: connectionId.trim() })) !== null;
  }

  // --- Expressions ------------------------------------------------------------

  const expressionsObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync
              .observeRecord<ChatExpressionsResponse>('chat_expressions', id)
              .pipe(startWith(undefined))
          : of(undefined),
      ),
    ),
    { initialValue: undefined as RecordDoc<ChatExpressionsResponse> | undefined },
  );
  /** Who can show which feeling in the active chat (`chat_expressions` mirror). */
  const expressionSpeakers = computed(() => expressionsObs.value?.data.speakers ?? []);

  /** The pictures that replies show by id, not by the name of a feeling. */
  const chosenPictures = computed(() => expressionsObs.value?.data.chosen ?? []);

  const randomExpressions = computed(() => expressionsObs.value?.data.random === true);
  /** What the story put behind the messages, or null. */
  const background = computed(() => expressionsObs.value?.data.background ?? null);

  /** Without the list the chat simply shows no pictures, so a failure is silent. */
  async function loadExpressions(): Promise<void> {
    const id = activeChatId.value;
    if (!id) return;
    await runStoreMutation(() => sync.chats.expressionsList(id), {
      isCurrent: () => id === activeChatId.value,
    });
  }

  function expressionUrl(kind: string, entityId: string, mediaId: string): string {
    if (kind === CHAT_PICTURES) return imageUrl({ id: mediaId }) ?? '';
    return sync.media.assetBytesUrl(kind === 'universe' ? 'universes' : 'characters', entityId, mediaId);
  }

  // --- Party -----------------------------------------------------------------

  const partyLoading = ref(false);
  const partyError = ref<UiError | null>(null);
  const partyLoaded = ref(false);
  const partyObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id ? sync.observeRecord<Party>('party', id).pipe(startWith(undefined)) : of(undefined),
      ),
    ),
    {
      initialValue: undefined as RecordDoc<Party> | undefined,
      onError: (err: unknown) => {
        partyError.value = toUiError(err);
      },
    },
  );
  /** Active chat party roster from the shared `party` record mirror. */
  const party = computed<Party | null>(() => partyObs.value?.data ?? null);
  const hasEnabledParty = computed(
    () => party.value?.members?.some((member) => member.enabled) ?? false,
  );

  watch(partyObs, (doc) => {
    if (doc?.data) partyLoaded.value = true;
  });

  function clearPartyError(): void {
    partyError.value = null;
  }

  /** Whole-roster PUT with aggregate CAS; conflicts adopt the current server party. */
  async function updateParty(input: PartyPutRequestStrict): Promise<Party | null> {
    const id = activeChatId.value;
    if (!id) return null;
    partyError.value = null;
    const fail = (ui: UiError): void => {
      partyError.value = ui;
    };
    const conflict = (ui: UiError): void => {
      void loadParty(id);
      partyError.value = ui;
    };
    const result = await runStoreMutation(() => sync.chats.partyUpdate(id, input), {
      isCurrent: () => activeChatId.value === id,
      onSuccess: () => {
        partyError.value = null;
        partyLoaded.value = true;
      },
      onError: fail,
      onConflict: conflict,
    });
    return result.ok ? result.value : null;
  }

  /** Another name for a member in this chat; with `tell` a line about it joins the story. */
  async function renameMember(memberId: string, name: string, tell: boolean): Promise<UiError | null> {
    const id = activeChatId.value;
    const expected_revision = party.value?.revision;
    if (!id || expected_revision === undefined) return { message: 'The party is not loaded yet.', code: 'error' };
    const result = await runStoreMutation(() => sync.chats.partyRename(id, memberId, { expected_revision, name, tell }), {
      isCurrent: () => activeChatId.value === id,
      onConflict: () => void loadParty(id),
    });
    return result.ok ? null : (result.error ?? { message: 'The name could not be changed.', code: 'error' });
  }

  /** Delete the line about a new name; the member goes by the earlier one again. */
  function undoRename(rowId: string, memberId: string): Promise<boolean> {
    return changeRow(rowId, (id) => sync.chats.undoRename(id, rowId, memberId));
  }

  async function loadParty(chatIdArg?: string): Promise<Party | null> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return null;
    partyLoading.value = true;
    partyError.value = null;
    const fail = (ui: UiError): void => {
      partyError.value = ui;
    };
    const result = await runStoreMutation(() => sync.chats.partyGet(id), {
      isCurrent: () => id === activeChatId.value,
      onSuccess: (partyResult) => {
        if (partyResult) partyLoaded.value = true;
      },
      onError: fail,
      onConflict: fail,
    });
    if (id === activeChatId.value) partyLoading.value = false;
    return result.ok ? result.value : null;
  }

  // --- Context preview -------------------------------------------------------

  const contextPreview = ref<PromptContextResponse | null>(null);
  const contextRequest = createLatestRequest();

  /** Non-blocking context usage/block preview for the active chat (ContextBar). */
  async function loadContextPreview(chatIdArg?: string): Promise<PromptContextResponse | null> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return null;
    // The preview's panels name party members from the roster.
    if (!partyLoaded.value && id === activeChatId.value) void loadParty(id);
    return contextRequest.run(
      () => sync.chats.contextPreview(id),
      (res) => {
        contextPreview.value = res;
      },
      () => activeChatId.value === id,
    );
  }

  // The preview depends on rows, chat settings, and the effective connection;
  // reload it (debounced) after any of them change, but never mid-generation:
  // the settling job re-arms the reload.
  const CONTEXT_RELOAD_DEBOUNCE_MS = 600;
  const contextInputs = computed<string | null>(() => {
    const id = activeChatId.value;
    if (!id || loading.value) return null;
    if (activeTextJob.value) return `${id}|generating`;
    let revisions = 0;
    let updatedAt = 0;
    for (const row of rows.value) {
      revisions += row.revision;
      updatedAt = Math.max(updatedAt, row.updated_at);
    }
    const connectionId = selectedConnectionId.value ?? '';
    const last = rows.value[rows.value.length - 1]?.id ?? '';
    return [
      id,
      rows.value.length,
      last,
      revisions,
      updatedAt,
      settings.value?.revision ?? 0,
      connectionId,
      settingsStore.connections.find((entry) => entry.id === connectionId)?.revision ?? 0,
    ].join('|');
  });
  const reloadContextPreview = useDebounceFn((id: string) => {
    if (activeChatId.value !== id || activeTextJob.value) return;
    void loadContextPreview(id);
  }, CONTEXT_RELOAD_DEBOUNCE_MS);
  watch(contextInputs, (next, previous) => {
    const id = activeChatId.value;
    // First value for a chat: openChat owns the initial load.
    if (!id || next === null || previous === null || activeTextJob.value) return;
    void reloadContextPreview(id);
  });

  // --- Prompt payload preview ------------------------------------------------

  const payloadPreview = ref<PromptPayloadResponse | null>(null);
  const payloadRequest = createLatestRequest();

  /** Payload preview for the active chat (Context inspector, debug-gated). */
  async function loadPayloadPreview(
    input: PromptPayloadRequestStrict = {},
  ): Promise<PromptPayloadResponse | null> {
    const id = activeChatId.value;
    if (!id) return null;
    return payloadRequest.run(
      () => sync.chats.payloadPreview(id, input),
      (res) => {
        payloadPreview.value = res;
      },
    );
  }

  // --- Extension records/definitions (chat.context read-only viewer) --------

  const extensionsRequest = createLatestRequest();
  const extensionsLoaded = ref(false);

  const extensionDocsObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync.observeExtensions(id).pipe(startWith([] as ExtensionDoc[]))
          : of([] as ExtensionDoc[]),
      ),
    ),
    {
      initialValue: [] as ExtensionDoc[],
      onError: (err: unknown) => {
        extensionsRequest.error.value = toUiError(err);
      },
    },
  );
  type ExtensionsMeta = { definitions: unknown[]; layouts?: ExtensionLayoutView[]; pictures?: ExtensionPictureView[]; owners?: ExtensionOwnerView[] };
  const extensionDefinitionsObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync
              .observeRecord<ExtensionsMeta>('chat_extensions', id)
              .pipe(startWith(undefined as RecordDoc<ExtensionsMeta> | undefined))
          : of(undefined as RecordDoc<ExtensionsMeta> | undefined),
      ),
    ),
    {
      initialValue: undefined as RecordDoc<ExtensionsMeta> | undefined,
      onError: (err: unknown) => {
        extensionsRequest.error.value = toUiError(err);
      },
    },
  );

  /** Active chat extension data records projected to the wire record view. */
  const extensionRecords = computed<ExtensionRecordView[]>(() =>
    (extensionDocsObs.value ?? []).map((doc) => ({
      ext_uid: doc.extUid,
      namespace: doc.namespace,
      entry: doc.entry,
      value: doc.value,
      revision: doc.revision,
      created_at: doc.createdAt,
      updated_at: doc.updatedAt,
    })),
  );

  /** Active chat extension definition envelopes (`chat_extensions` mirror). */
  const extensionDefinitions = computed<unknown[]>(() => {
    const data = extensionDefinitionsObs.value?.data;
    return data && Array.isArray(data.definitions) ? data.definitions : [];
  });

  /** Displays that bring their own layout, filled in by the server. */
  const extensionLayouts = computed<ExtensionLayoutView[]>(() => extensionDefinitionsObs.value?.data?.layouts ?? []);

  /** The gallery pictures that image fields name. */
  const extensionPictures = computed<ExtensionPictureView[]>(() => extensionDefinitionsObs.value?.data?.pictures ?? []);
  /** The characters that brought a definition; the rest are the universe's. */
  const extensionOwners = computed<ExtensionOwnerView[]>(() => extensionDefinitionsObs.value?.data?.owners ?? []);

  /** Load extension definitions/records for a chat (`chats.extensions.list`). */
  async function loadExtensions(chatIdArg?: string): Promise<void> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return;
    await extensionsRequest.run(
      () => sync.chats.extensionsList(id),
      () => {
        extensionsLoaded.value = true;
      },
      () => activeChatId.value === id,
    );
  }

  // --- Commands --------------------------------------------------------------


  /**
   * Fire-and-forget server command text (`POST /chats/{id}/commands {text}`).
   * UI-local commands (`/search`, `/roll`, `/image`, `/party`) are handled by
   * the composer using store actions instead.
   */
  async function runCommand(text: string): Promise<CommandsResult | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const fail = (ui: UiError): void => {
      commandError.value = ui;
    };
    const result = await runStoreMutation(() => sync.chats.runCommand(id, { text }), {
      onSuccess: (res) => {
        if (res.kind === 'error') {
          commandError.value = {
            message: res.message ?? 'Command failed',
            code: 'command_error',
          };
        } else {
          commandError.value = null;
        }
      },
      onError: fail,
      onConflict: fail,
    });
    return result.ok ? result.value : null;
  }

  /**
   * Store a value the user edited, unless it changed since it was read. It goes
   * the way of a typed command, so it belongs to the newest message. Returns
   * what went wrong, or null.
   */
  async function setStoredValue(
    record: ExtensionRecordView,
    value: unknown,
    id = activeChatId.value,
  ): Promise<string | null> {
    if (!id) return 'No chat is open.';
    if (id === activeChatId.value && isGenerating.value) return 'Values can be edited once the reply is finished.';
    const text = `/store ${record.ext_uid} ${record.namespace} ${JSON.stringify(record.entry)} set --rev ${record.revision} ${JSON.stringify(value)}`;
    const result = await runStoreMutation(() => sync.chats.runCommand(id, { text }));
    void loadExtensions(id);
    if (result.ok) return result.value.kind === 'error' ? (result.value.message ?? 'Command failed') : null;
    return result.error.status === 409 ? 'It changed in the meantime. Here is the new value.' : result.error.message;
  }

  // --- Errors / misc clears --------------------------------------------------

  function clearError(): void {
    error.value = null;
  }

  /** Show a failure of a chat menu action where turn actions show theirs. */
  function reportActionError(ui: UiError): void {
    actionError.value = ui;
  }

  function clearActionError(): void {
    actionError.value = null;
  }

  return {
    // state
    activeChatId,
    chat,
    stored,
    settings,
    rows,
    images,
    liveDocs,
    chatJobs,
    chatHealth,
    loading,
    error,
    actionError,
    commandError,
    outOfSync,
    resyncNeeded,
    resyncing,
    saving,
    rowErrors,
    olderRowsLoading,
    olderImagesLoading,
    lastMediaError,
    lastMediaErrorOp,
    hasMoreRows,
    hasMoreImages,
    // projection
    turns,
    currentTurn,
    tailRows,
    tailState,
    isPartyChat,
    askWorld,
    canContinue,
    canGenerateReply,
    nextVariantIndex,
    canSwipeVariant,
    swipeVariant,
    isRewritableReply,
    canReword,
    hasRewordingModel,
    rewordingRows,
    rewordRow,
    readCompressed,
    writeCompressed,
    selectVariant,
    removeVariant,
    setRowHidden,
    jobErrorNotice,
    dismissJobError,
    retryLostReply,
    silentReplyNotice,
    partyActivity,
    // greeting
    greetingVariants: greetingList,
    greetingIndex,
    // composer
    draftText,
    pendingRestore,
    attemptRestore,
    connectionOverrideId,
    normalChatDefaultConnectionId,
    selectedConnectionId,
    connectionValidity,
    textJobs,
    activeTextJob,
    composerBusy,
    composerState,
    composerPhase,
    sendState,
    canSend,
    canStop,
    sendDisabledReason,
    isGenerating,
    pendingSends,
    sendSeq,
    // search
    searchQuery,
    searchHits,
    searching: searchRequest.loading,
    searchError: searchRequest.error,
    // party / context / media helpers
    party,
    partyLoading,
    partyError,
    partyLoaded,
    hasEnabledParty,
    loadParty,
    expressionSpeakers,
    chosenPictures,
    randomExpressions,
    background,
    loadExpressions,
    expressionUrl,
    updateParty,
    renameMember,
    undoRename,
    clearPartyError,
    contextPreview,
    contextLoading: contextRequest.loading,
    contextError: contextRequest.error,
    loadContextPreview,
    payloadPreview,
    payloadLoading: payloadRequest.loading,
    payloadError: payloadRequest.error,
    loadPayloadPreview,
    extensionRecords,
    extensionDefinitions,
    extensionLayouts,
    extensionPictures,
    extensionOwners,
    extensionsLoading: extensionsRequest.loading,
    extensionsError: extensionsRequest.error,
    extensionsLoaded,
    loadExtensions,
    imageUrl,
    imageError,
    clearImageError,
    updateImage,
    deleteImage,
    deleteImageGroup,
    moveImage,
    reanchorImage,
    // tokens
    // presence intent (ephemeral per-window keepalive reporting)
    recordChatPresenceInteraction,
    setChatPresenceVisible,
    clearChatPresence,
    reportCacheIntent,
    // lifecycle
    openChat,
    closeChat,
    resyncChat,
    refreshActive,
    resetChatLocalState,
    loadOlderRows,
    loadOlderImages,
    retryMedia,
    clearMediaError,
    // rows
    updateRow,
    deleteRow,
    deleteRowsRange,
    moveRow,
    branchFrom,
    searchChat,
    browseChat,
    searchBrowsing: browsing,
    searchHasMore: computed(() => searchCursor.value !== ''),
    clearSearch,
    // composer actions
    setDraft,
    addToDraft,
    clearDraft,
    acceptRestore,
    dismissRestore,
    send,
    sendBlockFor,
    stop,
    stopAndSend,
    // turn actions
    regeneratePrimary,
    regenerateParty,
    regenerateTurn,
    generateReply,
    continueTail,
    canGenerateParty,
    generateParty,
    // images
    generateImage,
    regenerateImage,
    // settings / greeting / connection / commands / tokens
    updateSettings,
    setGreetingIndex,
    branchWithVersion,
    setConnection,
    runCommand,
    setStoredValue,
    // error clears
    clearError,
    reportActionError,
    clearActionError,
    // outbox recovery
    failedActionRows,
    lastReplyRequest,
    retryFailedAction,
    discardFailedAction,
  };
});
