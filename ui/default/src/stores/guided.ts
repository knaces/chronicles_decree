import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { GuidedArtifactRow, JobDoc } from '@/sync';
import type { JsonObject } from '../contracts/common';
import type {
  GuidedCatalogResponse,
  GuidedPreviewRequestStrict,
  GuidedPreviewResponse,
  GuidedScopeResponse,
} from '../contracts/wire.generated';
import {
  clearAcceptedMarkers,
  createGuidedRequest,
  freezeGuidedBody,
  guidedRequestReducer,
  mergeAcceptedArtifacts,
} from './guided-core';
import type {
  GuidedArtifact,
  GuidedHostContext,
  GuidedMergeResult,
  GuidedRequest,
  GuidedRequestAction,
  GuidedScopeKind,
} from './guided-core';
import { randomId, toUiError } from './helpers';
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
}

/** Session-local input draft for the guided panel (survives dialog close/reopen). */
export interface GuidedPanelInputs {
  kind: GuidedScopeKind;
  connectionId: string | null;
  connectionTouched: boolean;
  brief: string;
  template: string;
  schema: string;
}

export const useGuidedStore = defineStore('guided', () => {
  const requests = ref<GuidedRequest[]>([]);
  const open = ref(false);
  const activeHost = ref<GuidedHostContext | null>(null);
  const inputs = reactive<GuidedPanelInputs>({
    kind: 'universe',
    connectionId: null,
    connectionTouched: false,
    brief: '',
    template: '',
    schema: '',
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

  const catalog = ref<GuidedCatalogResponse | null>(null);
  const scopes = computed<GuidedScopeResponse[]>(() => catalog.value?.scopes ?? []);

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

  async function refreshCatalog(): Promise<GuidedCatalogResponse | null> {
    try {
      const res = await sync.guided.get();
      catalog.value = res;
      lastError.value = null;
      return res;
    } catch (err) {
      lastError.value = toUiError(err);
      return null;
    }
  }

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
    });
    const request = createGuidedRequest({ id: randomId('guided'), body });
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

  function openDialog(host?: GuidedHostContext): void {
    open.value = true;
    if (host !== undefined) activeHost.value = host;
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
    open.value = false;
    clearPreview();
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
      const res = await sync.guided.preview(body);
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
    inputs,
    preview,
    lastError,
    catalog,
    scopes,
    // getters
    requestCount,
    activeRequestCount,
    acceptedRequests,
    acceptedCount,
    hasAccepted,
    canMerge,
    requestById,
    // dialog
    openDialog,
    closeDialog,
    forceClose,
    discardRequests,
    // requests
    refreshCatalog,
    generate,
    submitRequest,
    cancel,
    retry,
    accept,
    dismiss,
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
  GuidedHostContext,
  GuidedMergeResult,
  GuidedRequest,
  GuidedScopeKind,
};
