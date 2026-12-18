import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { GuidedArtifactRow, GuidedCardPayload, JobDoc } from '@/sync';
import type { JsonObject } from '../contracts/common';
import type {
  GuidedPreviewRequestStrict,
  GuidedPreviewResponse,
} from '../contracts/wire.generated';
import {
  clearAcceptedMarkers,
  createGuidedRequest,
  freezeGuidedBody,
  guidedHostSnapshot,
  guidedKindForHost,
  guidedRequestReducer,
  isGuidedHostStale,
  mergeAcceptedArtifacts,
} from './guided-core';
import type {
  GuidedArtifact,
  GuidedGreetingMode,
  GuidedHostContext,
  GuidedMergeResult,
  GuidedRequest,
  GuidedRequestAction,
  GuidedScopeKind,
} from './guided-core';
import { randomId, toUiError } from './helpers';
import { withStepUp } from './step-up';
import type { ActionResult, UiError } from './types';

// Guided generation store: session-local requests (never persisted), frozen
// request bodies reused on retry, live progress/artifact/terminal tracking via
// the outbox + jobs + live documents, preview state, and the Finish merge
// (returns merged results; never writes the server). Registered scope kinds
// come from the catalog (`GuidedCatalogResponse.scopes`), not a fixed union.

export interface GuidedPreviewState {
  loading: boolean;
  data: GuidedPreviewResponse | null;
  error: UiError | null;
}

export interface GuidedGenerateOptions {
  connectionId?: string | null;
  template?: string | null;
  schema?: string | null;
  context?: string | null;
  /** Base host-draft summary for the stale-host guard (defaults to activeHost). */
  hostSnapshot?: string | null;
}

/** Host editor/create-flow registration for host resolution and finish merge. */
export interface GuidedHostBinding {
  id: string;
  resolve: () => GuidedHostContext | null;
  apply?: (result: GuidedMergeResult) => void;
}

/** Session-local input draft for the guided panel (survives dialog close/reopen). */
export interface GuidedPanelInputs {
  kind: GuidedScopeKind;
  connectionId: string | null;
  connectionTouched: boolean;
  brief: string;
  template: string;
  schema: string;
  /** Selected scenario name for greeting merge targets. */
  targetScenario: string | null;
  /** Greeting merge mode for the target scenario. */
  greetingMode: GuidedGreetingMode;
}

export const useGuidedStore = defineStore('guided', () => {
  const requests = ref<GuidedRequest[]>([]);
  const open = ref(false);
  const activeHost = ref<GuidedHostContext | null>(null);
  const activeBindingId = ref<string | null>(null);
  const hostBindings = new Map<string, GuidedHostBinding>();
  const inputs = reactive<GuidedPanelInputs>({
    kind: 'universe',
    connectionId: null,
    connectionTouched: false,
    brief: '',
    template: '',
    schema: '',
    targetScenario: null,
    greetingMode: 'replace',
  });
  const preview = reactive<GuidedPreviewState>({ loading: false, data: null, error: null });
  const lastError = ref<UiError | null>(null);
  let previewSeq = 0;

  const liveSubs = new Map<string, Subscription>();
  onScopeDispose(() => {
    for (const sub of liveSubs.values()) sub.unsubscribe();
    liveSubs.clear();
  });

  const outboxObs = useObservable(sync.observeOutbox(), {
    onError: (err: unknown) => {
      lastError.value = toUiError(err);
    },
  });
  const outboxRows = computed(() => outboxObs.value ?? []);

  const jobsObs = useObservable(sync.observeJobs(), {
    initialValue: [] as JobDoc[],
    onError: (err: unknown) => {
      lastError.value = toUiError(err);
    },
  });
  const jobDocs = computed<JobDoc[]>(() => jobsObs.value ?? []);

  const requestsList = computed(() => requests.value);
  const requestCount = computed(() => requests.value.length);
  const activeRequestCount = computed(
    () => requests.value.filter((req) => req.status === 'queued' || req.status === 'running').length,
  );
  const acceptedRequests = computed(() => requests.value.filter((req) => req.accepted));
  const acceptedCount = computed(() => acceptedRequests.value.length);
  const hasAccepted = computed(() => acceptedCount.value > 0);
  const canMerge = computed(() =>
    requests.value.some((req) => req.accepted && !req.dismissed && req.status === 'done'),
  );
  const hostSummary = computed(() => guidedHostSnapshot(activeHost.value));
  const staleHost = computed(() => isGuidedHostStale(requests.value, hostSummary.value));

  function requestById(id: string): GuidedRequest | undefined {
    return requests.value.find((req) => req.id === id);
  }

  function patchRequest(
    id: string,
    action: GuidedRequestAction,
  ): GuidedRequest | undefined {
    let updated: GuidedRequest | undefined;
    requests.value = requests.value.map((req) => {
      if (req.id !== id) return req;
      const next = guidedRequestReducer(req, action);
      if (next === req) {
        updated = req;
        return req;
      }
      updated = { ...next, updatedAt: Date.now() };
      return updated;
    });
    return updated;
  }

  function updateRequestFields(id: string, patch: Partial<GuidedRequest>): GuidedRequest | undefined {
    let updated: GuidedRequest | undefined;
    requests.value = requests.value.map((req) => {
      if (req.id !== id) return req;
      updated = { ...req, ...patch, updatedAt: Date.now() };
      return updated;
    });
    return updated;
  }

  function unsubscribeProgress(requestId: string): void {
    const sub = liveSubs.get(requestId);
    if (sub) {
      sub.unsubscribe();
      liveSubs.delete(requestId);
    }
  }

  /** Subscribe to the live stage doc for provisional guided text + artifacts. */
  function subscribeProgress(requestId: string, jobId: string): void {
    if (liveSubs.has(requestId)) return;
    const sub = sync.observeLive(jobId).subscribe({
      next: (doc) => {
        if (!doc) return;
        const request = requestById(requestId);
        if (!request || request.status === 'done' || request.status === 'error') return;
        const stage =
          doc.stages.find((entry) => entry.kind === 'guided') ??
          doc.stages.find((entry) => entry.id === 'guided') ??
          doc.stages[0];
        if (stage) {
          const text = stage.text ?? '';
          const current = requestById(requestId);
          if (current && (current.status !== 'running' || current.progressText !== text)) {
            patchRequest(requestId, { type: 'progress', text });
          }
        }
        for (const artifact of doc.artifacts) {
          if (artifact.kind === 'guided') {
            patchRequest(requestId, { type: 'artifact', artifact: artifact.row });
          }
        }
      },
      error: (err: unknown) => {
        lastError.value = toUiError(err);
      },
    });
    liveSubs.set(requestId, sub);
  }

  function syncFromOutbox(): void {
    if (requests.value.length === 0) return;
    const rows = outboxRows.value;
    for (const request of [...requests.value]) {
      if (!request.messageKey) continue;
      if (request.status === 'done' || request.status === 'error') continue;
      const row = rows.find((candidate) => candidate.messageKey === request.messageKey);
      if (!row) continue;
      if (row.state === 'failed') {
        const error = toUiError(row.error);
        patchRequest(request.id, {
          type: 'error',
          error: error.message === 'Request failed' ? { ...error, message: 'Guided generation failed' } : error,
        });
        unsubscribeProgress(request.id);
        continue;
      }
      if (row.jobId) {
        const currentJobId = request.jobId;
        if (currentJobId !== row.jobId) {
          updateRequestFields(request.id, { jobId: row.jobId });
        }
        subscribeProgress(request.id, row.jobId);
        if (request.status === 'queued') patchRequest(request.id, { type: 'running' });
      } else if (row.state === 'inflight' && request.status === 'queued') {
        patchRequest(request.id, { type: 'running' });
      }
    }
  }

  function syncFromJobs(): void {
    if (requests.value.length === 0) return;
    const jobs = jobDocs.value;
    for (const request of [...requests.value]) {
      if (!request.jobId) continue;
      if (request.status === 'done' || request.status === 'error') continue;
      const job = jobs.find((candidate) => candidate.id === request.jobId);
      if (!job) continue;
      // Guided artifacts land on the job doc during streaming and at terminal.
      if (job.artifacts && job.artifacts.length > 0) {
        for (const artifact of job.artifacts) {
          if (artifact.kind === 'guided') {
            patchRequest(request.id, { type: 'artifact', artifact: artifact.row });
          }
        }
      }
      if (job.state === 'running' || job.state === 'queued') {
        if (request.status === 'queued') patchRequest(request.id, { type: 'running' });
      } else if (job.state === 'done') {
        updateRequestFields(request.id, { progressText: '' });
        patchRequest(request.id, { type: 'done' });
        unsubscribeProgress(request.id);
      } else if (job.state === 'cancelled') {
        patchRequest(request.id, { type: 'cancelled' });
        unsubscribeProgress(request.id);
      } else if (job.state === 'error') {
        patchRequest(request.id, {
          type: 'error',
          error: {
            message: job.error ?? 'Guided generation failed',
            code: job.code ?? 'guided',
            requestId: job.request_id ?? undefined,
          },
        });
        unsubscribeProgress(request.id);
      }
    }
  }

  watch(
    outboxRows,
    () => {
      syncFromOutbox();
      syncFromJobs();
    },
    { immediate: true },
  );
  watch(jobDocs, () => syncFromJobs());

  // The guided catalog is owned by settings.guidedCatalog (records mirror);
  // this store holds session-local requests, preview state, and merge output.

  async function submitRequest(id: string): Promise<boolean> {
    const request = requestById(id);
    if (!request) return false;
    const messageKey = `guided:${request.id}:${request.attempt}`;
    try {
      const result = await sync.guided.card(request.body, messageKey);
      updateRequestFields(id, {
        status: 'queued',
        error: null,
        messageKey: result.messageKey,
        outboxSeq: result.outboxSeq ?? null,
      });
      syncFromOutbox();
      return true;
    } catch (err) {
      const ui = toUiError(err);
      patchRequest(id, { type: 'error', error: ui });
      lastError.value = ui;
      return false;
    }
  }

  /**
   * Freeze a request body from the current inputs and submit the guided card
   * action. The frozen body is stored on the request and reused by retry.
   */
  async function generate(
    kind: GuidedScopeKind,
    brief: string,
    opts: GuidedGenerateOptions = {},
  ): Promise<ActionResult<string>> {
    if (brief.trim().length === 0) {
      return { ok: false, reason: 'A brief is required to generate' };
    }
    const body = freezeGuidedBody({
      kind,
      brief,
      connectionId: opts.connectionId,
      template: opts.template,
      schema: opts.schema,
      context: opts.context,
    });
    const hostSnapshot =
      opts.hostSnapshot !== undefined && opts.hostSnapshot !== null
        ? opts.hostSnapshot
        : guidedHostSnapshot(activeHost.value);
    const request = createGuidedRequest({ id: randomId('guided'), body, hostSnapshot });
    requests.value = [...requests.value, request];
    lastError.value = null;
    const ok = await submitRequest(request.id);
    if (!ok) {
      return { ok: false, error: requestById(request.id)?.error ?? undefined, reason: 'Failed to start guided generation' };
    }
    return { ok: true, value: request.id };
  }

  /** Cancel the active guided job (guided cancel action). */
  async function cancel(id: string): Promise<ActionResult> {
    const request = requestById(id);
    if (!request) return { ok: false, reason: 'Request not found' };
    if (request.status !== 'queued' && request.status !== 'running') {
      return { ok: false, reason: 'Request is not running' };
    }
    try {
      await sync.guidedCancel({
        // Own group so the guided card action's group lock cannot delay cancel.
        group: `guided:cancel:${id}`,
        idempotencyKey: `guided:cancel:${id}:${randomId('cancel')}`,
      });
      return { ok: true };
    } catch (err) {
      const ui = toUiError(err);
      lastError.value = ui;
      return { ok: false, error: ui };
    }
  }

  /** Retry an errored request with the same frozen body (attempt increments). */
  async function retry(id: string): Promise<ActionResult<string>> {
    const request = requestById(id);
    if (!request) return { ok: false, reason: 'Request not found' };
    if (request.status !== 'error') return { ok: false, reason: 'Only failed requests can be retried' };
    unsubscribeProgress(id);
    patchRequest(id, { type: 'retry' });
    const ok = await submitRequest(id);
    if (!ok) {
      return { ok: false, error: requestById(id)?.error ?? undefined, reason: 'Retry failed' };
    }
    return { ok: true, value: id };
  }

  /** Mark a completed request's artifact as accepted for the Finish merge. */
  function accept(id: string): boolean {
    const updated = patchRequest(id, { type: 'accept' });
    return updated?.accepted === true;
  }

  /** Edit a completed, unaccepted request's artifact before accepting it. */
  function updateArtifact(id: string, data: JsonObject): boolean {
    const request = requestById(id);
    if (
      !request ||
      request.status !== 'done' ||
      request.accepted ||
      request.dismissed ||
      request.artifacts.length === 0
    ) {
      return false;
    }
    const existing = request.artifacts[request.artifacts.length - 1];
    const kind = existing?.kind ?? request.kind;
    const updated = patchRequest(id, {
      type: 'artifact-edit',
      artifact: { kind, artifact: data },
    });
    return updated !== undefined;
  }

  function dismiss(id: string): boolean {
    const updated = patchRequest(id, { type: 'dismiss' });
    return updated?.dismissed === true;
  }

  /** Clear accepted markers (host save/discard). */
  function clearAccepted(): void {
    requests.value = clearAcceptedMarkers(requests.value);
  }

  /** Merge accepted artifacts into a result object; never writes the server. */
  function mergeAccepted(host?: GuidedHostContext | null): GuidedMergeResult | null {
    return mergeAcceptedArtifacts(requests.value, host ?? activeHost.value);
  }

  // --- Host bindings ---------------------------------------------------------

  function sameHostIdentity(a: GuidedHostContext, b: GuidedHostContext): boolean {
    return (
      (a.surface ?? '') === (b.surface ?? '') &&
      (a.entityKind ?? '') === (b.entityKind ?? '') &&
      (a.entityId ?? null) === (b.entityId ?? null)
    );
  }

  function findBindingForHost(host: GuidedHostContext): GuidedHostBinding | undefined {
    for (const binding of hostBindings.values()) {
      let candidate: GuidedHostContext | null = null;
      try {
        candidate = binding.resolve();
      } catch {
        candidate = null;
      }
      if (candidate && sameHostIdentity(candidate, host)) return binding;
    }
    return undefined;
  }

  function resolveBoundHost(): { host: GuidedHostContext | null; bindingId: string | null } {
    const bindings = [...hostBindings.values()].reverse();
    for (const binding of bindings) {
      let candidate: GuidedHostContext | null = null;
      try {
        candidate = binding.resolve();
      } catch {
        candidate = null;
      }
      if (candidate) return { host: candidate, bindingId: binding.id };
    }
    return { host: null, bindingId: null };
  }

  /** Register the mounted host editor/create flow for resolution and finish apply. */
  function bindHost(binding: GuidedHostBinding): () => void {
    hostBindings.delete(binding.id);
    hostBindings.set(binding.id, binding);
    return () => {
      hostBindings.delete(binding.id);
      if (activeBindingId.value === binding.id) {
        activeBindingId.value = null;
        if (!open.value) activeHost.value = null;
      }
    };
  }

  /** Refresh activeHost from the bound host (e.g. after host draft edits). */
  function refreshHost(): GuidedHostContext | null {
    const binding = activeBindingId.value ? hostBindings.get(activeBindingId.value) : undefined;
    if (binding) {
      activeHost.value = binding.resolve();
      return activeHost.value;
    }
    if (activeHost.value) {
      const matched = findBindingForHost(activeHost.value);
      if (matched) {
        activeBindingId.value = matched.id;
        activeHost.value = matched.resolve();
      }
    }
    return activeHost.value;
  }

  function openDialog(host?: GuidedHostContext): void {
    const target =
      host !== undefined
        ? { host, bindingId: findBindingForHost(host)?.id ?? null }
        : resolveBoundHost();
    activeHost.value = target.host;
    activeBindingId.value = target.bindingId;
    const hints = target.host;
    if (hints?.step) {
      inputs.kind = hints.step;
    } else if (requests.value.length === 0) {
      inputs.kind = guidedKindForHost(hints);
    }
    if (hints && hints.targetScenario !== undefined) {
      inputs.targetScenario = hints.targetScenario;
    }
    open.value = true;
  }

  /** Close the dialog view; requests and input draft stay until Finish/Cancel. */
  function closeDialog(): void {
    open.value = false;
    clearPreview();
  }

  /** Cancel/close forced: closes the dialog and drops all session requests. */
  function forceClose(): void {
    for (const id of [...liveSubs.keys()]) unsubscribeProgress(id);
    requests.value = [];
    activeHost.value = null;
    activeBindingId.value = null;
    open.value = false;
    clearPreview();
  }

  /**
   * Finish: merge accepted artifacts, hand the result to the bound host
   * (only the active binding applies), then clear session requests and close.
   */
  function finishMerge(): GuidedMergeResult | null {
    const merged = mergeAcceptedArtifacts(requests.value, activeHost.value);
    if (!merged) return null;
    const binding = activeBindingId.value
      ? hostBindings.get(activeBindingId.value)
      : activeHost.value
        ? findBindingForHost(activeHost.value)
        : undefined;
    if (binding?.apply) binding.apply(merged);
    for (const id of [...liveSubs.keys()]) unsubscribeProgress(id);
    requests.value = [];
    activeHost.value = null;
    activeBindingId.value = null;
    open.value = false;
    clearPreview();
    return merged;
  }

  function recoverJobRequest(job: JobDoc): GuidedRequest {
    const artifacts: GuidedArtifact[] = [];
    for (const doc of job.artifacts ?? []) {
      if (doc.kind !== 'guided') continue;
      const row = doc.row as GuidedArtifactRow;
      if (!row || typeof row !== 'object') continue;
      artifacts.push({
        kind: typeof row.kind === 'string' && row.kind.length > 0 ? row.kind : 'universe',
        artifact: row.artifact,
      });
    }
    const outbox = outboxRows.value.find((row) => row.jobId === job.id && row.payload);
    const payload =
      outbox?.payload && typeof outbox.payload === 'object'
        ? (outbox.payload as Partial<GuidedCardPayload>)
        : undefined;
    const hasPayload = Boolean(
      payload && typeof payload.kind === 'string' && typeof payload.brief === 'string',
    );
    let body: GuidedCardPayload;
    if (hasPayload && payload) {
      body = freezeGuidedBody({
        kind: payload.kind as string,
        brief: payload.brief as string,
        connectionId: payload.connection_id,
        template: payload.template,
        schema: payload.schema,
        context: payload.context,
      });
    } else {
      const kind = artifacts[artifacts.length - 1]?.kind ?? 'universe';
      body = freezeGuidedBody({ kind, brief: '' });
    }
    const request = createGuidedRequest({
      id: `guided-job:${job.id}`,
      body,
      hostSnapshot: typeof payload?.context === 'string' ? payload.context : '',
      hasFrozenBody: hasPayload,
      now: typeof job.created_at === 'number' ? job.created_at : Date.now(),
    });
    request.jobId = job.id;
    request.messageKey = outbox?.messageKey ?? null;
    request.outboxSeq = outbox?.seq ?? null;
    request.artifacts = artifacts;
    switch (job.state) {
      case 'done':
        request.status = 'done';
        break;
      case 'cancelled':
        request.status = 'error';
        request.error = { message: 'Generation cancelled', code: 'cancelled' };
        break;
      case 'error':
        request.status = 'error';
        request.error = {
          message: job.error ?? 'Guided generation failed',
          code: job.code ?? 'guided',
          requestId: job.request_id ?? undefined,
        };
        break;
      case 'running':
        request.status = 'running';
        break;
      default:
        request.status = 'queued';
        break;
    }
    return request;
  }

  /**
   * Open a guided job from a notification/job card: recover its frozen body
   * (outbox payload) and artifact from the job mirror when the session request
   * is gone, resolve the bound host, and open the dialog.
   */
  function openJob(jobId: string): void {
    const job = jobDocs.value.find((candidate) => candidate.id === jobId);
    openDialog();
    let request = requests.value.find((candidate) => candidate.jobId === jobId);
    if (!request && job) {
      request = recoverJobRequest(job);
      if (!request.hostSnapshot) request.hostSnapshot = guidedHostSnapshot(activeHost.value);
      requests.value = [...requests.value, request];
    }
    if (request && request.jobId && (request.status === 'queued' || request.status === 'running')) {
      subscribeProgress(request.id, request.jobId);
    }
  }

  function discardRequests(): void {
    for (const id of [...liveSubs.keys()]) unsubscribeProgress(id);
    requests.value = [];
  }

  async function previewRequest(
    body: GuidedPreviewRequestStrict,
  ): Promise<GuidedPreviewResponse | null> {
    const seq = ++previewSeq;
    preview.loading = true;
    preview.error = null;
    try {
      const res = await withStepUp(() => sync.guided.preview(body));
      if (seq !== previewSeq) return res;
      preview.data = res;
      return res;
    } catch (err) {
      if (seq === previewSeq) {
        preview.error = toUiError(err);
        preview.data = null;
      }
      return null;
    } finally {
      if (seq === previewSeq) preview.loading = false;
    }
  }

  function clearPreview(): void {
    previewSeq++;
    preview.loading = false;
    preview.data = null;
    preview.error = null;
  }

  function clearError(): void {
    lastError.value = null;
  }

  return {
    // state
    requests,
    requestsList,
    open,
    activeHost,
    activeBindingId,
    inputs,
    preview,
    lastError,
    // getters
    requestCount,
    activeRequestCount,
    acceptedRequests,
    acceptedCount,
    hasAccepted,
    canMerge,
    hostSummary,
    staleHost,
    requestById,
    // dialog
    openDialog,
    closeDialog,
    forceClose,
    discardRequests,
    finishMerge,
    openJob,
    // host bindings
    bindHost,
    refreshHost,
    // requests
    generate,
    submitRequest,
    cancel,
    retry,
    accept,
    dismiss,
    updateArtifact,
    clearAccepted,
    mergeAccepted,
    // preview
    previewRequest,
    clearPreview,
    clearError,
  };
});

export type {
  GuidedArtifact,
  GuidedArtifactRow,
  GuidedGreetingMode,
  GuidedHostContext,
  GuidedMergeResult,
  GuidedRequest,
  GuidedScopeKind,
};
