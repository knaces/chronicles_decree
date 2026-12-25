import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { firstValueFrom } from 'rxjs';
import { sync } from '@/sync';
import type { JobDoc, LiveDoc, OutboxRow, RecordDoc } from '@/sync';
import type { GuidedCatalogResponse, GuidedPreviewResponse } from '../contracts/wire.generated';
import { prefixedId } from '@/shared/ids';
import { collectionKindForOwnerKind } from '@/shared/entity-kinds';
import { isGuidedWork } from '@/shared/jobs';
import { cloneValue, isRecord, jsonEqual, toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { createResourceLoader } from './resource';
import type { ActionResult, UiError } from './types';
import { draftKey, useDraftsStore } from './drafts';
import { useCollectionsStore } from './collections';
import { useLibraryStore } from './library';
import { useSettingsStore } from './settings';
import {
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
  guidedHostScenarioNames,
  guidedKindAppliesToHost,
  guidedLorebookBundle,
  guidedReachableKinds,
  guidedScopeForKind,
  guidedSheetInput,
  guidedStartKind,
  isGuidedUniverseContentKind,
  GUIDED_CHARACTER_KIND,
  GUIDED_LOREBOOK_KIND,
  isGuidedHostStale,
  parseGuidedArtifactDraft,
  parseGuidedFitError,
  parseGuidedInvalidDetails,
  resolveGuidedDefaultConnection,
  resolveGuidedHostState,
  snapshotGuidedHost,
  universeValueFromCard,
  validateSchemaOverrideText,
} from './guided-helpers';
import type {
  GuidedAcceptedArtifact,
  GuidedBlockReason,
  GuidedFitError,
  GuidedGreetingMode,
  GuidedHostBinding,
  GuidedHostDraftLike,
  GuidedHostEntityLike,
  GuidedHostSnapshot,
  GuidedHostState,
  GuidedHostValue,
  GuidedInvalidDetails,
  GuidedRequestPayload,
  GuidedRequestState,
  GuidedStepInput,
} from './guided-helpers';

// Guided dialog store: catalog, bound host draft context (one projection for
// preview + card), debounced preview/fit, frozen session requests correlated
// to outbox action/job/live docs, editable artifact JSON + Accept, diagnostics,
// stale-host guard, and Finish merge into the host draft only. Guided never
// writes the server: preview is a read-only preflight and card/cancel are
// action submissions; host Save remains the only writer.

export interface GuidedRequest {
  id: string;
  kind: string;
  artifactKind: string | null;
  stepIndex: number;
  brief: string;
  frozenBody: GuidedRequestPayload | null;
  idempotencyKey: string;
  outboxSeq?: number;
  outboxMessageKey?: string;
  actionId: string | null;
  jobId: string | null;
  host: GuidedHostBinding | null;
  greetingTargetScenario: string | null;
  greetingMode: GuidedGreetingMode;
  state: GuidedRequestState;
  phase: string | null;
  retryAttempt: number | null;
  retryAfter: number | null;
  retryAtMs: number | null;
  artifact: Record<string, unknown> | null;
  rawJson: string | null;
  draftJson: string;
  draftJsonDirty: boolean;
  draftError: string | null;
  accepted: boolean;
  /** Name under which this result was saved to the library. */
  savedAs?: string;
  saving?: boolean;
  responseId: string | null;
  finishReason: string | null;
  diagnostics: GuidedInvalidDetails | null;
  error: UiError | null;
  recovered: boolean;
  createdAt: number;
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
    templateOverride: '',
    schemaOverride: '',
    greetingTargetScenario: '',
    greetingMode: 'append',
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

function jobUpdatedAt(job: JobDoc): number {
  if (typeof job.localUpdatedAt === 'number' && Number.isFinite(job.localUpdatedAt)) {
    return job.localUpdatedAt;
  }
  if (typeof job.updated_at === 'number' && Number.isFinite(job.updated_at)) {
    return job.updated_at;
  }
  return Date.now();
}

interface GuidedArtifactRowLike {
  kind: string;
  artifact: unknown;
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

  // --- Session requests / accepted artifacts --------------------------------
  const requests = ref<GuidedRequest[]>([]);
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
  const hostHasDraft = computed<boolean>(() => hostState.value?.hasDraft === true);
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
    resolveGuidedDefaultConnection(
      chatConnections.value,
      settings.defaultConnectionForRole(GUIDED_CONNECTION_ROLE),
    ),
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

  // --- Host context projection (ONE consumer for preview and generation) ----
  const greetingScenarioOptions = computed<string[]>(() =>
    guidedGreetingScenarioOptions(boundHost.value?.hostKind ?? null, hostValue.value),
  );

  const isGreetingStep = computed<boolean>(() => activeKind.value === GUIDED_GREETING_KIND);

  const activeContext = computed<string>(() => {
    const binding = boundHost.value;
    const kind = activeKind.value;
    let value = hostValue.value;
    // Lore and cast steps describe the world as Finish would leave it, so a
    // universe accepted a moment ago is already their reference.
    if (value && binding?.hostKind === 'universe' && isGuidedUniverseContentKind(kind)) {
      value = applyGuidedMerges('universe', value, currentHostAccepted.value);
    }
    if (!binding || !value || !kind) return '';
    if (!activeKindAvailable.value) return '';
    return buildGuidedHostContext(binding.hostKind, value, {
      kind,
      path: path.value.slice(0, activeIndex.value + 1),
      hostId: binding.hostId,
      targetScenario: isGreetingStep.value
        ? activeInput.value.greetingTargetScenario || null
        : null,
    });
  });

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

  const hostExistingScenarios = computed<string[]>(() =>
    guidedHostScenarioNames(hostValue.value),
  );

  const needsUniverseConfirm = computed<boolean>(() => {
    if (boundHost.value?.hostKind !== 'universe') return false;
    if (hostExistingScenarios.value.length === 0) return false;
    return currentHostAccepted.value.some((item) => item.kind === 'universe');
  });

  // --- Requests / live tracking ----------------------------------------------
  const liveRequest = computed<GuidedRequest | null>(
    () =>
      requests.value.find(
        (request) => request.state === 'queued' || request.state === 'running',
      ) ?? null,
  );
  const hasLiveRequest = computed<boolean>(() => liveRequest.value !== null);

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

  const finishBlockReason = computed<GuidedBlockReason | null>(() =>
    computeGuidedFinishBlockReason({
      hasBoundHost: boundHost.value !== null,
      acceptedCount: currentHostAccepted.value.length,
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
    const next = guidedReachableKinds(catalog.value, boundHost.value?.hostKind ?? null);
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
    return Promise.all([loadCatalog(), settings.ensureLoaded()]).then(() => {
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

  function next(): void {
    if (activeIndex.value < path.value.length - 1) activeIndex.value += 1;
  }

  function setBrief(brief: unknown): void {
    patchStepInput(activeKind.value, { brief: typeof brief === 'string' ? brief : '' });
  }

  function setConnectionId(connectionId: unknown): void {
    patchStepInput(activeKind.value, {
      connectionId: typeof connectionId === 'string' ? connectionId : '',
    });
  }

  function setTemplateOverride(text: unknown): void {
    patchStepInput(activeKind.value, {
      templateOverride: typeof text === 'string' ? text : '',
    });
  }

  function setSchemaOverride(text: unknown): void {
    patchStepInput(activeKind.value, {
      schemaOverride: typeof text === 'string' ? text : '',
    });
  }

  function setGreetingTarget(scenario: unknown): void {
    patchStepInput(activeKind.value, {
      greetingTargetScenario: typeof scenario === 'string' ? scenario : '',
    });
  }

  function setGreetingMode(mode: unknown): void {
    if (mode !== 'append' && mode !== 'replace') return;
    patchStepInput(activeKind.value, { greetingMode: mode });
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
    if (activeSchemaError.value) return null;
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

  // --- Outbox / job / live request correlation -------------------------------
  function outboxErrorToUiError(value: unknown): UiError {
    const ui = toUiError(value);
    return ui;
  }

  function applyErrorUiToRequest(request: GuidedRequest, ui: UiError): GuidedRequest {
    const diagnostics = parseGuidedInvalidDetails(ui.details);
    const next: GuidedRequest = {
      ...request,
      state: 'error',
      error: ui,
      diagnostics,
      responseId: diagnostics?.response_id || request.responseId,
      finishReason: diagnostics?.finish_reason || request.finishReason,
    };
    return jsonEqual(next, request) ? request : next;
  }

  function applyArtifactToRequest(
    request: GuidedRequest,
    kind: string,
    artifact: unknown,
  ): GuidedRequest {
    if (!isRecord(artifact)) return request;
    const normalized = cloneValue(artifact) as Record<string, unknown>;
    const nextKind = kind.length > 0 ? kind : request.artifactKind;
    if (
      request.artifact !== null &&
      jsonEqual(request.artifact, normalized) &&
      request.artifactKind === nextKind
    ) {
      return request;
    }
    const rawJson = JSON.stringify(normalized, null, 2);
    const next: GuidedRequest = {
      ...request,
      artifact: normalized,
      artifactKind: nextKind ?? null,
      rawJson,
      draftJson: request.draftJsonDirty ? request.draftJson : rawJson,
      draftError: request.draftJsonDirty ? request.draftError : null,
    };
    return jsonEqual(next, request) ? request : next;
  }

  function findOutboxRowForRequest(
    request: GuidedRequest,
    rows: readonly OutboxRow[],
  ): OutboxRow | undefined {
    for (const row of rows) {
      if (request.outboxSeq !== undefined && row.seq === request.outboxSeq) return row;
    }
    for (const row of rows) {
      if (request.outboxMessageKey && row.messageKey === request.outboxMessageKey) return row;
      if (request.idempotencyKey && row.messageKey === request.idempotencyKey) return row;
    }
    return undefined;
  }

  function applyOutboxRowToRequest(request: GuidedRequest, row: OutboxRow): GuidedRequest {
    let out: GuidedRequest = { ...request };
    const result = isRecord(row.result) ? row.result : null;
    const actionId =
      (typeof row.actionId === 'string' && row.actionId.length > 0 ? row.actionId : null) ??
      (result && typeof result.actionId === 'string' && result.actionId.length > 0
        ? result.actionId
        : null);
    const jobId =
      (typeof row.jobId === 'string' && row.jobId.length > 0 ? row.jobId : null) ??
      (result && typeof result.jobId === 'string' && result.jobId.length > 0
        ? result.jobId
        : null);
    if (actionId && out.actionId !== actionId) out.actionId = actionId;
    if (jobId && out.jobId !== jobId) out.jobId = jobId;
    if (row.state === 'failed' && row.error && out.state !== 'done' && out.state !== 'error') {
      out = applyErrorUiToRequest(out, outboxErrorToUiError(row.error));
    } else if (row.state === 'done' && result) {
      const resultKind = typeof result.kind === 'string' ? result.kind : '';
      if (resultKind === 'error' && out.state !== 'done' && out.state !== 'error') {
        const ui: UiError = {
          message:
            typeof result.error === 'string' && result.error.length > 0
              ? result.error
              : 'Guided generation failed.',
          code: typeof result.code === 'string' && result.code.length > 0 ? result.code : 'error',
        };
        out = applyErrorUiToRequest(out, ui);
      } else if (resultKind === 'cancelled' && (out.state === 'queued' || out.state === 'running')) {
        out = { ...out, state: 'cancelled' };
      } else if (resultKind === 'done' && (out.state === 'queued' || out.state === 'running')) {
        const outcome = isRecord(result.outcome) ? result.outcome : null;
        const responseId =
          outcome && typeof outcome.response_id === 'string'
            ? outcome.response_id
            : out.responseId;
        const finishReason =
          outcome && typeof outcome.finish_reason === 'string'
            ? outcome.finish_reason
            : out.finishReason;
        out = { ...out, state: 'done', responseId, finishReason };
      }
    }
    return jsonEqual(out, request) ? request : out;
  }

  function findJobForRequest(
    request: GuidedRequest,
    jobs: readonly JobDoc[],
  ): JobDoc | undefined {
    if (request.jobId) {
      const direct = jobs.find((job) => job.id === request.jobId);
      if (direct) return direct;
    }
    if (request.actionId) {
      return jobs.find(
        (job) =>
          job.action_id === request.actionId &&
          isGuidedWork(job.kind, job.owner?.kind),
      );
    }
    return undefined;
  }

  function applyJobToRequest(request: GuidedRequest, job: JobDoc): GuidedRequest {
    let out: GuidedRequest = { ...request };
    if (job.id && out.jobId !== job.id) out.jobId = job.id;
    if (job.action_id && out.actionId !== job.action_id) out.actionId = job.action_id;
    const phase =
      typeof job.phase === 'string' && job.phase.trim().length > 0 ? job.phase : null;
    if (out.phase !== phase) out.phase = phase;
    const retryAttempt =
      typeof job.retry_attempt === 'number' && Number.isFinite(job.retry_attempt)
        ? job.retry_attempt
        : null;
    const retryAfter =
      typeof job.retry_after === 'number' && Number.isFinite(job.retry_after)
        ? job.retry_after
        : null;
    if (out.retryAttempt !== retryAttempt) out.retryAttempt = retryAttempt;
    if (out.retryAfter !== retryAfter) out.retryAfter = retryAfter;
    const retryAtMs = retryAfter !== null && retryAfter > 0 ? jobUpdatedAt(job) + retryAfter * 1000 : null;
    if (out.retryAtMs !== retryAtMs) out.retryAtMs = retryAtMs;
    const artifactRow = guidedArtifactRowOf(job.artifacts);
    if (artifactRow) {
      out = applyArtifactToRequest(out, artifactRow.kind, artifactRow.artifact);
    }
    const state = mapJobState(job.state);
    if (state === 'done') {
      const outcome = isRecord(job.outcome) ? job.outcome : null;
      const responseId =
        outcome && typeof outcome.response_id === 'string' && outcome.response_id.length > 0
          ? outcome.response_id
          : out.responseId;
      const finishReason =
        outcome && typeof outcome.finish_reason === 'string' && outcome.finish_reason.length > 0
          ? outcome.finish_reason
          : out.finishReason;
      out = {
        ...out,
        state: 'done',
        responseId,
        finishReason,
        error: null,
        diagnostics: null,
      };
    } else if (state === 'error') {
      const outcome = isRecord(job.outcome) ? job.outcome : null;
      const rawDetails =
        outcome && 'details' in outcome ? outcome.details : outcome;
      const diagnostics = parseGuidedInvalidDetails(rawDetails);
      const uiErr: UiError = {
        message:
          typeof job.error === 'string' && job.error.trim().length > 0
            ? job.error
            : 'Guided generation failed.',
        code: typeof job.code === 'string' && job.code.length > 0 ? job.code : 'error',
      };
      if (typeof job.request_id === 'string' && job.request_id.length > 0) {
        uiErr.requestId = job.request_id;
      }
      if (diagnostics) uiErr.details = diagnostics;
      else if (rawDetails !== undefined && rawDetails !== null) uiErr.details = rawDetails;
      const responseId = diagnostics?.response_id || out.responseId;
      const finishReason = diagnostics?.finish_reason || out.finishReason;
      out = {
        ...out,
        state: 'error',
        error: uiErr,
        diagnostics,
        responseId,
        finishReason,
      };
    } else if (state === 'cancelled') {
      out = { ...out, state: 'cancelled', error: null, diagnostics: null };
    } else if (state === 'queued' || state === 'running') {
      if (out.state === 'queued' || out.state === 'running') {
        if (out.state !== state) out = { ...out, state };
      }
    }
    return jsonEqual(out, request) ? request : out;
  }

  function applyLiveDocToRequests(jobId: string, doc: LiveDoc): void {
    const mapped = requests.value.map((original) => {
      const matches =
        original.jobId === jobId ||
        (original.actionId !== null && doc.actionId === original.actionId);
      if (!matches) return original;
      let out: GuidedRequest = { ...original };
      if (out.jobId !== jobId) out.jobId = jobId;
      if (doc.actionId && out.actionId !== doc.actionId) out.actionId = doc.actionId;
      const artifactRow = guidedArtifactRowOf(doc.artifacts);
      if (artifactRow) out = applyArtifactToRequest(out, artifactRow.kind, artifactRow.artifact);
      const throttled = isRecord(doc.throttled) ? doc.throttled : null;
      if (throttled) {
        const attempt =
          typeof throttled.attempt === 'number' && Number.isFinite(throttled.attempt)
            ? throttled.attempt
            : null;
        const retryAfter =
          typeof throttled.retryAfter === 'number' && Number.isFinite(throttled.retryAfter)
            ? throttled.retryAfter
            : null;
        if (out.retryAttempt !== attempt) out.retryAttempt = attempt;
        if (out.retryAfter !== retryAfter) out.retryAfter = retryAfter;
        const retryAt =
          retryAfter !== null && retryAfter > 0 && typeof doc.updatedAt === 'number'
            ? doc.updatedAt + retryAfter * 1000
            : null;
        if (out.retryAtMs !== retryAt) out.retryAtMs = retryAt;
      }
      if (
        (out.state === 'queued' || out.state === 'running') &&
        (doc.status === 'running' || doc.status === 'throttled')
      ) {
        if (out.state !== 'running') out = { ...out, state: 'running' };
      }
      return jsonEqual(out, original) ? original : out;
    });
    if (!jsonEqual(mapped, requests.value)) requests.value = mapped;
  }

  function reconcileRequests(): void {
    const rows = outboxRows.value ?? [];
    const jobs = jobDocs.value ?? [];
    const mapped = requests.value.map((original) => {
      let request = original;
      const row = findOutboxRowForRequest(request, rows);
      if (row) request = applyOutboxRowToRequest(request, row);
      const job = findJobForRequest(request, jobs);
      if (job) request = applyJobToRequest(request, job);
      return request;
    });
    if (!jsonEqual(mapped, requests.value)) requests.value = mapped;
  }

  const liveSubscriptions = new Map<string, { unsubscribe(): void }>();

  function syncLiveSubscriptions(): void {
    const needed = new Set<string>();
    for (const request of requests.value) {
      if (request.jobId) needed.add(request.jobId);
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
          if (doc) applyLiveDocToRequests(jobId, doc);
        },
        error: () => undefined,
      });
      liveSubscriptions.set(jobId, subscription);
    }
  }

  // --- Request actions -------------------------------------------------------
  function nextIdempotencyKey(): string {
    return prefixedId('guided:card');
  }

  async function submitRequest(
    request: GuidedRequest,
    payload: GuidedRequestPayload,
    idempotencyKey: string,
  ): Promise<GuidedRequestResult> {
    submitting.value = true;
    try {
      const result = await runStoreMutation(() =>
        sync.guided.card(payload, idempotencyKey),
      );
      if (!result.ok) {
        const ui = result.error;
        requests.value = requests.value.map((entry) =>
          entry.id === request.id ? applyErrorUiToRequest(entry, ui) : entry,
        );
        return { ok: false, requestId: request.id, error: ui };
      }
      const card = result.value;
      const updated: GuidedRequest = {
        ...request,
        outboxSeq: card.outboxSeq ?? request.outboxSeq,
        outboxMessageKey: card.messageKey || request.outboxMessageKey,
        idempotencyKey: card.idempotencyKey || request.idempotencyKey,
      };
      requests.value = requests.value.map((entry) =>
        entry.id === request.id ? updated : entry,
      );
      reconcileRequests();
      return { ok: true, requestId: request.id };
    } finally {
      submitting.value = false;
    }
  }

  async function generateCard(): Promise<GuidedRequestResult> {
    const block = generateBlockReason.value;
    const binding = boundHost.value;
    if (block) return { ok: false, reason: block.message };
    if (!binding || !hostState.value) {
      return { ok: false, reason: 'Host context is unavailable for this host draft.' };
    }
    const payload = cloneValue(activePayload.value);
    const idempotencyKey = nextIdempotencyKey();
    const request: GuidedRequest = {
      id: prefixedId('guided-req'),
      kind: activeKind.value,
      artifactKind: null,
      stepIndex: activeIndex.value,
      brief: payload.brief,
      frozenBody: payload,
      idempotencyKey,
      outboxMessageKey: idempotencyKey,
      actionId: null,
      jobId: null,
      host: { ...binding },
      greetingTargetScenario: isGreetingStep.value
        ? activeInput.value.greetingTargetScenario || null
        : null,
      greetingMode: activeInput.value.greetingMode,
      state: 'queued',
      phase: null,
      retryAttempt: null,
      retryAfter: null,
      retryAtMs: null,
      artifact: null,
      rawJson: null,
      draftJson: '',
      draftJsonDirty: false,
      draftError: null,
      accepted: false,
      responseId: null,
      finishReason: null,
      diagnostics: null,
      error: null,
      recovered: false,
      createdAt: Date.now(),
    };
    requests.value = [...requests.value, request];
    return submitRequest(request, payload, idempotencyKey);
  }

  async function retryRequest(requestId: string): Promise<GuidedRequestResult> {
    const original = requests.value.find((request) => request.id === requestId);
    if (!original) return { ok: false, reason: 'Request not found.' };
    const block = computeGuidedRetryBlockReason(original, hasLiveRequest.value);
    if (block) return { ok: false, reason: block.message };
    if (!original.frozenBody) {
      return { ok: false, reason: 'The original request body is unavailable for this recovered job.' };
    }
    const payload = cloneValue(original.frozenBody);
    const idempotencyKey = nextIdempotencyKey();
    const request: GuidedRequest = {
      id: prefixedId('guided-req'),
      kind: original.kind,
      artifactKind: null,
      stepIndex: original.stepIndex,
      brief: payload.brief,
      frozenBody: payload,
      idempotencyKey,
      outboxMessageKey: idempotencyKey,
      actionId: null,
      jobId: null,
      host: original.host ? { ...original.host } : null,
      greetingTargetScenario: original.greetingTargetScenario,
      greetingMode: original.greetingMode,
      state: 'queued',
      phase: null,
      retryAttempt: null,
      retryAfter: null,
      retryAtMs: null,
      artifact: null,
      rawJson: null,
      draftJson: '',
      draftJsonDirty: false,
      draftError: null,
      accepted: false,
      responseId: null,
      finishReason: null,
      diagnostics: null,
      error: null,
      recovered: false,
      createdAt: Date.now(),
    };
    requests.value = [...requests.value, request];
    return submitRequest(request, payload, idempotencyKey);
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
    if (targets.length > 0) {
      requests.value = requests.value.map((request) =>
        targets.includes(request.id)
          ? { ...request, state: 'cancelled', error: null, diagnostics: null }
          : request,
      );
    }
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
        reason: 'Cancel the active request before dismissing its card.',
      };
    }
    requests.value = requests.value.filter((entry) => entry.id !== requestId);
    acceptedArtifacts.value = acceptedArtifacts.value.filter(
      (item) => item.requestId !== requestId,
    );
    return { ok: true };
  }

  function setRequestDraft(requestId: string, text: string): void {
    const request = requests.value.find((entry) => entry.id === requestId);
    if (!request) return;
    const parsed = parseGuidedArtifactDraft(text);
    const wasAccepted = request.accepted;
    requests.value = requests.value.map((entry) =>
      entry.id === requestId
        ? {
            ...entry,
            draftJson: text,
            draftError: parsed.error,
            draftJsonDirty: true,
            accepted: wasAccepted ? false : entry.accepted,
          }
        : entry,
    );
    if (wasAccepted) {
      acceptedArtifacts.value = acceptedArtifacts.value.filter(
        (item) => item.requestId !== requestId,
      );
    }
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
      requests.value = requests.value.map((entry) =>
        entry.id === requestId ? { ...entry, draftError: message } : entry,
      );
      return {
        ok: false,
        reason: message,
        error: { message, code: 'validation' },
      };
    }
    const kind = request.artifactKind || request.kind;
    const host = request.host;
    if (!host) {
      return { ok: false, reason: 'This result has no bound host in this window and is read-only.' };
    }
    const accepted: GuidedAcceptedArtifact = {
      requestId: request.id,
      kind,
      host: { ...host },
      stepIndex: request.stepIndex,
      targetScenario: request.greetingTargetScenario,
      mode: request.greetingMode,
      artifact: cloneValue(parsed.value),
      draftJson: request.draftJson,
    };
    const others = acceptedArtifacts.value.filter((item) => item.requestId !== request.id);
    acceptedArtifacts.value = [...others, accepted];
    requests.value = requests.value.map((entry) =>
      entry.id === requestId ? { ...entry, accepted: true, draftError: null } : entry,
    );
    return { ok: true };
  }

  /**
   * Save a lorebook or character result as its own library entry. The user asks
   * for it after reading the result; the universe draft is not touched.
   */
  async function saveToLibrary(requestId: string): Promise<{ ok: boolean; reason?: string }> {
    const request = requests.value.find((entry) => entry.id === requestId);
    if (!request || request.state !== 'done') {
      return { ok: false, reason: 'Only completed results can be saved.' };
    }
    if (request.saving || request.savedAs) return { ok: true };
    const parsed = parseGuidedArtifactDraft(request.draftJson);
    if (!parsed.value) return { ok: false, reason: parsed.error ?? 'Result must be a JSON object.' };
    const kind = request.artifactKind || request.kind;
    const artifact = parsed.value;
    const patch = (next: Partial<GuidedRequest>): void => {
      requests.value = requests.value.map((entry) =>
        entry.id === requestId ? { ...entry, ...next } : entry,
      );
    };
    const library = useLibraryStore();
    patch({ saving: true });
    const saved =
      kind === GUIDED_LOREBOOK_KIND
        ? await library.importLorebook(guidedLorebookBundle(artifact))
        : kind === GUIDED_CHARACTER_KIND
          ? await library.createCharacter(guidedSheetInput(artifact))
          : null;
    if (!saved) {
      patch({ saving: false });
      return { ok: false, reason: library.error?.message ?? 'Unable to save to the library.' };
    }
    patch({ saving: false, savedAs: String(artifact.name ?? '').trim() });
    return { ok: true };
  }

  function finishGuided(): { ok: boolean; reason?: string; error?: UiError } {
    const block = finishBlockReason.value;
    if (block) return { ok: false, reason: block.message };
    const binding = boundHost.value;
    const state = hostState.value;
    if (!binding || !state || !state.hasDraft || !state.value) {
      return { ok: false, reason: 'The host draft is not open. Open the host in its editor before finishing.' };
    }
    const accepted = currentHostAccepted.value.map((item) => ({
      ...item,
      artifact: cloneValue(item.artifact),
    }));
    const merged = applyGuidedMerges(binding.hostKind, state.value, accepted);
    drafts.setValue(draftKey(binding.hostKind, binding.hostId), merged);
    const consumed = new Set(accepted.map((item) => item.requestId));
    acceptedArtifacts.value = acceptedArtifacts.value.filter(
      (item) => !(hostMatch(binding, item.host)),
    );
    requests.value = requests.value.map((request) =>
      consumed.has(request.id) ? { ...request, accepted: false } : request,
    );
    path.value = [];
    activeIndex.value = 0;
    ensurePathForHost();
    recaptureHostSnapshot();
    open.value = false;
    return { ok: true };
  }

  // --- Open / close / recovery ----------------------------------------------
  function close(): void {
    open.value = false;
    abortPreviewTimerAndInvalidate();
    previewLoading.value = false;
  }

  async function openGuidedForHost(host: GuidedHostBinding): Promise<void> {
    const prev = boundHost.value;
    const sameHost =
      prev !== null && prev.hostKind === host.hostKind && prev.hostId === host.hostId;
    if (!sameHost) {
      stepInputs.value = {};
      path.value = [];
      activeIndex.value = 0;
      hostSnapshot.value = null;
    }
    boundHost.value = { hostKind: host.hostKind, hostId: host.hostId };
    open.value = true;
    const acceptedForHost = acceptedArtifacts.value.some(
      (item) =>
        item.host.hostKind === host.hostKind && item.host.hostId === host.hostId,
    );
    const preserveSnapshot = sameHost && acceptedForHost && hostSnapshot.value !== null;
    if (!preserveSnapshot) {
      if (!drafts.get(draftKey(host.hostKind, host.hostId))) {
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
    ensurePathForHost();
    await Promise.all([loadCatalog(), settings.ensureLoaded()]);
    ensurePathForHost();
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

  function buildRecoveredRequest(
    job: JobDoc,
    outboxRow: OutboxRow | undefined,
  ): GuidedRequest {
    const body = extractGuidedBodyFromOutbox(outboxRow);
    const artifactRow = guidedArtifactRowOf(job.artifacts);
    const kind = body?.kind || artifactRow?.kind || 'guided';
    const base: GuidedRequest = {
      id: prefixedId('guided-req'),
      kind,
      artifactKind: artifactRow?.kind || null,
      stepIndex: 0,
      brief: body?.brief ?? '',
      frozenBody: body,
      idempotencyKey: outboxRow?.messageKey ?? '',
      outboxSeq: outboxRow?.seq,
      outboxMessageKey: outboxRow?.messageKey,
      actionId: outboxRow?.actionId ?? (job.action_id || null),
      jobId: job.id,
      host: null,
      greetingTargetScenario: null,
      greetingMode: 'append',
      state: mapJobState(job.state) ?? 'running',
      phase: null,
      retryAttempt: null,
      retryAfter: null,
      retryAtMs: null,
      artifact: null,
      rawJson: null,
      draftJson: '',
      draftJsonDirty: false,
      draftError: null,
      accepted: false,
      responseId: null,
      finishReason: null,
      diagnostics: null,
      error: null,
      recovered: true,
      createdAt: Date.now(),
    };
    return applyJobToRequest(base, job);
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
    await Promise.all([loadCatalog(), settings.ensureLoaded()]);
    const row = findOutboxRowForJob(jobId, job.action_id, outboxRows.value ?? []);
    let existing = requests.value.find(
      (request) =>
        request.jobId === jobId ||
        (request.actionId !== null && job.action_id && request.actionId === job.action_id),
    );
    if (!existing && row) {
      existing = requests.value.find(
        (request) =>
          request.outboxSeq === row.seq ||
          (request.outboxMessageKey !== undefined && request.outboxMessageKey === row.messageKey) ||
          (request.idempotencyKey.length > 0 && request.idempotencyKey === row.messageKey),
      );
    }
    let host: GuidedHostBinding | null = existing?.host ?? null;
    let request = existing ?? null;
    if (!request) {
      if (!host && row) {
        const linked = requests.value.find(
          (entry) =>
            entry.outboxSeq === row.seq ||
            (entry.outboxMessageKey !== undefined && entry.outboxMessageKey === row.messageKey) ||
            (entry.idempotencyKey.length > 0 && entry.idempotencyKey === row.messageKey),
        );
        if (linked?.host) host = { ...linked.host };
      }
      const recovered = buildRecoveredRequest(job, row);
      request = { ...recovered, host };
      requests.value = [...requests.value, request];
    }
    reconcileRequests();
    const current = requests.value.find((entry) => entry.id === request!.id) ?? request;
    request = current;
    host = current.host;
    const prev = boundHost.value;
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
      const acceptedForHost = acceptedArtifacts.value.some(
        (item) => item.host.hostKind === host!.hostKind && item.host.hostId === host!.hostId,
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

  watch(
    [outboxRows, jobDocs],
    () => {
      reconcileRequests();
    },
    { immediate: true, flush: 'sync' },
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
      () => activeInput.value.templateOverride,
      () => activeInput.value.schemaOverride,
      () => activeSchemaError.value,
      () => activeContext.value,
      () => activeInput.value.greetingTargetScenario,
      () => activeInput.value.greetingMode,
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
    hostExistingScenarios,
    needsUniverseConfirm,
    // catalog / stepper
    scopes,
    startKind,
    activeKind,
    activeScope,
    activeKindAvailable,
    stepList,
    activeInput,
    isGreetingStep,
    greetingScenarioOptions,
    activeContext,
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
    next,
    setBrief,
    setConnectionId,
    setTemplateOverride,
    setSchemaOverride,
    setGreetingTarget,
    setGreetingMode,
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
    saveToLibrary,
    finishGuided,
    close,
    openGuidedForHost,
    openGuidedJob,
  };
});
