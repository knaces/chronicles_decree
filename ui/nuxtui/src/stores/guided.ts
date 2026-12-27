import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { until } from '@vueuse/core';
import { useObservable } from '@vueuse/rxjs';
import { firstValueFrom } from 'rxjs';
import { sync } from '@/sync';
import type { JobDoc, LiveDoc, OutboxRow, RecordDoc } from '@/sync';
import type { GuidedCatalogResponse, GuidedPreviewResponse } from '../contracts/wire.generated';
import { CHAT_STYLES } from '@/shared/chat-style';
import { prefixedId } from '@/shared/ids';
import { collectionKindForOwnerKind } from '@/shared/entity-kinds';
import { isGuidedWork } from '@/shared/jobs';
import { cloneValue, isRecord, jsonEqual, toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { createResourceLoader } from './resource';
import type { ActionResult, UiError } from './types';
import { draftKey, useDraftsStore } from './drafts';
import { useChatsStore } from './chats';
import { useChatLoreStore } from './chatLore';
import { useCollectionsStore } from './collections';
import { useLibraryStore } from './library';
import { useSettingsStore } from './settings';
import {
  GUIDED_CONNECTION_ROLE,
  GUIDED_GREETING_KIND,
  GUIDED_PREVIEW_DEBOUNCE_MS,
  applyGuidedMerges,
  buildGuidedBookContext,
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
  guidedKindAppliesToHost,
  guidedLandings,
  guidedSlot,
  guidedLorebookBundle,
  guidedReachableKinds,
  guidedResultSources,
  guidedWebSearchBlock,
  guidedScopeForKind,
  guidedSheetInput,
  guidedStartKind,
  freeName,
  guidedAboutOf,
  guidedAboutRecord,
  guidedGreetingText,
  guidedLoreEntry,
  GUIDED_CHARACTER_KIND,
  GUIDED_LORE_ENTRY_KIND,
  GUIDED_LOREBOOK_KIND,
  isGuidedHostStale,
  parseGuidedArtifactDraft,
  parseGuidedFitError,
  parseGuidedInvalidDetails,
  blankGuidedHostValue,
  guidedNewHostId,
  guidedNextKinds,
  guidedScopeLabel,
  guidedUniverseInput,
  isGuidedNewHost,
  resolveGuidedHostState,
  snapshotGuidedHost,
  universeValueFromCard,
  validateSchemaOverrideText,
  validateTemplateOverrideText,
} from './guided-helpers';
import type {
  GuidedAcceptedArtifact,
  GuidedBlockReason,
  GuidedBook,
  GuidedFitError,
  GuidedHostBinding,
  GuidedLanding,
  GuidedRewrite,
  GuidedHostDraftLike,
  GuidedHostEntityLike,
  GuidedHostSnapshot,
  GuidedHostState,
  GuidedHostValue,
  GuidedInvalidDetails,
  GuidedRequestPayload,
  GuidedRequestState,
  GuidedResultSource,
  GuidedSourceInput,
  GuidedStepInput,
  UniverseDraftValue,
} from './guided-helpers';

// Guided dialog store: catalog, bound host draft context (one projection for
// preview + card), debounced preview/fit, frozen session requests correlated
// to outbox action/job/live docs, editable artifact JSON + Accept, diagnostics,
// stale-host guard, and Finish. A session starts at one level (universe,
// scenario, greeting, character, lorebook) and may go on to the levels below it.
// Finish puts what was accepted into the open record's draft, whose own Save
// writes it; a record that does not exist yet is created from it.

/** What this window holds of a request; its progress is read from the mirror. */
/** How long a recovered draft waits for its record's editor; it opens read-only after. */
const RECORD_OPEN_MS = 5000;

interface GuidedCard {
  id: string;
  kind: string;
  stepIndex: number;
  brief: string;
  frozenBody: GuidedRequestPayload | null;
  idempotencyKey: string;
  outboxSeq?: number;
  outboxMessageKey?: string;
  /** Kept once known: the outbox drops finished rows after a while. */
  actionId: string | null;
  jobId: string | null;
  host: GuidedHostBinding | null;
  greetingTargetScenario: string | null;
  /** The greeting this rewrites; null for new ones. */
  rewrites: GuidedRewrite | null;
  /** The result as edited here, once it was. */
  editedJson?: string;
  draftError: string | null;
  accepted: boolean;
  /** The user said not to add it. */
  leftOut?: boolean;
  /** Name under which this result was saved to the library. */
  savedAs?: string;
  saving?: boolean;
  /** The request never reached the outbox. */
  submitError?: UiError;
  /** Cancelled here; the job's own end still counts. */
  cancelled?: boolean;
  /** One part of a document run: not listed with the drafts. */
  hidden?: boolean;
  /** A draft put together here, with no job of its own. */
  local?: Record<string, unknown>;
  recovered: boolean;
  createdAt: number;
}

export interface GuidedRequest extends GuidedCard {
  /** Put together here from parts; it has no request of its own to show. */
  assembled: boolean;
  artifactKind: string | null;
  state: GuidedRequestState;
  phase: string | null;
  retryAttempt: number | null;
  retryAfter: number | null;
  retryAtMs: number | null;
  artifact: Record<string, unknown> | null;
  /** Web pages behind the result: picked ones, then those the provider named. */
  sources: GuidedResultSource[];
  rawJson: string | null;
  draftJson: string;
  responseId: string | null;
  finishReason: string | null;
  diagnostics: GuidedInvalidDetails | null;
  error: UiError | null;
}

/** How one hidden request ended. */
export interface GuidedHiddenOutcome {
  state: 'done' | 'cancelled' | 'error';
  artifact: Record<string, unknown> | null;
  message: string;
  /** The model answered, but not with a usable result. */
  badResult: boolean;
  /** The answer hit the connection's output limit. */
  truncated: boolean;
}

export interface GuidedRequestResult {
  ok: boolean;
  requestId?: string;
  reason?: string;
  error?: UiError;
}

function defaultStepInput(kind: string): GuidedStepInput {
  return {
    kind,
    brief: '',
    connectionId: '',
    templateOverride: null,
    schemaOverride: null,
    greetingTargetScenario: '',
    greetingIndex: null,
    sources: [],
    webSearch: false,
    style: '',
  };
}

function mapJobState(state: string): GuidedRequestState | null {
  switch (state) {
    case 'queued':
      return 'queued';
    case 'running':
      return 'running';
    case 'done':
      return 'done';
    case 'cancelled':
      return 'cancelled';
    case 'error':
      return 'error';
    default:
      return null;
  }
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** How a request stands: the job's end first, then the outbox, then what runs. */
function requestOutcome(
  card: GuidedCard,
  row: OutboxRow | undefined,
  result: Record<string, unknown>,
  job: JobDoc | undefined,
  live: LiveDoc | undefined,
): { state: GuidedRequestState; error: UiError | null } {
  const jobState = job ? mapJobState(job.state) : null;
  if (job && jobState === 'error') {
    const outcome = job.outcome ?? undefined;
    const error: UiError = {
      message: textOf(job.error) ?? 'The draft could not be written.',
      code: textOf(job.code) ?? 'error',
      details: outcome && 'details' in outcome ? outcome.details : outcome,
    };
    const requestId = textOf(job.request_id);
    if (requestId) error.requestId = requestId;
    return { state: 'error', error };
  }
  if (jobState === 'done' || jobState === 'cancelled') return { state: jobState, error: null };
  if (row?.state === 'failed') return { state: 'error', error: toUiError(row.error) };
  if (result.kind === 'error') {
    const message = textOf(result.error) ?? 'The draft could not be written.';
    return { state: 'error', error: { message, code: textOf(result.code) ?? 'error' } };
  }
  if (card.submitError) return { state: 'error', error: card.submitError };
  if (card.cancelled || result.kind === 'cancelled') return { state: 'cancelled', error: null };
  if (result.kind === 'done') return { state: 'done', error: null };
  return { state: live ? 'running' : (jobState ?? 'queued'), error: null };
}

interface GuidedArtifactRowLike {
  kind: string;
  artifact: unknown;
  sources: unknown;
}

function guidedArtifactRowOf(artifacts: unknown): GuidedArtifactRowLike | null {
  if (!Array.isArray(artifacts)) return null;
  for (const entry of artifacts) {
    if (!isRecord(entry)) continue;
    if (entry.kind !== 'guided') continue;
    const row = entry.row;
    if (!isRecord(row)) continue;
    return {
      kind: typeof row.kind === 'string' ? row.kind : '',
      artifact: row.artifact,
      sources: row.sources,
    };
  }
  return null;
}

function hostMatch(binding: GuidedHostBinding | null, host: GuidedHostBinding | null): boolean {
  if (!binding || !host) return false;
  return binding.hostKind === host.hostKind && binding.hostId === host.hostId;
}

export const useGuidedStore = defineStore('guided', () => {
  const drafts = useDraftsStore();
  const collections = useCollectionsStore();
  const settings = useSettingsStore();

  // --- Dialog / host binding state ------------------------------------------
  const open = ref(false);
  const boundHost = ref<GuidedHostBinding | null>(null);
  const hostSnapshot = ref<GuidedHostSnapshot | null>(null);

  // --- Catalog state ---------------------------------------------------------
  const catalog = ref<GuidedCatalogResponse | null>(null);
  const catalogLoaded = ref(false);
  const catalogLoading = ref(false);
  const catalogError = ref<UiError | null>(null);
  const catalogLoader = createResourceLoader<GuidedCatalogResponse>({
    read: () => sync.guided.get(),
    state: {
      value: catalog,
      loaded: catalogLoaded,
      loading: catalogLoading,
      error: catalogError,
    },
    onSuccess: () => {
      ensurePathForHost();
    },
  });

  // --- Stepper / per-step inputs --------------------------------------------
  const stepInputs = ref<Record<string, GuidedStepInput>>({});
  const path = ref<string[]>([]);
  const activeIndex = ref(0);
  /** The level this session was opened at; the steps below it are optional. */
  const entryKind = ref('');

  // --- Session requests / accepted artifacts --------------------------------
  const cards = ref<GuidedCard[]>([]);
  const liveDocs = ref<Record<string, LiveDoc>>({});
  const acceptedArtifacts = ref<GuidedAcceptedArtifact[]>([]);

  // --- Preview state ---------------------------------------------------------
  const previewResult = ref<GuidedPreviewResponse | null>(null);
  const previewError = ref<UiError | null>(null);
  const previewFitError = ref<GuidedFitError | null>(null);
  const previewLoading = ref(false);
  const previewRequest = ref<GuidedRequestPayload | null>(null);
  let previewSeq = 0;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;

  const submitting = ref(false);
  /** Where the last finished drafts went; the editor showing them clears it. */
  const landed = ref<GuidedLanding | null>(null);
  /** The finished record is being created. */
  const saving = ref(false);

  // --- Observables (single sync facade; no Dexie here) ----------------------
  const jobDocs = useObservable(sync.observeJobs(), {
    initialValue: [] as JobDoc[],
  });
  const outboxRows = useObservable(sync.observeOutbox(), {
    initialValue: [] as OutboxRow[],
  });
  const catalogRecord = useObservable(
    sync.observeRecord<GuidedCatalogResponse>('guided', 'default'),
    {
      initialValue: undefined as RecordDoc<GuidedCatalogResponse> | undefined,
    },
  );

  // --- Host state / context --------------------------------------------------
  function entityForHost(binding: GuidedHostBinding): GuidedHostEntityLike | null {
    if (isGuidedNewHost(binding)) {
      return { value: blankGuidedHostValue(binding.hostKind), revision: null };
    }
    if (binding.hostKind === 'universe') {
      const card = collections.universes.find((entry) => entry.id === binding.hostId);
      if (!card) return null;
      return { value: universeValueFromCard(card), revision: card.revision };
    }
    const sheet = collections.characters.find((entry) => entry.id === binding.hostId);
    if (!sheet) return null;
    return { value: characterValueFromSheet(sheet), revision: sheet.revision };
  }

  function draftLikeForHost(binding: GuidedHostBinding): GuidedHostDraftLike | null {
    const state = drafts.get(draftKey(binding.hostKind, binding.hostId));
    if (!state) return null;
    return {
      value: state.value,
      revision: state.revision,
      expectedRevision: state.expectedRevision,
    };
  }

  const hostState = computed<GuidedHostState | null>(() => {
    const binding = boundHost.value;
    if (!binding) return null;
    return resolveGuidedHostState(
      binding,
      draftLikeForHost(binding),
      entityForHost(binding),
    );
  });

  const hostValue = computed<GuidedHostValue | null>(() => hostState.value?.value ?? null);
  /** A record finishing creates needs no open draft to land in. */
  const createsHost = computed<boolean>(() => isGuidedNewHost(boundHost.value));
  const hostHasDraft = computed<boolean>(
    () => createsHost.value || hostState.value?.hasDraft === true,
  );
  /** The host as finishing now would leave it. */
  const projectedValue = computed<GuidedHostValue | null>(() => {
    const binding = boundHost.value;
    const value = hostValue.value;
    return binding && value
      ? applyGuidedMerges(binding.hostKind, value, currentHostAccepted.value)
      : value;
  });
  const hostDraftPath = computed<string>(() =>
    boundHost.value
      ? draftKey(boundHost.value.hostKind, boundHost.value.hostId)
      : '',
  );

  // --- Catalog derivations ---------------------------------------------------
  const scopes = computed(() => catalog.value?.scopes ?? []);

  const startKind = computed<string>(() =>
    guidedStartKind(catalog.value, boundHost.value?.hostKind ?? null),
  );

  const activeKind = computed<string>(() => path.value[activeIndex.value] ?? '');

  const activeScope = computed(() => guidedScopeForKind(catalog.value, activeKind.value));

  const activeKindAvailable = computed<boolean>(() => {
    const kind = activeKind.value;
    if (!kind || !guidedScopeForKind(catalog.value, kind)) return false;
    return guidedKindAppliesToHost(
      catalog.value,
      boundHost.value?.hostKind ?? null,
      kind,
    );
  });

  /** The levels right below the current one, to continue with. */
  const nextSteps = computed(() =>
    guidedNextKinds(catalog.value, activeKind.value).map((kind) => ({
      kind,
      label: guidedScopeLabel(catalog.value, kind),
    })),
  );

  const stepList = computed(() =>
    path.value.map((kind) => ({
      kind,
      label:
        catalog.value?.scopes.find((scope) => scope.kind === kind)?.label ?? kind,
    })),
  );

  // --- Per-step inputs -------------------------------------------------------
  const activeInput = computed<GuidedStepInput>(() => {
    const kind = activeKind.value;
    const existing = kind ? stepInputs.value[kind] : undefined;
    return existing ?? defaultStepInput(kind);
  });

  function ensureStepInput(kind: string): GuidedStepInput {
    if (!kind) return defaultStepInput('');
    const existing = stepInputs.value[kind];
    if (existing) return existing;
    const created = defaultStepInput(kind);
    stepInputs.value = { ...stepInputs.value, [kind]: created };
    return stepInputs.value[kind] ?? created;
  }

  function patchStepInput(kind: string, patch: Partial<GuidedStepInput>): void {
    if (!kind) return;
    const base = ensureStepInput(kind);
    stepInputs.value = {
      ...stepInputs.value,
      [kind]: { ...base, ...patch, kind },
    };
  }

  // --- Connections -----------------------------------------------------------
  const chatConnections = computed(() => settings.chatConnections ?? []);
  const settingsLoaded = computed<boolean>(() => settings.loaded === true);
  const settingsLoading = computed<boolean>(() => settings.loading === true);
  const settingsError = computed<UiError | null>(() => settings.error ?? null);

  const resolvedDefaultConnectionId = computed<string>(() =>
    settings.chatConnectionFor(GUIDED_CONNECTION_ROLE),
  );

  const activeConnectionId = computed<string>(() => {
    const raw = activeInput.value.connectionId || resolvedDefaultConnectionId.value;
    if (!raw) return '';
    const match = chatConnections.value.find(
      (connection) => connection.id === raw && connection.type === 'chat',
    );
    return match ? match.id : '';
  });

  const connectionOptions = computed(() => guidedConnectionOptions(chatConnections.value));

  const connectionWarning = computed<string | null>(() =>
    guidedConnectionWarning(
      settingsLoaded.value,
      chatConnections.value,
      resolvedDefaultConnectionId.value,
    ),
  );

  // --- Research: web pages, pasted text, the provider's own search -----------
  const researchStep = computed<boolean>(() => activeScope.value?.research === true);

  const webSearchBlock = computed<string | null>(() => {
    const apiId = chatConnections.value.find(
      (connection) => connection.id === activeConnectionId.value,
    )?.api_id;
    return guidedWebSearchBlock(
      settings.apis.find((api) => api.id === apiId)?.protocol,
      catalog.value?.web_search_protocols ?? [],
    );
  });

  const webSearchActive = computed<boolean>(
    () => researchStep.value && activeInput.value.webSearch && webSearchBlock.value === null,
  );

  /** The styles of chat this step can be written for. */
  const styles = computed<string[]>(() => activeScope.value?.styles ?? []);

  // --- Host context projection (ONE consumer for preview and generation) ----
  const greetingScenarioOptions = computed<string[]>(() =>
    guidedGreetingScenarioOptions(boundHost.value?.hostKind ?? null, projectedValue.value),
  );

  const isGreetingStep = computed<boolean>(() => activeKind.value === GUIDED_GREETING_KIND);

  /** The greeting being rewritten; null when new ones are written. */
  const rewriteOriginal = computed<string | null>(() =>
    isGreetingStep.value
      ? guidedGreetingText(
          boundHost.value?.hostKind,
          hostValue.value,
          activeInput.value.greetingTargetScenario,
          activeInput.value.greetingIndex,
        )
      : null,
  );

  const activeContext = computed<string>(() => {
    const binding = boundHost.value;
    if (binding?.book) return buildGuidedBookContext(binding.book);
    const kind = activeKind.value;
    // A lower level builds on what was accepted above it a moment ago.
    const value = kind === entryKind.value ? hostValue.value : projectedValue.value;
    if (!binding || !value || !kind) return '';
    if (!activeKindAvailable.value) return '';
    return buildGuidedHostContext(binding.hostKind, value, {
      kind,
      path: path.value.slice(0, activeIndex.value + 1),
      hostId: binding.hostId,
      targetScenario: isGreetingStep.value
        ? activeInput.value.greetingTargetScenario || null
        : null,
      greetingIndex: isGreetingStep.value ? activeInput.value.greetingIndex : null,
    });
  });

  // --- Instructions and result format: as in Settings until edited here ------
  const defaultTemplate = computed<string>(
    () => catalog.value?.templates[activeKind.value] ?? '',
  );
  const defaultSchema = computed<string>(() => {
    const schema = catalog.value?.schemas[activeKind.value];
    return schema ? JSON.stringify(schema, null, 2) : '';
  });
  const templateText = computed<string>(
    () => activeInput.value.templateOverride ?? defaultTemplate.value,
  );
  const schemaText = computed<string>(
    () => activeInput.value.schemaOverride ?? defaultSchema.value,
  );

  const activeTemplateError = computed<string | null>(() =>
    validateTemplateOverrideText(activeInput.value.templateOverride),
  );

  const activeSchemaError = computed<string | null>(() =>
    validateSchemaOverrideText(activeInput.value.schemaOverride),
  );

  /**
   * Shared payload builder: preview and card generation read this exact object
   * (same context string, same optional keys, unset optionals omitted).
   */
  const activePayload = computed<GuidedRequestPayload>(() =>
    buildGuidedPayload({
      kind: activeKind.value,
      brief: activeInput.value.brief,
      connectionId: activeConnectionId.value,
      templateOverride: activeInput.value.templateOverride,
      schemaOverride: activeInput.value.schemaOverride,
      context: activeContext.value,
      sources: researchStep.value ? activeInput.value.sources : [],
      webSearch: webSearchActive.value,
      style: styles.value.length > 0 ? activeInput.value.style : '',
    }),
  );

  // --- Stale host / merge validation ----------------------------------------
  const staleHost = computed<boolean>(() => {
    const binding = boundHost.value;
    const snapshot = hostSnapshot.value;
    if (!binding) return false;
    if (!snapshot) return true;
    return isGuidedHostStale(snapshot, hostState.value);
  });

  function requestMatchesHost(request: GuidedRequest, binding: GuidedHostBinding | null): boolean {
    return hostMatch(binding, request.host);
  }

  const currentHostAccepted = computed<GuidedAcceptedArtifact[]>(() => {
    const binding = boundHost.value;
    if (!binding) return [];
    return acceptedArtifacts.value.filter((item) => hostMatch(binding, item.host));
  });

  const mergeIssues = computed(() => {
    const binding = boundHost.value;
    if (!binding) return [];
    return computeGuidedMergeIssues(binding.hostKind, hostValue.value, currentHostAccepted.value);
  });

  // --- Requests / live tracking ----------------------------------------------
  function describeRequest(card: GuidedCard): GuidedRequest {
    const row = (outboxRows.value ?? []).find(
      (entry) =>
        (card.outboxSeq !== undefined && entry.seq === card.outboxSeq) ||
        entry.messageKey === (card.outboxMessageKey || card.idempotencyKey),
    );
    const result = isRecord(row?.result) ? row.result : {};
    let actionId = textOf(row?.actionId) ?? textOf(result.actionId) ?? card.actionId;
    let jobId = textOf(row?.jobId) ?? textOf(result.jobId) ?? card.jobId;
    const jobs = jobDocs.value ?? [];
    const job =
      jobs.find((entry) => entry.id === jobId) ??
      jobs.find(
        (entry) =>
          actionId !== null &&
          entry.action_id === actionId &&
          isGuidedWork(entry.kind, entry.owner?.kind),
      );
    jobId = job?.id ?? jobId;
    actionId = job?.action_id || actionId;
    const live = jobId ? liveDocs.value[jobId] : undefined;

    const { state, error } = card.local
      ? { state: 'done' as const, error: null }
      : requestOutcome(card, row, result, job, live);
    const found = guidedArtifactRowOf(job?.artifacts) ?? guidedArtifactRowOf(live?.artifacts);
    const artifact = card.local ?? (isRecord(found?.artifact) ? found.artifact : null);
    const rawJson = artifact ? JSON.stringify(artifact, null, 2) : null;
    const diagnostics = parseGuidedInvalidDetails(error?.details);
    const outcome = job?.outcome ?? (isRecord(result.outcome) ? result.outcome : null);
    const ended = diagnostics ?? (state === 'done' ? outcome : null);
    const waiting =
      job?.retry_after || !live?.throttled
        ? { attempt: job?.retry_attempt, after: job?.retry_after, at: job?.localUpdatedAt }
        : {
            attempt: live.throttled.attempt,
            after: live.throttled.retryAfter,
            at: live.updatedAt,
          };
    return {
      ...card,
      actionId,
      jobId,
      state,
      error,
      diagnostics,
      artifact,
      sources: guidedResultSources(found?.sources),
      artifactKind: card.local ? card.kind : artifact ? found?.kind || null : null,
      rawJson,
      assembled: card.local !== undefined,
      draftJson: card.editedJson ?? rawJson ?? '',
      phase: textOf(job?.phase),
      retryAttempt: waiting.attempt ?? null,
      retryAfter: waiting.after ?? null,
      retryAtMs: waiting.after ? (waiting.at ?? Date.now()) + waiting.after * 1000 : null,
      responseId: textOf(ended?.response_id),
      finishReason: textOf(ended?.finish_reason),
    };
  }

  const requests = computed<GuidedRequest[]>(() => cards.value.map(describeRequest));

  function patchCard(id: string, patch: Partial<GuidedCard>): void {
    cards.value = cards.value.map((card) => (card.id === id ? { ...card, ...patch } : card));
  }

  const liveRequest = computed<GuidedRequest | null>(
    () =>
      requests.value.find(
        (request) => request.state === 'queued' || request.state === 'running',
      ) ?? null,
  );
  const hasLiveRequest = computed<boolean>(() => liveRequest.value !== null);
  /** The requests listed as drafts. */
  const drafted = computed<GuidedRequest[]>(() => requests.value.filter((request) => !request.hidden));

  // --- Preview fit block -----------------------------------------------------
  const previewFitBlockMessage = computed<string | null>(() => {
    if (previewFitError.value) return previewFitError.value.message;
    if (previewError.value) return `Preview failed: ${previewError.value.message}`;
    if (previewResult.value && previewResult.value.fits === false) {
      return previewResult.value.reason || 'Guided prompt does not fit.';
    }
    return null;
  });

  // --- Explicit disabled reasons --------------------------------------------
  const generateBlockReason = computed<GuidedBlockReason | null>(() =>
    computeGuidedGenerateBlockReason({
      catalogLoaded: catalogLoaded.value,
      catalogLoading: catalogLoading.value,
      catalogError: catalogError.value,
      kind: activeKind.value,
      kindAvailable: activeKindAvailable.value,
      hasBoundHost: boundHost.value !== null,
      hostKind: boundHost.value?.hostKind ?? null,
      hasHostValue: hostValue.value !== null,
      hasContext: activeContext.value.length > 0,
      isGreetingStep: isGreetingStep.value,
      connectionId: activeConnectionId.value,
      connectionCount: chatConnections.value.length,
      brief: activeInput.value.brief,
      templateError: activeTemplateError.value,
      schemaError: activeSchemaError.value,
      greetingTarget: activeInput.value.greetingTargetScenario,
      greetingScenarioOptions: greetingScenarioOptions.value,
      fitBlockMessage: previewFitBlockMessage.value,
      scenarioBlockMessage:
        activeKind.value === 'scenario' &&
        boundHost.value !== null &&
        boundHost.value.hostKind !== 'universe'
          ? 'Scenario results require a universe host.'
          : null,
      liveCard: hasLiveRequest.value,
    }),
  );

  const hostDrafts = computed(() =>
    drafted.value.filter(
      (request) =>
        request.state === 'done' &&
        request.artifact !== null &&
        requestMatchesHost(request, boundHost.value),
    ),
  );

  /**
   * Finished drafts that finishing adds although nobody chose them: every one
   * not left out. Where only one fits, the kept one, else the newest.
   */
  const pendingResults = computed<GuidedRequest[]>(() => {
    const taken = new Set(
      hostDrafts.value.filter((draft) => draft.accepted).map((draft) => guidedSlot(draft)),
    );
    const pending: GuidedRequest[] = [];
    for (const draft of [...hostDrafts.value].reverse()) {
      if (draft.accepted || draft.draftError) continue;
      const slot = guidedSlot(draft);
      if (slot && taken.has(slot)) continue;
      taken.add(slot);
      if (!draft.leftOut) pending.unshift(draft);
    }
    return pending;
  });

  /** Finished drafts that finishing would drop. */
  const unaddedDrafts = computed<GuidedRequest[]>(() =>
    hostDrafts.value.filter(
      (draft) =>
        !draft.accepted && draft.savedAs === undefined && !pendingResults.value.includes(draft),
    ),
  );

  const finishBlockReason = computed<GuidedBlockReason | null>(() =>
    computeGuidedFinishBlockReason({
      hasBoundHost: boundHost.value !== null,
      writing:
        liveRequest.value !== null && requestMatchesHost(liveRequest.value, boundHost.value),
      acceptedCount: currentHostAccepted.value.length + pendingResults.value.length,
      hasHostDraft: hostHasDraft.value,
      hostValueAvailable: hostValue.value !== null,
      staleHost: staleHost.value,
      mergeIssues: mergeIssues.value,
    }),
  );

  // --- Catalog loading -------------------------------------------------------
  /** Every step the host can reach is open at once; the current one is kept. */
  function ensurePathForHost(): void {
    const current = path.value[activeIndex.value];
    const next = guidedReachableKinds(
      catalog.value,
      boundHost.value?.hostKind ?? null,
      entryKind.value,
    );
    if (!jsonEqual(next, path.value)) path.value = next;
    activeIndex.value = Math.max(0, next.indexOf(current ?? ''));
  }

  function applyCatalog(data: GuidedCatalogResponse): void {
    if (catalog.value && jsonEqual(catalog.value, data)) {
      catalogLoaded.value = true;
      catalogError.value = null;
      ensurePathForHost();
      return;
    }
    catalog.value = data;
    catalogLoaded.value = true;
    catalogError.value = null;
    ensurePathForHost();
  }

  function loadCatalog(force = false): Promise<void> {
    return catalogLoader.load(force);
  }

  function retryCatalog(): Promise<void> {
    return loadCatalog(true);
  }

  function retryConnections(): Promise<void> {
    return settings.refresh();
  }

  function init(): Promise<void> {
    ensurePathForHost();
    return Promise.all([loadCatalog(), settings.ensureLoaded(), settings.loadApis()]).then(() => {
      ensurePathForHost();
    });
  }

  // --- Stepper actions -------------------------------------------------------
  function selectStep(kind: string): void {
    const index = path.value.indexOf(kind);
    if (index < 0) return;
    activeIndex.value = index;
  }

  function back(): void {
    if (activeIndex.value > 0) activeIndex.value -= 1;
  }

  function setBrief(brief: unknown): void {
    patchStepInput(activeKind.value, { brief: typeof brief === 'string' ? brief : '' });
  }

  function setConnectionId(connectionId: unknown): void {
    patchStepInput(activeKind.value, {
      connectionId: typeof connectionId === 'string' ? connectionId : '',
    });
  }

  /** Text equal to the default is no edit, and goes on following Settings. */
  function editOf(text: unknown, standard: string): string | null {
    return typeof text === 'string' && text !== standard ? text : null;
  }

  function setTemplateOverride(text: unknown): void {
    patchStepInput(activeKind.value, { templateOverride: editOf(text, defaultTemplate.value) });
  }

  function setSchemaOverride(text: unknown): void {
    patchStepInput(activeKind.value, { schemaOverride: editOf(text, defaultSchema.value) });
  }

  /** The style of chat to write for; empty for none in particular. */
  function setStyle(style: unknown): void {
    patchStepInput(activeKind.value, { style: CHAT_STYLES.find((known) => known === style) ?? '' });
  }

  function setGreetingTarget(scenario: unknown): void {
    patchStepInput(activeKind.value, {
      greetingTargetScenario: typeof scenario === 'string' ? scenario : '',
    });
  }

  // --- Research actions ------------------------------------------------------
  const pageLoading = ref(false);
  const pageError = ref<UiError | null>(null);

  function setWebSearch(on: boolean): void {
    patchStepInput(activeKind.value, { webSearch: on });
  }

  function addSource(kind: string, source: Omit<GuidedSourceInput, 'id'>): void {
    patchStepInput(kind, {
      sources: [...ensureStepInput(kind).sources, { ...source, id: prefixedId('guided-source') }],
    });
  }

  /** Read one page through the server and add its text to this step. */
  async function readPage(url: string): Promise<boolean> {
    const address = url.trim();
    if (!address || pageLoading.value) return false;
    const kind = activeKind.value;
    const host = boundHost.value;
    pageLoading.value = true;
    pageError.value = null;
    const result = await runStoreMutation(() => sync.guided.page(address));
    pageLoading.value = false;
    // Another host's session began meanwhile: its inputs are not this page's.
    if (!hostMatch(host, boundHost.value)) return false;
    if (!result.ok) {
      pageError.value = result.error;
      return false;
    }
    addSource(kind, result.value);
    return true;
  }

  function addSourceText(): void {
    addSource(activeKind.value, { url: '', title: '', text: '', truncated: false });
  }

  function updateSource(id: string, patch: Partial<Pick<GuidedSourceInput, 'title' | 'text'>>): void {
    patchStepInput(activeKind.value, {
      sources: activeInput.value.sources.map((source) =>
        source.id === id ? { ...source, ...patch } : source,
      ),
    });
  }

  function removeSource(id: string): void {
    patchStepInput(activeKind.value, {
      sources: activeInput.value.sources.filter((source) => source.id !== id),
    });
  }

  // --- Host snapshot ---------------------------------------------------------
  function recaptureHostSnapshot(): void {
    const binding = boundHost.value;
    if (!binding) {
      hostSnapshot.value = null;
      return;
    }
    const state = hostState.value;
    if (!state) {
      hostSnapshot.value = {
        hostKind: binding.hostKind,
        hostId: binding.hostId,
        draftKey: guidedHostDraftKey(binding.hostKind, binding.hostId),
        value: null,
        revision: null,
        expectedRevision: null,
      };
      return;
    }
    hostSnapshot.value = snapshotGuidedHost(binding, state);
  }

  // --- Preview (debounced + sequence-token stale guard) ---------------------
  function abortPreviewTimerAndInvalidate(): void {
    previewSeq += 1;
    if (previewTimer !== null) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
  }

  function resetPreviewState(): void {
    previewLoading.value = false;
    previewResult.value = null;
    previewError.value = null;
    previewFitError.value = null;
    previewRequest.value = null;
  }

  function previewPayloadIfEligible(): GuidedRequestPayload | null {
    if (!open.value) return null;
    if (!catalogLoaded.value || catalogError.value) return null;
    const kind = activeKind.value;
    if (!kind || !activeKindAvailable.value) return null;
    if (!activeConnectionId.value) return null;
    if (activeInput.value.brief.trim().length === 0) return null;
    if (activeTemplateError.value || activeSchemaError.value) return null;
    if (!activeContext.value) return null;
    return activePayload.value;
  }

  async function runPreview(seq: number): Promise<void> {
    if (seq !== previewSeq) return;
    const payload = previewPayloadIfEligible();
    if (!payload) {
      if (seq === previewSeq) resetPreviewState();
      return;
    }
    const frozenPayload = cloneValue(payload);
    previewLoading.value = true;
    previewRequest.value = frozenPayload;
    const applyPreviewError = (ui: UiError): void => {
      previewResult.value = null;
      previewError.value = ui;
      previewFitError.value = parseGuidedFitError(ui);
      previewLoading.value = false;
    };
    await runStoreMutation(() => sync.guided.preview(frozenPayload), {
      isCurrent: () => seq === previewSeq,
      onSuccess: (result) => {
        previewResult.value = result;
        previewError.value = null;
        previewFitError.value = null;
        previewLoading.value = false;
      },
      onError: applyPreviewError,
      onConflict: applyPreviewError,
    });
  }

  function schedulePreview(): void {
    abortPreviewTimerAndInvalidate();
    const payload = previewPayloadIfEligible();
    if (!payload) {
      resetPreviewState();
      return;
    }
    previewResult.value = null;
    previewError.value = null;
    previewFitError.value = null;
    previewRequest.value = null;
    previewLoading.value = true;
    const seq = previewSeq;
    previewTimer = setTimeout(() => {
      previewTimer = null;
      void runPreview(seq);
    }, GUIDED_PREVIEW_DEBOUNCE_MS);
  }

  function retryPreview(): void {
    abortPreviewTimerAndInvalidate();
    const payload = previewPayloadIfEligible();
    if (!payload) {
      resetPreviewState();
      return;
    }
    previewResult.value = null;
    previewError.value = null;
    previewFitError.value = null;
    previewRequest.value = null;
    previewLoading.value = true;
    const seq = previewSeq;
    void runPreview(seq);
  }

  function abortPreview(): void {
    abortPreviewTimerAndInvalidate();
    previewLoading.value = false;
  }

  // --- Live docs of the requests' jobs ----------------------------------------
  const liveSubscriptions = new Map<string, { unsubscribe(): void }>();

  function syncLiveSubscriptions(): void {
    const needed = new Set<string>();
    for (const { id, jobId, actionId } of requests.value) {
      if (!jobId) continue;
      needed.add(jobId);
      if (cards.value.find((card) => card.id === id)?.jobId !== jobId) {
        patchCard(id, { jobId, actionId });
      }
    }
    for (const [jobId, subscription] of [...liveSubscriptions]) {
      if (!needed.has(jobId)) {
        subscription.unsubscribe();
        liveSubscriptions.delete(jobId);
      }
    }
    for (const jobId of needed) {
      if (liveSubscriptions.has(jobId)) continue;
      const subscription = sync.observeLive(jobId).subscribe({
        next: (doc: LiveDoc | undefined) => {
          if (doc) liveDocs.value = { ...liveDocs.value, [jobId]: doc };
        },
        error: () => undefined,
      });
      liveSubscriptions.set(jobId, subscription);
    }
  }

  // --- Request actions -------------------------------------------------------
  /** Show a new card and queue its request. */
  async function submitCard(
    input: Pick<
      GuidedCard,
      'kind' | 'stepIndex' | 'host' | 'greetingTargetScenario' | 'rewrites' | 'hidden'
    >,
    payload: GuidedRequestPayload,
  ): Promise<GuidedRequestResult> {
    const id = prefixedId('guided-req');
    const idempotencyKey = prefixedId('guided:card');
    cards.value = [
      ...cards.value,
      {
        ...input,
        id,
        brief: payload.brief,
        frozenBody: payload,
        idempotencyKey,
        outboxMessageKey: idempotencyKey,
        actionId: null,
        jobId: null,
        draftError: null,
        accepted: false,
        recovered: false,
        createdAt: Date.now(),
      },
    ];
    submitting.value = true;
    const about = input.host && {
      kind: input.kind,
      host: input.host,
      scenario: input.greetingTargetScenario,
      rewrites: input.rewrites,
      ...(input.hidden ? { document: true as const } : {}),
    };
    const result = await runStoreMutation(() =>
      sync.guided.card(payload, idempotencyKey, about ? guidedAboutRecord(about) : undefined),
    );
    submitting.value = false;
    if (!result.ok) {
      patchCard(id, { submitError: result.error });
      return { ok: false, requestId: id, error: result.error };
    }
    patchCard(id, {
      outboxSeq: result.value.outboxSeq,
      outboxMessageKey: result.value.messageKey || idempotencyKey,
    });
    return { ok: true, requestId: id };
  }

  /** Queue one part of a document run and wait for its end. */
  async function runHidden(
    host: GuidedHostBinding,
    payload: GuidedRequestPayload,
  ): Promise<GuidedHiddenOutcome> {
    const submitted = await submitCard(
      { kind: payload.kind, stepIndex: 0, host, greetingTargetScenario: null, rewrites: null, hidden: true },
      payload,
    );
    const id = submitted.requestId ?? '';
    const current = computed(() => requests.value.find((request) => request.id === id));
    const ended = (request: GuidedRequest | undefined): boolean =>
      !request ||
      request.state === 'error' ||
      request.state === 'cancelled' ||
      (request.state === 'done' && request.artifact !== null);
    await until(current).toMatch(ended);
    const request = current.value;
    cards.value = cards.value.filter((card) => card.id !== id);
    if (!request) {
      return { state: 'cancelled', artifact: null, message: '', badResult: false, truncated: false };
    }
    const diagnostics = request.diagnostics;
    return {
      state: request.state === 'done' ? 'done' : request.state === 'cancelled' ? 'cancelled' : 'error',
      artifact: request.artifact,
      message: diagnostics?.message ?? request.error?.message ?? '',
      badResult: diagnostics !== null,
      truncated: diagnostics?.truncated === true,
    };
  }

  /** The instructions a kind is written with now. */
  function catalogTemplate(kind: string): string {
    return catalog.value?.templates[kind] ?? '';
  }

  /** A lorebook draft the app put together, listed and kept like any other. */
  function addLocalDraft(host: GuidedHostBinding, artifact: Record<string, unknown>): string {
    const id = prefixedId('guided-req');
    cards.value = [
      ...cards.value,
      {
        id,
        kind: GUIDED_LOREBOOK_KIND,
        stepIndex: Math.max(0, path.value.indexOf(GUIDED_LOREBOOK_KIND)),
        brief: '',
        frozenBody: null,
        idempotencyKey: '',
        actionId: null,
        jobId: null,
        host: { ...host },
        greetingTargetScenario: null,
        rewrites: null,
        draftError: null,
        accepted: false,
        recovered: false,
        local: artifact,
        createdAt: Date.now(),
      },
    ];
    return id;
  }

  async function generateCard(): Promise<GuidedRequestResult> {
    const block = generateBlockReason.value;
    const binding = boundHost.value;
    if (block) return { ok: false, reason: block.message };
    if (!binding || !hostState.value) {
      return { ok: false, reason: 'The record is still loading.' };
    }
    return submitCard(
      {
        kind: activeKind.value,
        stepIndex: activeIndex.value,
        host: { ...binding },
        greetingTargetScenario: isGreetingStep.value
          ? activeInput.value.greetingTargetScenario || null
          : null,
        rewrites:
          rewriteOriginal.value !== null && activeInput.value.greetingIndex !== null
            ? { index: activeInput.value.greetingIndex, text: rewriteOriginal.value }
            : null,
      },
      cloneValue(activePayload.value),
    );
  }

  async function retryRequest(requestId: string): Promise<GuidedRequestResult> {
    const original = requests.value.find((request) => request.id === requestId);
    if (!original) return { ok: false, reason: 'Request not found.' };
    const block = computeGuidedRetryBlockReason(original, hasLiveRequest.value);
    if (block) return { ok: false, reason: block.message };
    if (!original.frozenBody) {
      return { ok: false, reason: 'The original request is no longer known here, so it cannot be repeated.' };
    }
    const { kind, stepIndex, host, greetingTargetScenario, rewrites } = original;
    return submitCard(
      { kind, stepIndex, host, greetingTargetScenario, rewrites },
      cloneValue(original.frozenBody),
    );
  }

  async function cancelLive(requestId?: string): Promise<ActionResult> {
    const target = requestId
      ? requests.value.find((request) => request.id === requestId)
      : liveRequest.value;
    const result = await runStoreMutation(() => sync.guided.cancel());
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    const liveIds = requests.value
      .filter((request) => request.state === 'queued' || request.state === 'running')
      .map((request) => request.id);
    const targets =
      target && liveIds.includes(target.id) ? [target.id] : liveIds;
    for (const id of targets) patchCard(id, { cancelled: true });
    return { ok: true };
  }

  function cancelRequest(requestId: string): Promise<ActionResult> {
    return cancelLive(requestId);
  }

  function dismissRequest(requestId: string): { ok: boolean; reason?: string } {
    const request = requests.value.find((entry) => entry.id === requestId);
    if (!request) return { ok: false, reason: 'Request not found.' };
    if (request.state === 'queued' || request.state === 'running') {
      return {
        ok: false,
        reason: 'Stop the draft before discarding it.',
      };
    }
    cards.value = cards.value.filter((entry) => entry.id !== requestId);
    acceptedArtifacts.value = acceptedArtifacts.value.filter(
      (item) => item.requestId !== requestId,
    );
    return { ok: true };
  }

  function setRequestDraft(requestId: string, text: string): void {
    const request = requests.value.find((entry) => entry.id === requestId);
    if (!request) return;
    const parsed = parseGuidedArtifactDraft(text);
    patchCard(requestId, { editedJson: text, draftError: parsed.error, accepted: false });
    acceptedArtifacts.value = acceptedArtifacts.value.filter(
      (item) => item.requestId !== requestId,
    );
  }

  function acceptRequest(requestId: string): {
    ok: boolean;
    reason?: string;
    error?: UiError;
  } {
    const request = requests.value.find((entry) => entry.id === requestId);
    if (!request) return { ok: false, reason: 'Request not found.' };
    const binding = boundHost.value;
    const block = computeGuidedAcceptBlockReason(request, {
      hasBoundHost: binding !== null,
      hostMatches: requestMatchesHost(request, binding),
    });
    if (block) return { ok: false, reason: block.message };
    const parsed = parseGuidedArtifactDraft(request.draftJson);
    if (parsed.error || !parsed.value) {
      const message = parsed.error ?? 'Result must be a JSON object.';
      patchCard(requestId, { draftError: message });
      return {
        ok: false,
        reason: message,
        error: { message, code: 'validation' },
      };
    }
    const kind = request.artifactKind || request.kind;
    const host = request.host;
    if (!host) {
      return { ok: false, reason: 'The record this draft belongs to is not open, so it can only be read.' };
    }
    const accepted: GuidedAcceptedArtifact = {
      requestId: request.id,
      kind,
      host: { ...host },
      stepIndex: request.stepIndex,
      targetScenario: request.greetingTargetScenario,
      rewrites: request.rewrites,
      artifact: cloneValue(parsed.value),
      draftJson: request.draftJson,
    };
    const slot = guidedSlot(request);
    const replaced = requests.value
      .filter((entry) => slot && entry.id !== requestId && hostMatch(host, entry.host))
      .filter((entry) => guidedSlot(entry) === slot)
      .map((entry) => entry.id);
    for (const id of replaced) patchCard(id, { accepted: false });
    // In the order they were written, whichever was kept first.
    const order = cards.value.map((card) => card.id);
    acceptedArtifacts.value = [
      ...acceptedArtifacts.value.filter(
        (item) => item.requestId !== requestId && !replaced.includes(item.requestId),
      ),
      accepted,
    ].sort((a, b) => order.indexOf(a.requestId) - order.indexOf(b.requestId));
    patchCard(requestId, { accepted: true, leftOut: false, draftError: null });
    return { ok: true };
  }

  /** Finishing skips this draft; it can still be kept later. */
  function leaveOut(requestId: string): void {
    patchCard(requestId, { accepted: false, leftOut: true });
    acceptedArtifacts.value = acceptedArtifacts.value.filter(
      (item) => item.requestId !== requestId,
    );
  }

  /**
   * Save a lorebook or character result as its own library entry. The user asks
   * for it after reading the result; the universe draft is not touched.
   */
  async function saveToLibrary(
    requestId: string,
  ): Promise<{ ok: boolean; reason?: string; id?: string }> {
    const request = requests.value.find((entry) => entry.id === requestId);
    if (!request || request.state !== 'done') {
      return { ok: false, reason: 'Only completed results can be saved.' };
    }
    if (request.saving || request.savedAs) return { ok: true };
    const parsed = parseGuidedArtifactDraft(request.draftJson);
    if (!parsed.value) return { ok: false, reason: parsed.error ?? 'Result must be a JSON object.' };
    const kind = request.artifactKind || request.kind;
    const artifact = parsed.value;
    const library = useLibraryStore();
    patchCard(requestId, { saving: true });
    let id = '';
    if (kind === GUIDED_LOREBOOK_KIND) {
      const imported = await library.importLorebook(guidedLorebookBundle(artifact));
      id = imported?.results[0]?.id ?? '';
    } else if (kind === GUIDED_CHARACTER_KIND) {
      id = (await library.createCharacter(guidedSheetInput(artifact)))?.id ?? '';
    }
    if (!id) {
      patchCard(requestId, { saving: false });
      return { ok: false, reason: library.error?.message ?? 'Unable to save to the library.' };
    }
    patchCard(requestId, { saving: false, savedAs: String(artifact.name ?? '').trim() });
    return { ok: true, id };
  }

  /** Take every finished draft that was not left out. */
  function acceptPending(): { ok: boolean; reason?: string } {
    for (const { id } of pendingResults.value) {
      const accepted = acceptRequest(id);
      if (!accepted.ok) return accepted;
    }
    return { ok: true };
  }

  /** Keep this level and go one down, building on it. */
  function continueTo(kind: string): { ok: boolean; reason?: string } {
    const accepted = acceptPending();
    if (!accepted.ok) return accepted;
    const issue = mergeIssues.value[0];
    if (issue) return { ok: false, reason: issue.message };
    selectStep(kind);
    if (kind === GUIDED_GREETING_KIND) {
      const scenario = [...currentHostAccepted.value].reverse().find((item) => item.kind === 'scenario');
      const name = scenario?.artifact.name;
      if (typeof name === 'string') setGreetingTarget(name.trim());
    }
    return { ok: true };
  }

  /**
   * Keep everything accepted. An open record gets it as unsaved changes in its
   * editor; a record that does not exist yet is created, and named in `created`.
   */
  async function finishGuided(): Promise<{
    ok: boolean;
    reason?: string;
    created?: { kind: string; id: string };
  }> {
    const pending = acceptPending();
    if (!pending.ok) return pending;
    const block = finishBlockReason.value;
    if (block) return { ok: false, reason: block.message };
    const binding = boundHost.value;
    const value = projectedValue.value;
    if (!binding || !value) {
      return { ok: false, reason: 'The record is not open. Open it in its editor before finishing.' };
    }
    let created: { kind: string; id: string } | undefined;
    let landing: GuidedLanding | null = null;
    if (createsHost.value) {
      saving.value = true;
      const kind = entryKind.value || binding.hostKind;
      const made = await createHost(kind, value).finally(() => {
        saving.value = false;
      });
      if (!made.id) return { ok: false, reason: made.reason };
      created = { kind, id: made.id };
      if (binding.book) landing = { host: binding, open: [], scrollTo: '', entryId: made.id };
    } else {
      if (binding.hostKind === 'universe' && hostValue.value) {
        const where = guidedLandings(
          hostValue.value as UniverseDraftValue,
          value as UniverseDraftValue,
        );
        if (where) landing = { host: binding, ...where };
      }
      drafts.setValue(draftKey(binding.hostKind, binding.hostId), value);
    }
    endSession(binding);
    landed.value = landing;
    return created ? { ok: true, created } : { ok: true };
  }

  async function createHost(
    kind: string,
    value: GuidedHostValue,
  ): Promise<{ id?: string; reason?: string }> {
    if (boundHost.value?.book) return createLoreEntries(boundHost.value.book);
    if (kind !== 'universe') {
      let id = '';
      for (const { requestId } of currentHostAccepted.value) {
        const made = await saveToLibrary(requestId);
        if (!made.id) return made;
        id = made.id;
        dismissRequest(requestId);
      }
      return id ? { id } : { reason: 'Generate a result first.' };
    }
    const library = useLibraryStore();
    const card = await library.createUniverse(guidedUniverseInput(value as UniverseDraftValue));
    return card ? { id: card.id } : { reason: library.error?.message ?? 'Unable to create the universe.' };
  }

  /** Add every kept entry to its book; one that was added leaves the session. */
  async function createLoreEntries(book: GuidedBook): Promise<{ id?: string; reason?: string }> {
    const library = useLibraryStore();
    const chatLore = useChatLoreStore();
    if (book.chatId !== null && book.chatId !== chatLore.activeChatId) {
      return { reason: 'Open the chat this entry belongs to first.' };
    }
    const present =
      book.chatId === null
        ? library.entriesForBook(book.id)
        : chatLore.entries.filter((item) => item.book_id === book.id);
    const taken = new Set(present.map((item) => item.key.toLowerCase()));
    let position = present.reduce((max, item) => Math.max(max, item.position), -1);
    let id = '';
    for (const { requestId, artifact } of currentHostAccepted.value) {
      const entry = guidedLoreEntry(artifact);
      if (!entry) continue;
      position += 1;
      const body = { key: freeName(entry.key, taken), position, spec: entry.spec };
      const made =
        book.chatId === null
          ? await library.createLorebookEntry(book.id, body)
          : await chatLore.createEntry(book.id, body);
      if (!made) {
        const error = book.chatId === null ? library.error : chatLore.error;
        return { reason: error?.message ?? 'The entry could not be added.' };
      }
      id = made.id;
      dismissRequest(requestId);
    }
    return id ? { id } : { reason: 'Generate a result first.' };
  }

  /** The results went into the record: the next session starts clean. */
  function endSession(binding: GuidedHostBinding): void {
    acceptedArtifacts.value = acceptedArtifacts.value.filter((item) => !hostMatch(binding, item.host));
    cards.value = cards.value.filter((card) => !hostMatch(binding, card.host));
    stepInputs.value = {};
    path.value = [];
    activeIndex.value = 0;
    ensurePathForHost();
    recaptureHostSnapshot();
    open.value = false;
  }

  // --- Open / close / recovery ----------------------------------------------
  function close(): void {
    open.value = false;
    abortPreviewTimerAndInvalidate();
    previewLoading.value = false;
  }

  /** Guided add of a record that does not exist yet. */
  function openGuidedNew(kind: string): Promise<void> {
    const hostKind = kind === GUIDED_CHARACTER_KIND ? 'character' : 'universe';
    return openGuidedForHost({ hostKind, hostId: guidedNewHostId(kind) }, { kind });
  }

  /** Guided add of one entry to a lorebook of the library, or of the open chat. */
  async function openGuidedLoreEntry(
    from: Omit<GuidedBook, 'universe'>,
  ): Promise<void> {
    let universe: UniverseDraftValue | null = null;
    if (from.chatId !== null) {
      await collections.ensureLoaded('universes');
      const cardId = useChatsStore().chats.find((chat) => chat.id === from.chatId)?.preview?.universe_id;
      const card = collections.universes.find((entry) => entry.id === cardId);
      if (card) universe = universeValueFromCard(card);
    }
    return openGuidedForHost(
      {
        hostKind: GUIDED_LORE_ENTRY_KIND,
        hostId: guidedNewHostId(`${GUIDED_LORE_ENTRY_KIND}:${from.id}`),
        book: { ...from, universe },
      },
      { kind: GUIDED_LORE_ENTRY_KIND },
    );
  }

  /** Guided add inside an open record: `kind` is the level to start at. */
  async function openGuidedForHost(
    host: GuidedHostBinding,
    at: { kind?: string; scenario?: string; greeting?: number } = {},
  ): Promise<void> {
    const prev = boundHost.value;
    landed.value = null;
    entryKind.value = at.kind ?? '';
    const sameHost =
      prev !== null && prev.hostKind === host.hostKind && prev.hostId === host.hostId;
    if (!sameHost) {
      stepInputs.value = {};
      path.value = [];
      activeIndex.value = 0;
      hostSnapshot.value = null;
    }
    boundHost.value = { ...host };
    open.value = true;
    const acceptedForHost = acceptedArtifacts.value.some(
      (item) =>
        item.host.hostKind === host.hostKind && item.host.hostId === host.hostId,
    );
    const preserveSnapshot = sameHost && acceptedForHost && hostSnapshot.value !== null;
    if (!preserveSnapshot) {
      if (
        host.hostKind !== GUIDED_LORE_ENTRY_KIND &&
        !drafts.get(draftKey(host.hostKind, host.hostId))
      ) {
        await collections.ensureLoaded(collectionKindForOwnerKind(host.hostKind));
      }
      if (
        boundHost.value &&
        boundHost.value.hostKind === host.hostKind &&
        boundHost.value.hostId === host.hostId
      ) {
        recaptureHostSnapshot();
      }
    }
    if (at.kind && at.scenario !== undefined) {
      const { greetingTargetScenario, greetingIndex } = ensureStepInput(at.kind);
      const target = { greetingTargetScenario: at.scenario, greetingIndex: at.greeting ?? null };
      // What was asked for one greeting says nothing about another.
      const moved =
        target.greetingIndex !== greetingIndex ||
        (greetingIndex !== null && at.scenario !== greetingTargetScenario);
      patchStepInput(at.kind, { ...target, ...(moved ? { brief: '' } : {}) });
    }
    ensurePathForHost();
    // The mirrored instructions may be older than a change in Settings.
    await Promise.all([loadCatalog(true), settings.ensureLoaded(), settings.loadApis()]);
    ensurePathForHost();
    if (at.kind) selectStep(at.kind);
  }

  function extractGuidedBodyFromOutbox(row: OutboxRow | undefined): GuidedRequestPayload | null {
    if (!row || row.actionType !== 'card' || !isRecord(row.payload)) return null;
    const payload = row.payload;
    if (typeof payload.kind !== 'string' || typeof payload.brief !== 'string') return null;
    const body: GuidedRequestPayload = { kind: payload.kind, brief: payload.brief };
    if (typeof payload.template === 'string') body.template = payload.template;
    if (typeof payload.schema === 'string') body.schema = payload.schema;
    if (typeof payload.connection_id === 'string') body.connection_id = payload.connection_id;
    if (typeof payload.context === 'string') body.context = payload.context;
    if (Array.isArray(payload.sources)) {
      body.sources = payload.sources as unknown as GuidedRequestPayload['sources'];
    }
    if (payload.web_search === true) body.web_search = true;
    if (typeof payload.style === 'string') body.style = payload.style;
    return cloneValue(body);
  }

  function findOutboxRowForJob(
    jobId: string,
    actionId: string | null | undefined,
    rows: readonly OutboxRow[],
  ): OutboxRow | undefined {
    for (const row of rows) {
      if (row.actionType !== 'card') continue;
      if (row.jobId === jobId) return row;
      if (actionId && row.actionId === actionId) return row;
      if (isRecord(row.result)) {
        if (row.result.jobId === jobId) return row;
        if (actionId && row.result.actionId === actionId) return row;
      }
    }
    return undefined;
  }

  function recoveredCard(job: JobDoc): GuidedCard {
    const about = guidedAboutOf(job);
    const row = findOutboxRowForJob(job.id, job.action_id, outboxRows.value ?? []);
    const body = extractGuidedBodyFromOutbox(row);
    return {
      id: prefixedId('guided-req'),
      kind: about?.kind || body?.kind || guidedArtifactRowOf(job.artifacts)?.kind || 'guided',
      stepIndex: 0,
      brief: body?.brief ?? '',
      frozenBody: body,
      idempotencyKey: row?.messageKey ?? '',
      outboxSeq: row?.seq,
      outboxMessageKey: row?.messageKey,
      actionId: row?.actionId ?? (job.action_id || null),
      jobId: job.id,
      host: about?.host ?? null,
      greetingTargetScenario: about?.scenario ?? null,
      rewrites: about?.rewrites ?? null,
      draftError: null,
      accepted: false,
      recovered: true,
      createdAt: Date.now(),
    };
  }

  function isKnown(host: GuidedHostBinding): boolean {
    return entityForHost(host) !== null || draftLikeForHost(host) !== null;
  }

  /** The page with the record a draft is for; null when it is new, deleted or unknown. */
  function recordPathOf(jobId: string): string | null {
    const job = (jobDocs.value ?? []).find((entry) => entry.id === jobId);
    const host =
      cards.value.find((card) => card.jobId === jobId)?.host ?? (job && guidedAboutOf(job)?.host);
    if (!host) return null;
    if (host.book) {
      return host.book.chatId
        ? `/chat/${encodeURIComponent(host.book.chatId)}`
        : `/library/lorebooks/${encodeURIComponent(host.book.id)}`;
    }
    if (isGuidedNewHost(host) || !isKnown(host)) return null;
    const list = host.hostKind === 'universe' ? 'universes' : 'characters';
    return `/library/${list}/${encodeURIComponent(host.hostId)}`;
  }

  /** Finishing needs what the record's page loads: its editor's draft, or the book's entries. */
  async function recordReady(host: GuidedHostBinding): Promise<void> {
    if (host.book) {
      if (host.book.chatId === null) await useLibraryStore().loadLorebookEntries(host.book.id);
      return;
    }
    if (isGuidedNewHost(host) || !isKnown(host)) return;
    await until(() => draftLikeForHost(host) !== null).toBe(true, { timeout: RECORD_OPEN_MS });
  }

  async function openGuidedJob(
    jobId: string,
  ): Promise<{ ok: boolean; requestId?: string; reason?: string }> {
    if (!jobId) return { ok: false, reason: 'Job id is missing.' };
    let job = (jobDocs.value ?? []).find((entry) => entry.id === jobId);
    if (!job) {
      try {
        job = await firstValueFrom(sync.observeJob(jobId));
      } catch {
        job = undefined;
      }
    }
    if (!job) return { ok: false, reason: 'Guided job not found in this window.' };
    if (!isGuidedWork(job.kind, job.owner?.kind)) {
      return { ok: false, reason: 'This job is not a guided job.' };
    }
    await Promise.all([loadCatalog(), settings.ensureLoaded(), settings.loadApis()]);
    const { action_id: jobActionId } = job;
    const about = guidedAboutOf(job);
    // A part of a document belongs to its run, which the dialog shows.
    if (about?.document) {
      await recordReady(about.host);
      await openGuidedForHost(about.host, { kind: GUIDED_LOREBOOK_KIND });
      return { ok: true };
    }
    let request: GuidedCard | undefined = requests.value.find(
      (entry) =>
        entry.jobId === jobId || (entry.actionId !== null && entry.actionId === jobActionId),
    );
    if (!request) {
      request = recoveredCard(job);
      cards.value = [...cards.value, request];
    }
    const host = request.host;
    if (host) await recordReady(host);
    const prev = boundHost.value;
    entryKind.value =
      host && !host.book && isGuidedNewHost(host) ? host.hostId.slice('new:'.length) : request.kind;
    const sameHost =
      prev !== null &&
      host !== null &&
      prev.hostKind === host.hostKind &&
      prev.hostId === host.hostId;
    if (host) {
      if (!sameHost) {
        stepInputs.value = {};
        path.value = [];
        activeIndex.value = 0;
      }
      boundHost.value = { ...host };
      if (request.kind === GUIDED_GREETING_KIND) {
        patchStepInput(request.kind, {
          greetingTargetScenario: request.greetingTargetScenario ?? '',
          greetingIndex: request.rewrites?.index ?? null,
        });
      }
      const acceptedForHost = acceptedArtifacts.value.some(
        (item) => item.host.hostKind === host.hostKind && item.host.hostId === host.hostId,
      );
      if (!(sameHost && acceptedForHost && hostSnapshot.value !== null)) {
        recaptureHostSnapshot();
      }
    } else {
      if (prev !== null) {
        stepInputs.value = {};
        path.value = [];
        activeIndex.value = 0;
      }
      boundHost.value = null;
      hostSnapshot.value = null;
    }
    ensurePathForHost();
    open.value = true;
    return { ok: true, requestId: request.id };
  }

  // --- Watches ---------------------------------------------------------------
  watch(
    catalogRecord,
    (doc) => {
      const data = doc?.data;
      if (!data || !Array.isArray(data.scopes)) return;
      applyCatalog(data);
    },
    { immediate: true, flush: 'sync' },
  );

  // Instructions changed in Settings, in any window: read what applies now.
  watch(
    () =>
      settings.profileEffective && JSON.stringify(settings.profileEffective.values?.guided ?? {}),
    (_now, before) => {
      if (open.value && before) void loadCatalog(true);
    },
  );

  watch(
    () =>
      requests.value
        .map((request) => request.jobId ?? '')
        .filter((jobId) => jobId.length > 0)
        .sort()
        .join('|'),
    () => {
      syncLiveSubscriptions();
    },
    { immediate: true, flush: 'sync' },
  );

  watch(
    [
      open,
      () => activeKind.value,
      () => activeInput.value.brief,
      () => activeConnectionId.value,
      () => templateText.value,
      () => schemaText.value,
      () => activeContext.value,
      () => activeInput.value.greetingTargetScenario,
      () => activeInput.value.sources,
      () => webSearchActive.value,
      () => activeInput.value.style,
      () => catalogLoaded.value,
      () => catalogError.value,
      () => settings.loaded,
      () => chatConnections.value.length,
      () => resolvedDefaultConnectionId.value,
    ],
    () => {
      schedulePreview();
    },
    { immediate: true, flush: 'sync' },
  );

  return {
    // state
    open,
    boundHost,
    hostSnapshot,
    catalog,
    catalogLoaded,
    catalogLoading,
    catalogError,
    stepInputs,
    path,
    activeIndex,
    requests,
    drafts: drafted,
    runHidden,
    catalogTemplate,
    addLocalDraft,
    acceptedArtifacts,
    previewResult,
    previewError,
    previewFitError,
    previewLoading,
    previewRequest,
    submitting,
    // host
    hostState,
    hostValue,
    hostHasDraft,
    hostDraftPath,
    staleHost,
    mergeIssues,
    createsHost,
    entryKind,
    nextSteps,
    pendingResults,
    unaddedDrafts,
    saving,
    landed,
    continueTo,
    openGuidedNew,
    // catalog / stepper
    scopes,
    startKind,
    activeKind,
    activeScope,
    activeKindAvailable,
    stepList,
    activeInput,
    isGreetingStep,
    rewriteOriginal,
    greetingScenarioOptions,
    activeContext,
    templateText,
    schemaText,
    activeTemplateError,
    activeSchemaError,
    activePayload,
    // connections
    chatConnections,
    settingsLoaded,
    settingsLoading,
    settingsError,
    resolvedDefaultConnectionId,
    activeConnectionId,
    connectionOptions,
    connectionWarning,
    // research
    researchStep,
    webSearchBlock,
    webSearchActive,
    pageLoading,
    pageError,
    setWebSearch,
    styles,
    setStyle,
    readPage,
    addSourceText,
    updateSource,
    removeSource,
    // gating
    previewFitBlockMessage,
    generateBlockReason,
    finishBlockReason,
    currentHostAccepted,
    // requests
    liveRequest,
    hasLiveRequest,
    // catalog actions
    init,
    loadCatalog,
    retryCatalog,
    retryConnections,
    // stepper + inputs
    selectStep,
    back,
    setBrief,
    setConnectionId,
    setTemplateOverride,
    setSchemaOverride,
    setGreetingTarget,
    // preview
    retryPreview,
    abortPreview,
    // lifecycle
    generateCard,
    retryRequest,
    cancelLive,
    cancelRequest,
    dismissRequest,
    setRequestDraft,
    acceptRequest,
    leaveOut,
    saveToLibrary,
    finishGuided,
    close,
    openGuidedForHost,
    openGuidedLoreEntry,
    openGuidedJob,
    recordPathOf,
  };
});
