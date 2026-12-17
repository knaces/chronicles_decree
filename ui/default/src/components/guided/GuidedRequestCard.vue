<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button, Message, ProgressSpinner, Tag, Textarea, useToast } from 'openvue';
import { useGuidedStore } from '@/stores';
import type { GuidedRequest } from '@/stores';
import { copyText, prettyJson, truncateText } from '../surfaces/surface-utils';
import {
  artifactRawJson,
  extractGuidedDiagnostics,
  guidedDiagnosticHint,
  guidedKindLabel,
  guidedStatusLabel,
  guidedStatusSeverity,
  parseJsonObjectInput,
  requestCanAccept,
  requestCanCancel,
  requestCanDismiss,
  requestCanRetry,
  requestLatestData,
  summarizeGuidedArtifact,
} from './guided-helpers';

// One guided request card: kind/status/attempt, streaming progress, per-kind
// artifact preview, editable preview before Accept, inline error with
// diagnostics (D-144 fields + shorten/retry hints), frozen request body, and
// Accept/Dismiss/Retry/Cancel actions through the store.

const props = defineProps<{ request: GuidedRequest }>();

const guided = useGuidedStore();
const toast = useToast();
const busy = ref(false);
const actionError = ref<string | null>(null);
const editing = ref(false);
const editText = ref('');
const editError = ref<string | null>(null);

const kindLabel = computed(() => guidedKindLabel(props.request.kind));
const statusLabel = computed(() => guidedStatusLabel(props.request.status));
const statusSeverity = computed(() => guidedStatusSeverity(props.request.status));
const isActive = computed(
  () => props.request.status === 'queued' || props.request.status === 'running',
);
const canCancel = computed(() => requestCanCancel(props.request));
const canAccept = computed(() => requestCanAccept(props.request));
const canRetry = computed(() => requestCanRetry(props.request));
const canDismiss = computed(() => requestCanDismiss(props.request));

const artifact = computed(() => {
  const list = props.request.artifacts;
  return list.length > 0 ? list[list.length - 1] ?? null : null;
});
const artifactData = computed(() => requestLatestData(props.request));
const artifactSummary = computed(() => {
  const data = artifactData.value;
  if (!data) return null;
  return summarizeGuidedArtifact(props.request.kind, data);
});
const rawResult = computed(() => (artifact.value ? artifactRawJson(artifact.value) : ''));
const bodyText = computed(() => prettyJson(props.request.body));
const briefText = computed(() => truncateText(props.request.brief, 220));
const diagnostics = computed(() => extractGuidedDiagnostics(props.request.error));
const diagnosticHint = computed(() => guidedDiagnosticHint(diagnostics.value));
const errorText = computed(() => props.request.error?.message ?? 'Guided generation failed');
const diagnosticText = computed(() =>
  prettyJson({
    message: props.request.error?.message ?? null,
    code: props.request.error?.code ?? null,
    requestId: props.request.error?.requestId ?? null,
    diagnostics: diagnostics.value,
  }),
);

async function showCopy(text: string, label: string): Promise<void> {
  const ok = await copyText(text);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? `${label} copied` : 'Copy failed',
    detail: text.length > 80 ? `${text.slice(0, 77)}...` : text,
    life: 1800,
    group: 'guided',
  });
}

function onEditStart(): void {
  if (!canAccept.value) return;
  editText.value = prettyJson(artifact.value?.artifact ?? {});
  editError.value = null;
  editing.value = true;
}

function onEditCancel(): void {
  editing.value = false;
  editError.value = null;
}

function onEditSave(): void {
  const parsed = parseJsonObjectInput(editText.value);
  if (!parsed.ok) {
    editError.value = parsed.error;
    return;
  }
  if (!parsed.value) {
    editError.value = 'Result must be a JSON object';
    return;
  }
  const ok = guided.updateArtifact(props.request.id, parsed.value);
  if (!ok) {
    editError.value = 'This result can no longer be edited';
    return;
  }
  editing.value = false;
  editError.value = null;
}

function onAccept(): void {
  if (editing.value) return;
  actionError.value = null;
  const ok = guided.accept(props.request.id);
  if (!ok) actionError.value = 'This request cannot be accepted';
}

function onDismiss(): void {
  actionError.value = null;
  guided.dismiss(props.request.id);
}

async function onRetry(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  actionError.value = null;
  try {
    const result = await guided.retry(props.request.id);
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Retry failed';
    }
  } finally {
    busy.value = false;
  }
}

async function onCancel(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  actionError.value = null;
  try {
    const result = await guided.cancel(props.request.id);
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Cancel failed';
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <article class="guided-card u-col u-gap-2" :aria-label="`Guided ${kindLabel} request`">
    <header class="u-flex u-gap-2" style="align-items: flex-start; justify-content: space-between">
      <div class="u-col" style="min-width: 0; gap: 0.1rem">
        <strong style="font-size: 0.88rem">{{ kindLabel }} request</strong>
        <span class="u-muted" style="font-size: 0.74rem">
          Attempt {{ request.attempt }} - request {{ request.id }}
        </span>
      </div>
      <div class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
        <Tag v-if="request.accepted" value="Accepted" severity="success" />
        <Tag :value="statusLabel" :severity="statusSeverity" />
      </div>
    </header>

    <p class="guided-brief">{{ briefText }}</p>

    <div v-if="isActive" class="u-col u-gap-1" role="status">
      <div class="u-flex u-gap-2" style="align-items: center">
        <ProgressSpinner style="width: 1.1rem; height: 1.1rem" stroke-width="3" />
        <span style="font-size: 0.8rem">{{ statusLabel }} (attempt {{ request.attempt }})</span>
      </div>
      <div v-if="request.progressText" class="guided-progress">
        {{ request.progressText }}<span class="stream-caret" aria-hidden="true"></span>
      </div>
    </div>

    <template v-else-if="request.status === 'done'">
      <template v-if="!editing">
        <div v-if="artifactSummary" class="guided-artifact u-col u-gap-1">
          <strong style="font-size: 0.9rem">{{ artifactSummary.title }}</strong>
          <p v-if="artifactSummary.subtitle" class="u-muted guided-subtitle">
            {{ artifactSummary.subtitle }}
          </p>
          <div v-for="line in artifactSummary.lines" :key="line.label" class="u-col" style="gap: 0.15rem">
            <span class="guided-line-label">{{ line.label }}</span>
            <p v-if="line.text" class="guided-line-text">{{ line.text }}</p>
            <ul v-if="line.items && line.items.length > 0" class="guided-line-items">
              <li v-for="(item, index) in line.items" :key="index">{{ item }}</li>
            </ul>
          </div>
        </div>
        <Message v-else severity="warn" :closable="false">
          Completed without a structured artifact payload.
        </Message>
        <div v-if="canAccept" class="u-flex u-gap-2">
          <Button
            label="Edit before accept"
            size="small"
            severity="secondary"
            text
            :disabled="busy"
            @click="onEditStart"
          />
        </div>
        <details v-if="rawResult" class="guided-details">
          <summary>Raw result JSON</summary>
          <pre>{{ rawResult }}</pre>
        </details>
      </template>
      <div v-else class="u-col u-gap-2">
        <label class="guided-line-label" :for="`guided-edit-${request.id}`">Edit result JSON</label>
        <Textarea
          :id="`guided-edit-${request.id}`"
          aria-label="Edit result JSON"
          :model-value="editText"
          :auto-resize="true"
          rows="6"
          :invalid="editError !== null"
          fluid
          @update:model-value="(value: string | undefined) => (editText = value ?? '')"
        />
        <Message v-if="editError" severity="error" :closable="false">
          {{ editError }}
        </Message>
        <div class="u-flex u-gap-2">
          <Button label="Save edit" size="small" :disabled="busy" @click="onEditSave" />
          <Button label="Cancel edit" size="small" severity="secondary" text @click="onEditCancel" />
        </div>
      </div>
    </template>

    <template v-else>
      <Message severity="error" :closable="false">
        <div class="u-col u-gap-1" style="min-width: 0">
          <span style="overflow-wrap: anywhere">{{ errorText }}</span>
          <span v-if="request.error?.code" class="u-muted" style="font-size: 0.75rem">
            Code: {{ request.error.code }}
          </span>
          <div
            v-if="request.error?.requestId"
            class="u-flex u-gap-2"
            style="align-items: center; flex-wrap: wrap"
          >
            <span style="font-size: 0.75rem">Request {{ request.error.requestId }}</span>
            <Button
              label="Copy request id"
              size="small"
              text
              @click="showCopy(request.error?.requestId ?? '', 'Request id')"
            />
          </div>

          <template v-if="diagnostics">
            <dl class="guided-diag">
              <template v-if="diagnostics.finishReason">
                <dt>Finish reason</dt>
                <dd>{{ diagnostics.finishReason }}</dd>
              </template>
              <template v-if="diagnostics.truncationCause || diagnostics.truncated">
                <dt>Truncation cause</dt>
                <dd>{{ diagnostics.truncationCause ?? 'truncated' }}</dd>
              </template>
              <template v-if="diagnostics.responseId">
                <dt>Response id</dt>
                <dd>{{ diagnostics.responseId }}</dd>
              </template>
              <template v-if="diagnostics.reason">
                <dt>Reason</dt>
                <dd>{{ diagnostics.reason }}</dd>
              </template>
            </dl>
            <div v-if="diagnostics.validationErrors.length > 0" class="u-col" style="gap: 0.15rem">
              <span class="guided-line-label">Validation errors</span>
              <ul class="guided-line-items">
                <li v-for="(entry, index) in diagnostics.validationErrors" :key="index">
                  {{ entry.path ? `${entry.path}: ` : '' }}{{ entry.message }}
                </li>
              </ul>
            </div>
            <div v-if="diagnostics.rawTail" class="u-col" style="gap: 0.15rem">
              <span class="guided-line-label">Raw output tail</span>
              <pre class="guided-raw-tail">{{ diagnostics.rawTail }}</pre>
              <div>
                <Button
                  label="Copy raw tail"
                  size="small"
                  text
                  @click="showCopy(diagnostics.rawTail, 'Raw tail')"
                />
              </div>
            </div>
            <p v-if="diagnosticHint" class="u-muted" style="margin: 0; font-size: 0.75rem">
              {{ diagnosticHint }}
            </p>
            <div>
              <Button
                label="Copy diagnostics"
                size="small"
                text
                @click="showCopy(diagnosticText, 'Diagnostics')"
              />
            </div>
          </template>
        </div>
      </Message>
    </template>

    <div v-if="actionError" class="guided-card-error" role="alert">{{ actionError }}</div>

    <details class="guided-details">
      <summary>Frozen request body</summary>
      <pre>{{ bodyText }}</pre>
    </details>

    <footer class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
      <Button
        v-if="canCancel"
        label="Cancel"
        size="small"
        severity="secondary"
        :loading="busy"
        @click="onCancel"
      />
      <Button
        v-if="canAccept"
        label="Accept"
        size="small"
        :disabled="busy || editing"
        @click="onAccept"
      />
      <Button
        v-if="canRetry"
        label="Retry"
        size="small"
        severity="secondary"
        :loading="busy"
        @click="onRetry"
      />
      <Button v-if="canDismiss" label="Dismiss" size="small" text :disabled="busy" @click="onDismiss" />
    </footer>
  </article>
</template>

<style scoped>
.guided-card {
  padding: 0.65rem 0.75rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 8px;
  background: var(--p-content-background, transparent);
  min-width: 0;
}
.guided-brief {
  margin: 0;
  font-size: 0.8rem;
  overflow-wrap: anywhere;
}
.guided-progress {
  font-size: 0.8rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 0.35rem 0.45rem;
  border-radius: 6px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  max-height: 9rem;
  overflow-y: auto;
}
.guided-artifact {
  padding: 0.5rem;
  border-radius: 6px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.05));
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.18));
  min-width: 0;
}
.guided-subtitle {
  margin: 0;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.guided-line-label {
  font-size: 0.72rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.02em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.guided-line-text {
  margin: 0;
  font-size: 0.8rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.guided-line-items {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.guided-details {
  font-size: 0.76rem;
  min-width: 0;
}
.guided-details summary {
  cursor: pointer;
}
.guided-details pre {
  margin: 0.3rem 0 0;
  padding: 0.45rem;
  border-radius: 6px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 12rem;
  overflow-y: auto;
}
.guided-diag {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.1rem 0.5rem;
  margin: 0.25rem 0 0;
  font-size: 0.75rem;
}
.guided-diag dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.guided-diag dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.guided-raw-tail {
  margin: 0;
  padding: 0.35rem;
  border-radius: 5px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 8rem;
  overflow-y: auto;
  font-size: 0.72rem;
}
.guided-card-error {
  padding: 0.3rem 0.45rem;
  border-radius: 6px;
  font-size: 0.76rem;
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
  overflow-wrap: anywhere;
}
</style>
