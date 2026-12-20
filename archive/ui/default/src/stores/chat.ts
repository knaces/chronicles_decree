import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import { useObservable } from '@vueuse/rxjs';
import { BehaviorSubject, of, switchMap, startWith, map } from 'rxjs';
import { sync } from '@/sync';
import type { ActionSubmitResult, ChatState } from '@/sync';
import type {
  ChatDoc,
  DraftDoc,
  ImageDoc,
  JobDoc,
  LiveDoc,
  RecordDoc,
  RowDoc,
} from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import type {
  AttemptErrorResponse,
  Chat,
  ChatBranchRequestStrict,
  ChatDeleteRequestStrict,
  ChatRowDeleteRangeRequestStrict,
  ChatRowDeleteRequestStrict,
  ChatRowEditRequestStrict,
  ChatRowMoveRequestStrict,
  ChatSearchHit,
  ChatSearchResponse,
  ChatSettings,
  ChatSettingsPatchRequestStrict,
  ChatStage,
  CommandsResult,
  Party,
  PartyPutRequestStrict,
  StarredCreateRequestStrict,
  StarredListResponse,
  StarredNote,
  StarredPatchRequestStrict,
  StarredReorderRequestStrict,
} from '../contracts/wire.generated';
import {
  buildContinuePayload,
  buildGenerateReplyPayload,
  buildPartyPayload,
  buildRegeneratePartyPayload,
  buildRegeneratePrimaryPayload,
  buildRegenerateTurnPayload,
  buildSendPayload,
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
  isTextJobKind,
  normalizeChatActionError,
  pendingSendFromOutboxRow,
  projectTurns,
  searchQueryParams,
  stepGreetingIndex,
  stepVariantIndex,
  variantsForRow,
} from './chat-core';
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
import { isConflictError, randomId, toUiError } from './helpers';
import { useChatLorebooksStore } from './chatLorebooks';
import { useChatsStore } from './chats';
import { useHealthStore } from './health';
import { useSessionStore } from './session';
import { useSettingsStore } from './settings';
import { withStepUp } from './step-up';
import type {
  ActionResult,
  ChatHealth,
  SearchQuery,
  SearchState,
  SendResult,
  UiError,
} from './types';

// Active chat store: canonical rows/images/live/jobs projected into turns and
// the live overlay, composer/draft state, and guarded actions. All shared data
// is read reactively from the Dexie mirror via sync observables; switching
// chats swaps one observable pipeline (old subscriptions are unsubscribed).

interface PendingSend {
  messageKey: string;
  chatId: string;
  /** Exact attempt text (draft is cleared/restored relative to this). */
  text: string;
  createdAt: number;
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

export type ComposerPhase =
  | 'idle'
  | 'sending'
  | 'running'
  | 'stopping'
  | 'stop_and_send_pending';

export type TurnRef = TurnVM | TurnAnchor | string | null | undefined;

export type PartyPutInput = Omit<PartyPutRequestStrict, 'expected_revision'> & {
  expected_revision?: number;
};

export type StarredPatchInput = Omit<StarredPatchRequestStrict, 'expected_revision'> & {
  expected_revision?: number;
};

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

  const chatDocObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync.observeChat(id).pipe(startWith(undefined as ChatDoc | undefined))
          : of(undefined as ChatDoc | undefined),
      ),
    ),
    {
      initialValue: undefined as ChatDoc | undefined,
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
  const stagesObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync
              .observeRecord<ChatStage[]>('chat_stages', id)
              .pipe(startWith(undefined as RecordDoc<ChatStage[]> | undefined))
          : of(undefined as RecordDoc<ChatStage[]> | undefined),
      ),
    ),
    {
      initialValue: undefined as RecordDoc<ChatStage[]> | undefined,
      onError: (err: unknown) => {
        error.value = toUiError(err);
      },
    },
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
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });
  const outboxRows = computed(() => outboxObs.value ?? []);

  // --- Canonical + derived projections --------------------------------------

  /** Active chat document (summary/info + settings snapshot) or null. */
  const chat = computed<ChatDoc | null>(() => chatDocObs.value ?? null);
  const settings = computed<ChatSettings | null>(() => chat.value?.settings ?? null);
  const rows = computed<Row[]>(() => rowsObs.value ?? []);
  const images = computed<ImageRow[]>(() => imagesObs.value ?? []);
  const liveDocs = computed<LiveDoc[]>(() => liveObs.value ?? []);
  const chatJobs = computed<JobDoc[]>(() => jobsObs.value ?? []);
  const stages = computed<ChatStage[]>(() => stagesObs.value?.data ?? []);

  const hasMoreRows = computed(() => chat.value?.has_more_rows ?? false);
  const hasMoreImages = computed(() => chat.value?.has_more_images ?? false);

  /** Turns = canonical rows grouped by boundary + live stage overlay + overlay stages. */
  const turns = computed<TurnVM[]>(() => projectTurns(rows.value, liveDocs.value, stages.value));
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
  const currentGreeting = computed<string>(() => greetingList.value[greetingIndex.value] ?? '');

  function variantsForTurnRow(turn: TurnVM, rowId: string) {
    return variantsForRow(turn, rowId);
  }

  /** R1/R6 stage candidate select/remove (type-checked through the store). */
  function nextVariantIndex(rowId: string, delta: -1 | 1): number | null {
    const turn = turns.value.find((candidate) =>
      candidate.tailRows.some((row) => row.id === rowId),
    );
    if (!turn) return null;
    const info = variantsForRow(turn, rowId);
    if (!info) return null;
    return stepVariantIndex(info, delta);
  }

  async function selectStageCandidate(stage: string, index: number): Promise<boolean> {
    const id = activeChatId.value;
    if (!id) return false;
    actionError.value = null;
    try {
      await withStepUp(() => sync.chats.selectStage(id, stage, { index }));
      return true;
    } catch (err) {
      const ui = normalizeChatActionError(err);
      actionError.value = ui;
      health.noteError(ui);
      if (ui.status === 409) void resyncChat();
      return false;
    }
  }

  async function removeStageCandidate(stage: string, index: number): Promise<boolean> {
    const id = activeChatId.value;
    if (!id) return false;
    actionError.value = null;
    try {
      await withStepUp(() => sync.chats.removeStageCandidate(id, stage, { index }));
      return true;
    } catch (err) {
      const ui = normalizeChatActionError(err);
      actionError.value = ui;
      health.noteError(ui);
      if (ui.status === 409) void resyncChat();
      return false;
    }
  }

  async function flushChatStages(): Promise<boolean> {
    const id = activeChatId.value;
    if (!id) return false;
    try {
      await withStepUp(() => sync.chats.flushStages(id));
      return true;
    } catch (err) {
      const ui = normalizeChatActionError(err);
      actionError.value = ui;
      health.noteError(ui);
      return false;
    }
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
    const id = settingsStore.defaultConnectionForRole('chat.connection_id');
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

  let draftWriteSeq = 0;
  let lastLocalDraft: { chatId: string; text: string; at: number; seq: number } | null = null;

  function reportPersistError(err: unknown): void {
    const ui = toUiError(err);
    health.noteError(ui);
  }

  /** Set the composer draft for the active chat (persists to Dexie immediately). */
  function setDraft(text: string): void {
    const id = activeChatId.value;
    if (!id) return;
    draftText.value = text;
    const seq = ++draftWriteSeq;
    lastLocalDraft = { chatId: id, text, at: Date.now(), seq };
    const write = text.length === 0 ? sync.clearDraft(id) : sync.setDraft(id, text);
    void write.catch((err: unknown) => reportPersistError(err));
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

  /** Clear another (inactive) chat's draft only when it still equals the attempt text. */
  async function clearDraftIfUnchanged(chatId: string, attemptText: string): Promise<void> {
    try {
      const current = await sync.getDraft(chatId);
      if (current === attemptText) await sync.clearDraft(chatId);
    } catch (err) {
      reportPersistError(err);
    }
  }

  async function restoreDraftIfEmpty(chatId: string, attemptText: string): Promise<void> {
    try {
      const current = await sync.getDraft(chatId);
      if (current.trim() === '') await sync.setDraft(chatId, attemptText);
    } catch (err) {
      reportPersistError(err);
    }
  }

  watch(draftEmissionObs, (emission) => {
    const id = activeChatId.value;
    if (!id || emission.chatId !== id) return;
    const local = lastLocalDraft && lastLocalDraft.chatId === id ? lastLocalDraft : null;
    const doc = emission.doc;
    if (local) {
      if (!doc) return; // local write in flight (or local clear echo)
      if (doc.text === local.text) return; // echo of our own write
      if (doc.updatedAt <= local.at) return; // stale snapshot older than local edit
    }
    const next = doc?.text ?? '';
    if (next !== draftText.value) draftText.value = next;
  });

  // --- Pending sends + outbox processing ------------------------------------

  const pendingSends = ref<PendingSend[]>([]);
  /** Monotonic bump after a new pending send is enqueued (re-pins the stream). */
  const sendSeq = ref(0);
  const reportedActionFailures = reactive(new Set<string>());
  /** messageKeys already tracked/processed in this window (prevents re-tracking). */
  const seenPendingKeys = new Set<string>();
  let processingOutbox = false;
  let outboxDirty = false;

  function registerPendingSend(messageKey: string, chatId: string, text: string): void {
    if (pendingSends.value.some((entry) => entry.messageKey === messageKey)) return;
    seenPendingKeys.add(messageKey);
    pendingSends.value = [
      ...pendingSends.value,
      { messageKey, chatId, text, createdAt: Date.now() },
    ];
    outboxDirty = true;
    void processOutbox();
    sendSeq.value += 1;
  }

  /** Rebuild pending-send tracking from unresolved outbox rows after reload. */
  function rehydratePendingSends(): void {
    const id = activeChatId.value;
    if (!id) return;
    let added = false;
    const next = [...pendingSends.value];
    for (const row of outboxRows.value) {
      if (seenPendingKeys.has(row.messageKey)) continue;
      const entry = pendingSendFromOutboxRow(row, id);
      if (!entry) continue;
      seenPendingKeys.add(entry.messageKey);
      if (next.some((candidate) => candidate.messageKey === entry.messageKey)) continue;
      next.push(entry);
      added = true;
    }
    if (added) {
      pendingSends.value = next;
      outboxDirty = true;
      void processOutbox();
    }
  }

  function removePendingSend(messageKey: string): void {
    pendingSends.value = pendingSends.value.filter((entry) => entry.messageKey !== messageKey);
  }

  function pendingSendForChat(chatId: string | null): PendingSend | null {
    if (!chatId) return null;
    return pendingSends.value.find((entry) => entry.chatId === chatId) ?? null;
  }

  const failedActionRows = computed(() => {
    const id = activeChatId.value;
    if (!id) return [];
    return outboxRows.value.filter(
      (row) =>
        row.state === 'failed' &&
        (row.chatId === id ||
          row.group === `chat:${id}:turn` ||
          row.group === `chat:${id}:cancel`),
    );
  });

  /** Requeue one failed outbox row (retry) and clear its reported error state. */
  async function retryFailedAction(seq: number): Promise<boolean> {
    const row = outboxRows.value.find((candidate) => candidate.seq === seq);
    if (row?.error?.code === 'step_up_required') {
      const verified = await useSessionStore().requireStepUp();
      if (!verified) return false;
    }
    if (row) {
      reportedActionFailures.delete(row.messageKey);
      // Let the refreshed pending outbox row rehydrate pending-send tracking.
      seenPendingKeys.delete(row.messageKey);
      removePendingSend(row.messageKey);
    }
    const ok = await sync.retryFailed(seq);
    if (!ok) return false;
    actionError.value = null;
    return true;
  }

  /** Permanently discard one failed outbox row (unblocks the group). */
  async function discardFailedAction(seq: number): Promise<boolean> {
    const row = outboxRows.value.find((candidate) => candidate.seq === seq);
    const ok = await sync.discardFailed(seq);
    if (!ok) return false;
    if (row) {
      reportedActionFailures.delete(row.messageKey);
      removePendingSend(row.messageKey);
    }
    actionError.value = null;
    return true;
  }

  async function handleAcceptedSend(entry: PendingSend): Promise<void> {
    if (entry.chatId === activeChatId.value) {
      const decision = evaluateDraftAfterSend('accepted', entry.text, draftText.value);
      if (decision.draft === 'clear') {
        setDraft('');
        pendingRestore.value = null;
      }
      return;
    }
    await clearDraftIfUnchanged(entry.chatId, entry.text);
  }

  async function handlePreSealFailureSend(entry: PendingSend, failure: UiError): Promise<void> {
    const normalized = normalizeChatActionError(failure);
    error.value = normalized;
    health.noteError(normalized);
    if (entry.chatId === activeChatId.value) {
      const decision = evaluateDraftAfterSend('pre-seal-failure', entry.text, draftText.value);
      if (decision.draft === 'restore') setDraft(entry.text);
      else if (decision.restoreChip) pendingRestore.value = { text: decision.restoreChip };
      return;
    }
    await restoreDraftIfEmpty(entry.chatId, entry.text);
  }

  async function processOutbox(): Promise<void> {
    if (processingOutbox) {
      outboxDirty = true;
      return;
    }
    processingOutbox = true;
    try {
      do {
        outboxDirty = false;
        const rowsNow = outboxRows.value;
        for (const entry of [...pendingSends.value]) {
          const row = rowsNow.find((candidate) => candidate.messageKey === entry.messageKey);
          const outcome = classifyPendingSendOutbox(row);
          if (outcome.kind === 'waiting') continue;
          removePendingSend(entry.messageKey);
          if (outcome.kind === 'accepted') {
            await handleAcceptedSend(entry);
          } else if (outcome.kind === 'pre-seal-failure') {
            reportedActionFailures.add(entry.messageKey);
            await handlePreSealFailureSend(entry, outcome.error);
          } else {
            // Sealed attempt: apply acceptance rules, then surface the error.
            reportedActionFailures.add(entry.messageKey);
            await handleAcceptedSend(entry);
            const normalized = normalizeChatActionError(outcome.error);
            error.value = normalized;
            health.noteError(normalized);
          }
        }
      } while (outboxDirty);
    } finally {
      processingOutbox = false;
    }
  }

  watch(
    outboxRows,
    () => {
      rehydratePendingSends();
      void processOutbox();
      scanOutboxForActionErrors();
    },
    { immediate: true },
  );

  // Re-scan when the active chat changes (failed rows may already exist).
  watch(activeChatId, () => {
    rehydratePendingSends();
    void processOutbox();
    scanOutboxForActionErrors();
  });

  function scanOutboxForActionErrors(): void {
    const id = activeChatId.value;
    if (!id) return;
    const group = `chat:${id}:turn`;
    for (const row of outboxRows.value) {
      if (row.group !== group) continue;
      if (row.state !== 'failed') continue;
      if (!row.actionType || row.actionType === 'cancel') continue;
      if (reportedActionFailures.has(row.messageKey)) continue;
      if (pendingSends.value.some((entry) => entry.messageKey === row.messageKey)) continue;
      reportedActionFailures.add(row.messageKey);
      const ui = normalizeChatActionError(row.error);
      actionError.value = ui;
      health.noteError(ui);
      if (ui.code === 'busy' || ui.status === 409) void resyncChat();
    }
  }

  function outboxRowsForActiveChat() {
    const id = activeChatId.value;
    if (!id) return [];
    const group = `chat:${id}:turn`;
    return outboxRows.value.filter((row) => row.group === group);
  }

  const composerBusy = computed<ComposerBusy>(() => {
    const id = activeChatId.value;
    const pending = pendingSendForChat(id) !== null;
    const outboxSend = outboxRowsForActiveChat().some(
      (row) =>
        row.actionType === 'send' &&
        (row.state === 'pending' || row.state === 'inflight'),
    );
    const active = activeTextJob.value;
    return deriveComposerBusy({
      activeJobState:
        active && (active.state === 'running' || active.state === 'queued')
          ? active.state
          : null,
      hasPendingSend: pending || outboxSend,
    });
  });

  const isGenerating = computed(() => composerBusy.value !== 'idle');

  const composerState = computed<ComposerState>(() =>
    deriveComposerState({
      draft: draftText.value,
      busy: composerBusy.value,
      blockReason: health.sendBlockReason(activeChatId.value),
      offlineBlocked: health.offlineThresholdReached,
      connection: connectionValidity.value,
    }),
  );

  const sendState = computed<ComposerSendState>(() => composerState.value.sendState);
  const canSend = computed(() => composerState.value.canSend);
  const canStop = computed(() => composerState.value.canStop);
  const sendDisabledReason = computed(() => composerState.value.sendDisabledReason);

  const composerPhase = computed<ComposerPhase>(() => {
    const id = activeChatId.value;
    const rowsGroup = outboxRowsForActiveChat();
    const cancelPending = outboxRows.value.some(
      (row) =>
        row.actionType === 'cancel' &&
        (row.chatId === id || (id !== null && row.group === `chat:${id}:turn`)) &&
        (row.state === 'pending' || row.state === 'inflight'),
    );
    const sendPending = rowsGroup.some(
      (row) =>
        row.actionType === 'send' &&
        (row.state === 'pending' || row.state === 'inflight'),
    );
    const active = activeTextJob.value;
    if (cancelPending && sendPending) return 'stop_and_send_pending';
    if (cancelPending) return 'stopping';
    if (active?.state === 'running') return 'running';
    if (sendPending || active?.state === 'queued') return 'sending';
    return 'idle';
  });

  const canContinue = computed(() => canContinueTail(tailState.value, isGenerating.value));
  const canGenerateReply = computed(() =>
    canGenerateReplyTail(tailState.value, isGenerating.value),
  );

  // --- Job error notice ------------------------------------------------------

  const dismissedErrorJobIds = reactive(new Set<string>());
  const jobErrorNotice = computed<JobErrorNotice | null>(() => {
    const errored = textJobs.value
      .filter((job) => job.state === 'error' && !dismissedErrorJobIds.has(job.id))
      .sort((a, b) => b.localUpdatedAt - a.localUpdatedAt);
    const job = errored[0];
    if (!job) return null;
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

  function dismissJobError(jobId?: string): void {
    const id = jobId ?? jobErrorNotice.value?.jobId;
    if (id) dismissedErrorJobIds.add(id);
  }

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

  function clearRowErrors(): void {
    rowErrors.value = {};
  }

  function resetTokenMeter(): void {
    tokenSeq++;
    tokenCount.value = null;
    tokenCounting.value = false;
    tokenError.value = null;
  }

  function resetChatLocalState(): void {
    error.value = null;
    actionError.value = null;
    commandError.value = null;
    commandResult.value = null;
    rowErrors.value = {};
    saving.value = {};
    olderRowsLoading.value = false;
    olderImagesLoading.value = false;
    outOfSync.value = false;
    resyncNeeded.value = false;
    resyncing.value = false;
    draftText.value = '';
    pendingRestore.value = null;
    lastLocalDraft = null;
    dismissedErrorJobIds.clear();
    reportedActionFailures.clear();
    searchQuery.value = '';
    searchHits.value = [];
    searchError.value = null;
    searching.value = false;
    starredLoading.value = false;
    starredError.value = null;
    partyLoading.value = false;
    partyError.value = null;
    resyncPromise = null;
    resyncChatId = null;
    resetTokenMeter();
  }

  function recordChatError(err: unknown): UiError {
    const ui = normalizeChatActionError(err);
    error.value = ui;
    health.noteError(ui);
    return ui;
  }

  // --- Open / close / resync -------------------------------------------------

  let resyncPromise: Promise<ChatState | null> | null = null;
  let resyncChatId: string | null = null;

  async function openChat(id: string): Promise<ChatState | null> {
    if (!id) return null;
    const switched = activeChatId.value !== id;
    if (switched) {
      activeChatId.value = id;
      chatId$.next(id);
      resetChatLocalState();
      health.markResyncing(id);
    }
    useChatLorebooksStore().invalidateChat(id);
    loading.value = true;
    error.value = null;
    try {
      const state = await withStepUp(() => sync.open(id));
      if (activeChatId.value !== id) return state;
      outOfSync.value = false;
      resyncNeeded.value = false;
      health.markResynced(id);
      void useChatsStore().recordLastChat(id);
      void settingsStore.ensureLoaded();
      void loadStarred(id);
      void loadParty(id);
      return state;
    } catch (err) {
      if (activeChatId.value === id) {
        const ui = recordChatError(err);
        outOfSync.value = true;
        resyncNeeded.value = true;
        health.setChatHealth(id, ui.network ? 'offline' : 'stale');
      }
      return null;
    } finally {
      if (activeChatId.value === id) loading.value = false;
    }
  }

  function closeChat(): void {
    const closingId = activeChatId.value;
    if (closingId) useChatLorebooksStore().invalidateChat(closingId);
    activeChatId.value = null;
    chatId$.next(null);
    resetChatLocalState();
  }

  async function resyncChat(): Promise<ChatState | null> {
    const id = activeChatId.value;
    if (!id) return null;
    if (resyncPromise && resyncChatId === id) return resyncPromise;
    resyncChatId = id;
    resyncing.value = true;
    health.markResyncing(id);
    const run = (async (): Promise<ChatState | null> => {
      try {
        const state = await withStepUp(() => sync.resync(id));
        if (activeChatId.value !== id) return state;
        outOfSync.value = false;
        resyncNeeded.value = false;
        error.value = null;
        health.markResynced(id);
        return state;
      } catch (err) {
        if (activeChatId.value === id) {
          const ui = recordChatError(err);
          outOfSync.value = true;
          resyncNeeded.value = true;
          health.setChatHealth(id, ui.network ? 'offline' : 'stale');
        }
        return null;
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

  /** Snapshot refresh + reload starred/party for the active chat. */
  async function refreshActive(): Promise<ChatState | null> {
    const state = await resyncChat();
    const id = activeChatId.value;
    if (id) {
      useChatLorebooksStore().invalidateChat(id);
      void loadStarred(id);
      void loadParty(id);
    }
    return state;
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
      const res = await withStepUp(() => sync.chats.loadOlderRows(id, before, limit));
      return res.rows;
    } catch (err) {
      recordChatError(err);
      return null;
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
      const res = await withStepUp(() => sync.chats.loadOlderImages(id, before, limit));
      return res.images;
    } catch (err) {
      recordChatError(err);
      return null;
    } finally {
      olderImagesLoading.value = false;
    }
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
    try {
      return await withStepUp(() => sync.chats.updateRow(id, rowId, body));
    } catch (err) {
      setRowError(rowId, normalizeChatActionError(err).message);
      return null;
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
    try {
      await withStepUp(() => sync.chats.deleteRow(id, rowId, body));
      return true;
    } catch (err) {
      setRowError(rowId, normalizeChatActionError(err).message);
      return false;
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
    try {
      await withStepUp(() => sync.chats.deleteRowsRange(id, body));
      return true;
    } catch (err) {
      recordChatError(err);
      return false;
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
    try {
      return await withStepUp(() => sync.chats.moveRow(id, rowId, body));
    } catch (err) {
      setRowError(rowId, normalizeChatActionError(err).message);
      return null;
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
    try {
      return await withStepUp(() => sync.chats.branch(id, body));
    } catch (err) {
      recordChatError(err);
      return null;
    }
  }

  // --- Search ----------------------------------------------------------------

  const searchQuery = ref('');
  const searchHits = ref<ChatSearchHit[]>([]);
  const searching = ref(false);
  const searchError = ref<UiError | null>(null);
  let searchSeq = 0;

  async function searchChat(
    query: string,
    opts: { limit?: number } = {},
  ): Promise<ChatSearchHit[] | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const trimmed = query.trim();
    searchQuery.value = trimmed;
    const seq = ++searchSeq;
    if (!trimmed) {
      searchHits.value = [];
      searchError.value = null;
      searching.value = false;
      return [];
    }
    searching.value = true;
    searchError.value = null;
    try {
      const queryParams = searchQueryParams({ q: trimmed, limit: opts.limit });
      const res = await withStepUp(() => sync.chats.search(id, queryParams));
      if (seq !== searchSeq) return res.hits;
      searchHits.value = res.hits;
      return res.hits;
    } catch (err) {
      if (seq === searchSeq) searchError.value = toUiError(err);
      return null;
    } finally {
      if (seq === searchSeq) searching.value = false;
    }
  }

  function clearSearch(): void {
    searchSeq++;
    searchQuery.value = '';
    searchHits.value = [];
    searchError.value = null;
    searching.value = false;
  }

  // --- Profile-wide and arbitrary-chat search helpers ------------------------

  function emptySearchState(query = ''): SearchState {
    return {
      query,
      hits: [],
      searching: false,
      error: null,
    };
  }

  const globalSearch = reactive<SearchState>(emptySearchState());
  const chatSearchStates = reactive<Record<string, SearchState>>({});
  let globalSearchSeq = 0;
  const chatSearchSeqs = new Map<string, number>();

  function getChatSearchState(chatId: string): SearchState {
    if (!chatSearchStates[chatId]) chatSearchStates[chatId] = emptySearchState();
    return chatSearchStates[chatId] as SearchState;
  }

  /** Profile-wide search (`GET /search`); results live in `globalSearch`. */
  async function searchGlobal(query: SearchQuery): Promise<ChatSearchResponse | null> {
    const seq = ++globalSearchSeq;
    globalSearch.query = query.q ?? '';
    globalSearch.searching = true;
    globalSearch.error = null;
    try {
      const res = await withStepUp(() => sync.searchGlobal(searchQueryParams(query)));
      if (seq !== globalSearchSeq) return res;
      globalSearch.hits = res.hits;
      return res;
    } catch (err) {
      if (seq === globalSearchSeq) globalSearch.error = toUiError(err);
      return null;
    } finally {
      if (seq === globalSearchSeq) globalSearch.searching = false;
    }
  }

  /** Search inside any chat id (`GET /chats/{id}/search`), independent of active chat. */
  async function searchInChat(
    chatId: string,
    query: SearchQuery,
  ): Promise<ChatSearchResponse | null> {
    if (!chatId) return null;
    const state = getChatSearchState(chatId);
    const seq = (chatSearchSeqs.get(chatId) ?? 0) + 1;
    chatSearchSeqs.set(chatId, seq);
    state.query = query.q ?? '';
    state.searching = true;
    state.error = null;
    try {
      const res = await withStepUp(() => sync.search(chatId, searchQueryParams(query)));
      if (chatSearchSeqs.get(chatId) !== seq) return res;
      state.hits = res.hits;
      return res;
    } catch (err) {
      if (chatSearchSeqs.get(chatId) === seq) state.error = toUiError(err);
      return null;
    } finally {
      if (chatSearchSeqs.get(chatId) === seq) state.searching = false;
    }
  }

  function clearGlobalSearch(): void {
    globalSearchSeq++;
    Object.assign(globalSearch, emptySearchState());
  }

  function clearChatSearch(chatId?: string): void {
    if (chatId !== undefined) {
      chatSearchSeqs.set(chatId, (chatSearchSeqs.get(chatId) ?? 0) + 1);
      delete chatSearchStates[chatId];
      chatSearchSeqs.delete(chatId);
      return;
    }
    for (const key of Object.keys(chatSearchStates)) {
      delete chatSearchStates[key];
    }
    chatSearchSeqs.clear();
  }

  // --- Send / stop / stop&send ----------------------------------------------

  function buildActionOptions(intentId: string, chatId: string, type: string) {
    return {
      clientIntentId: intentId,
      idempotencyKey: `chat:${chatId}:${type}:${intentId}`,
    };
  }

  /**
   * Queue a send for the active chat. Blocks empty/offline/blocked/running
   * states client-side (no rejected requests). Draft clears only on observed
   * 2xx/stream-start acceptance when unchanged; pre-seal 4xx restores it.
   */
  async function send(text?: string): Promise<SendResult> {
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
    const state = composerState.value.sendState;
    if (state !== 'text') {
      const reason = composerState.value.sendDisabledReason ?? `Cannot send in state "${state}"`;
      return { ok: false, reason };
    }

    const payload = buildSendPayload(trimmed);
    const intentId = randomId('intent');
    const options = buildActionOptions(intentId, id, 'send');
    error.value = null;
    try {
      const result: ActionSubmitResult = await sync.sendChat(id, payload, options);
      registerPendingSend(result.messageKey, id, attempt);
      outboxDirty = true;
      void processOutbox();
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
    try {
      const intentId = randomId('intent');
      // Separate cancel group: the turn group holds one inflight stream, so a
      // same-group cancel would wait for the running generation to finish.
      await sync.stopChat(id, {
        ...buildActionOptions(intentId, id, 'cancel'),
        group: `chat:${id}:cancel`,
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
   * stopAndSend intent (cancel stays queued behind the active stream; the
   * server starts the send on settle). Draft stays until accepted.
   */
  async function stopAndSend(text?: string): Promise<SendResult> {
    const id = activeChatId.value;
    if (!id) return { ok: false, reason: 'No active chat' };
    const attempt = text ?? draftText.value;
    const trimmed = attempt.trim();
    if (!trimmed) return { ok: false, reason: 'Message is empty' };
    const active = activeTextJob.value;
    if (!active || active.state === 'done') return send(attempt);
    const block = health.sendBlockReason(id);
    if (block) {
      error.value = { message: block, code: health.offlineThresholdReached ? 'offline' : 'blocked' };
      return { ok: false, reason: block, error: error.value };
    }
    const payload = buildSendPayload(trimmed);
    const intentId = randomId('intent');
    const options = buildActionOptions(intentId, id, 'send');
    error.value = null;
    try {
      const res = await sync.stopAndSendChat(id, payload, options);
      registerPendingSend(res.send.messageKey, id, attempt);
      outboxDirty = true;
      void processOutbox();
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
    const intentId = randomId('intent');
    const options = buildActionOptions(intentId, id, actionType);
    actionError.value = null;
    try {
      const result = await call(id, options);
      return { ok: true, value: result.messageKey };
    } catch (err) {
      const ui = normalizeChatActionError(err);
      actionError.value = ui;
      health.noteError(ui);
      if (ui.code === 'busy' || ui.status === 409) void resyncChat();
      return { ok: false, error: ui };
    }
  }

  /** R2: regenerate the primary reply of a turn (variants). */
  async function regeneratePrimary(turnRef?: TurnRef): Promise<ActionResult<string>> {
    const turn = resolveTurn(turnRef);
    if (!turn) return { ok: false, reason: 'No turn selected' };
    const payload = buildRegeneratePrimaryPayload(turn);
    if (!payload) return { ok: false, reason: 'Turn has no boundary row' };
    return submitChatAction(
      (id, options) => sync.regenerateChat(id, payload, options),
      'regenerate',
    );
  }

  /** R3: regenerate the party block of a turn. */
  async function regenerateParty(turnRef?: TurnRef): Promise<ActionResult<string>> {
    const turn = resolveTurn(turnRef);
    if (!turn) return { ok: false, reason: 'No turn selected' };
    const payload = buildRegeneratePartyPayload(turn);
    if (!payload) return { ok: false, reason: 'Turn has no row to keep before the party block' };
    return submitChatAction(
      (id, options) => sync.regenerateChat(id, payload, options),
      'regenerate',
    );
  }

  /** R4: regenerate the whole turn (main + party when enabled/present). */
  async function regenerateTurn(turnRef?: TurnRef): Promise<ActionResult<string>> {
    const turn = resolveTurn(turnRef);
    if (!turn) return { ok: false, reason: 'No turn selected' };
    const hasEnabledParty = party.value?.members?.some((member) => member.enabled) ?? false;
    const payload = buildRegenerateTurnPayload(turn, { hasEnabledParty });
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

  /** Out-of-turn party generation (`party {}`; R3 block, no per-member target). */
  async function generateParty(): Promise<ActionResult<string>> {
    if (isGenerating.value) return { ok: false, reason: 'Generation in progress' };
    const payload = buildPartyPayload();
    return submitChatAction(
      (id, options) => sync.partyChat(id, payload, options),
      'party',
    );
  }

  // --- Images ----------------------------------------------------------------

  /** Chat `image` action with an explicit payload (validated server-side). */
  async function generateImage(payload: JsonObject): Promise<ActionResult<string>> {
    return submitChatAction((id, options) => sync.imageChat(id, payload, options), 'image');
  }

  /** Regenerate an image (image.regenerate; images are not blocked by text jobs). */
  async function regenerateImage(
    imageId: string,
    overrides: JsonObject = {},
  ): Promise<ActionResult<string>> {
    const payload: JsonObject = { image_id: imageId };
    if (Object.keys(overrides).length > 0) payload.overrides = overrides;
    return submitChatAction(
      (id, options) => sync.imageRegenerateChat(id, payload, options),
      'image.regenerate',
    );
  }

  // --- Settings / greeting / connection -------------------------------------

  /**
   * Patch chat settings (flat key map) with `expected_revision` CAS; `clear`
   * removes overrides back to inheritance. On conflict resyncs the snapshot.
   */
  async function updateSettings(
    patch: JsonObject,
    opts: { clear?: string[]; expectedRevision?: number } = {},
  ): Promise<ChatSettings | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const hasPatch = Object.keys(patch).length > 0;
    const clear = (opts.clear ?? []).map((key) => key.trim()).filter((key) => key.length > 0);
    if (!hasPatch && clear.length === 0) return settings.value;
    const body: ChatSettingsPatchRequestStrict = {
      expected_revision: opts.expectedRevision ?? settings.value?.revision ?? 0,
    };
    if (hasPatch) body.patch = patch;
    if (clear.length > 0) body.clear = clear;
    try {
      const res = await withStepUp(() => sync.chats.updateSettings(id, body));
      error.value = null;
      return res;
    } catch (err) {
      const ui = recordChatError(err);
      if (isConflictError(ui)) void resyncChat();
      return null;
    }
  }

  async function setGreetingIndex(index: number): Promise<boolean> {
    const total = greetingList.value.length;
    if (total <= 0) return false;
    const clamped = clampGreetingIndex(index, total);
    const res = await updateSettings({ greeting_index: clamped });
    return res !== null;
  }

  /** Swipe greeting variant by delta (wraps). */
  async function stepGreeting(delta: -1 | 1): Promise<boolean> {
    const total = greetingList.value.length;
    if (total <= 1) return false;
    return setGreetingIndex(stepGreetingIndex(greetingIndex.value, total, delta));
  }

  /** Set the chat's connection override (null clears back to the profile chat.connection_id default). */
  async function setConnection(connectionId: string | null): Promise<boolean> {
    if (connectionId && connectionId.trim().length > 0) {
      const res = await updateSettings({ connection_id: connectionId.trim() });
      return res !== null;
    }
    const res = await updateSettings({}, { clear: ['connection_id'] });
    return res !== null;
  }

  // --- Party -----------------------------------------------------------------

  const partyLoading = ref(false);
  const partyError = ref<UiError | null>(null);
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

  async function loadParty(chatIdArg?: string): Promise<Party | null> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return null;
    partyLoading.value = true;
    partyError.value = null;
    try {
      return await withStepUp(() => sync.chats.partyGet(id));
    } catch (err) {
      if (id === activeChatId.value) partyError.value = toUiError(err);
      return null;
    } finally {
      if (id === activeChatId.value) partyLoading.value = false;
    }
  }

  /** Full PUT of the party roster/settings with expected_revision CAS. */
  async function updateParty(input: PartyPutInput): Promise<Party | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const body: PartyPutRequestStrict = {
      expected_revision: input.expected_revision ?? party.value?.revision ?? 0,
      user: input.user,
      members: input.members,
      order: input.order,
      response_mode: input.response_mode,
      universe_reaction: input.universe_reaction,
    };
    partyError.value = null;
    try {
      return await withStepUp(() => sync.chats.partyUpdate(id, body));
    } catch (err) {
      const ui = toUiError(err);
      partyError.value = ui;
      if (isConflictError(ui)) void loadParty(id);
      return null;
    }
  }

  // --- Starred lorebook notes ------------------------------------------------

  const starredLoading = ref(false);
  const starredError = ref<UiError | null>(null);
  const starredObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync.observeRecord<StarredListResponse>('starred', id).pipe(startWith(undefined))
          : of(undefined),
      ),
    ),
    {
      initialValue: undefined as RecordDoc<StarredListResponse> | undefined,
      onError: (err: unknown) => {
        starredError.value = toUiError(err);
      },
    },
  );

  function sortStarred(notes: StarredNote[]): StarredNote[] {
    return [...notes].sort(
      (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  }

  /** Active chat starred notes from the shared `starred` record mirror. */
  const starred = computed<StarredNote[]>(() =>
    sortStarred(starredObs.value?.data?.notes ?? []),
  );

  async function loadStarred(chatIdArg?: string): Promise<StarredNote[] | null> {
    const id = chatIdArg ?? activeChatId.value;
    if (!id) return null;
    starredLoading.value = true;
    starredError.value = null;
    try {
      const res = await withStepUp(() => sync.chats.starredList(id));
      return res.notes;
    } catch (err) {
      if (id === activeChatId.value) starredError.value = toUiError(err);
      return null;
    } finally {
      if (id === activeChatId.value) starredLoading.value = false;
    }
  }

  async function createStarred(payload: StarredCreateRequestStrict): Promise<StarredNote | null> {
    const id = activeChatId.value;
    if (!id) return null;
    starredError.value = null;
    try {
      const note = await withStepUp(() => sync.chats.starredCreate(id, payload));
      useChatLorebooksStore().invalidateChat(id);
      return note;
    } catch (err) {
      starredError.value = toUiError(err);
      return null;
    }
  }

  async function updateStarred(
    noteId: string,
    patch: StarredPatchInput,
  ): Promise<StarredNote | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const existing = starred.value.find((note) => note.id === noteId);
    const body: StarredPatchRequestStrict = {
      ...patch,
      expected_revision: patch.expected_revision ?? existing?.revision ?? 0,
    };
    starredError.value = null;
    try {
      const note = await withStepUp(() => sync.chats.starredUpdate(id, noteId, body));
      useChatLorebooksStore().invalidateChat(id);
      return note;
    } catch (err) {
      const ui = toUiError(err);
      starredError.value = ui;
      if (isConflictError(ui)) void loadStarred(id);
      return null;
    }
  }

  async function deleteStarred(noteId: string, expectedRevision?: number): Promise<boolean> {
    const id = activeChatId.value;
    if (!id) return false;
    const existing = starred.value.find((note) => note.id === noteId);
    const expected = expectedRevision ?? existing?.revision ?? 0;
    starredError.value = null;
    try {
      await withStepUp(() =>
        sync.chats.starredDelete(id, noteId, { expected_revision: expected }),
      );
      useChatLorebooksStore().invalidateChat(id);
      return true;
    } catch (err) {
      starredError.value = toUiError(err);
      return false;
    }
  }

  async function reorderStarred(ids: string[]): Promise<StarredNote[] | null> {
    const id = activeChatId.value;
    if (!id) return null;
    const body: StarredReorderRequestStrict = { ids };
    starredError.value = null;
    try {
      const res = await withStepUp(() => sync.chats.starredReorder(id, body));
      useChatLorebooksStore().invalidateChat(id);
      return res.notes;
    } catch (err) {
      starredError.value = toUiError(err);
      return null;
    }
  }

  // --- Commands --------------------------------------------------------------

  const commandResult = ref<CommandsResult | null>(null);

  /**
   * Fire-and-forget server command text (`POST /chats/{id}/commands {text}`).
   * UI-local commands (`/search`, `/roll`, `/image`, `/party`) are handled by
   * the composer using store actions instead.
   */
  async function runCommand(text: string): Promise<CommandsResult | null> {
    const id = activeChatId.value;
    if (!id) return null;
    try {
      const res = await withStepUp(() => sync.chats.runCommand(id, { text }));
      commandResult.value = res;
      if (res.kind === 'error') {
        commandError.value = {
          message: res.message ?? 'Command failed',
          code: 'command_error',
        };
      } else {
        commandError.value = null;
      }
      return res;
    } catch (err) {
      const ui = toUiError(err);
      commandError.value = ui;
      return null;
    }
  }

  // --- Token meter (debounced, sequence-guarded, no fabricated denominator) --

  const tokenCount = ref<number | null>(null);
  const tokenCounting = ref(false);
  const tokenError = ref<UiError | null>(null);
  let tokenSeq = 0;

  const runTokenCount = useDebounceFn(
    async (seq: number, text: string, connectionId: string | null) => {
      if (seq !== tokenSeq) return;
      try {
        const body: { texts: string[]; connection_id?: string } = { texts: [text] };
        if (connectionId) body.connection_id = connectionId;
        const res = await withStepUp(() => sync.prompting.tokens.count(body));
        if (seq !== tokenSeq) return;
        tokenCount.value = res.counts[0] ?? 0;
        tokenError.value = null;
      } catch (err) {
        if (seq !== tokenSeq) return;
        tokenCount.value = null;
        tokenError.value = toUiError(err);
      } finally {
        if (seq === tokenSeq) tokenCounting.value = false;
      }
    },
    300,
  );

  /** Debounced token count for the composer text; empty text clears the meter. */
  function countTokens(text: string, connectionId?: string | null): void {
    const seq = ++tokenSeq;
    if (text.trim().length === 0) {
      tokenCount.value = null;
      tokenError.value = null;
      tokenCounting.value = false;
      return;
    }
    const conn = connectionId === undefined ? selectedConnectionId.value : connectionId;
    tokenCounting.value = true;
    void runTokenCount(seq, text, conn ?? null);
  }

  function clearTokenMeter(): void {
    resetTokenMeter();
  }

  // --- Errors / misc clears --------------------------------------------------

  function clearError(): void {
    error.value = null;
  }

  function clearActionError(): void {
    actionError.value = null;
  }

  function clearCommandError(): void {
    commandError.value = null;
  }

  return {
    // state
    activeChatId,
    chat,
    settings,
    rows,
    images,
    liveDocs,
    chatJobs,
    stages,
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
    hasMoreRows,
    hasMoreImages,
    // projection
    turns,
    currentTurn,
    tailRows,
    tailState,
    canContinue,
    canGenerateReply,
    variantsForTurnRow,
    nextVariantIndex,
    selectStageCandidate,
    removeStageCandidate,
    flushChatStages,
    jobErrorNotice,
    dismissJobError,
    // greeting
    greetingVariants: greetingList,
    greetingIndex,
    currentGreeting,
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
    searching,
    searchError,
    globalSearch,
    chatSearchStates,
    getChatSearchState,
    // party / starred / commands
    party,
    partyLoading,
    partyError,
    starred,
    starredLoading,
    starredError,
    commandResult,
    // tokens
    tokenCount,
    tokenCounting,
    tokenError,
    // lifecycle
    openChat,
    closeChat,
    resyncChat,
    refreshActive,
    loadOlderRows,
    loadOlderImages,
    // rows
    updateRow,
    deleteRow,
    deleteRowsRange,
    moveRow,
    branchFrom,
    searchChat,
    clearSearch,
    searchGlobal,
    searchInChat,
    clearGlobalSearch,
    clearChatSearch,
    // composer actions
    setDraft,
    clearDraft,
    acceptRestore,
    dismissRestore,
    send,
    stop,
    stopAndSend,
    // turn actions
    regeneratePrimary,
    regenerateParty,
    regenerateTurn,
    generateReply,
    continueTail,
    generateParty,
    // images
    generateImage,
    regenerateImage,
    // settings / party / starred / commands / tokens
    updateSettings,
    setGreetingIndex,
    stepGreeting,
    setConnection,
    loadParty,
    updateParty,
    loadStarred,
    createStarred,
    updateStarred,
    deleteStarred,
    reorderStarred,
    runCommand,
    countTokens,
    clearTokenMeter,
    // error clears
    clearError,
    clearActionError,
    clearCommandError,
    clearRowErrors,
    // outbox recovery
    failedActionRows,
    retryFailedAction,
    discardFailedAction,
  };
});
