<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Button,
  Fieldset,
  Message,
  Select,
  Tag,
  Textarea,
} from 'openvue';
import { useGuidedStore, useSettingsStore } from '@/stores';
import type { GuidedGenerateOptions } from '@/stores';
import type { GuidedScopeKind } from '@/stores';
import {
  GUIDED_SCOPE_KINDS,
  buildGuidedPreviewBody,
  generateDisabledReason,
  guidedKindLabel,
  guidedStatusLabel,
  parseJsonObjectInput,
  summarizeGuidedHostContext,
} from './guided-helpers';
import type { GuidedInputSnapshot } from './guided-helpers';
import GuidedRequestCard from './GuidedRequestCard.vue';
import { prettyJson, truncateText } from '../surfaces/surface-utils';
import { chatConnections } from '../collections/collection-helpers';

// Guided generation split view: inputs pane (connection, brief, host draft
// context, kind, scenario options, advanced overrides, debounced preview fit
// report, Generate with explicit disabled reason) and requests pane (one card
// per session request). Finish/Cancel are emitted for the dialog wrapper.

const emit = defineEmits<{
  (e: 'finish'): void;
  (e: 'cancel'): void;
}>();

const settings = useSettingsStore();
const guided = useGuidedStore();

// Inputs live in the guided store so closing the dialog (X/Escape) and
// reopening keeps the in-progress brief, connection, kind, and overrides.
const kind = computed<GuidedScopeKind>({
  get: () => guided.inputs.kind,
  set: (value) => {
    guided.inputs.kind = value;
  },
});
const connectionId = computed<string | null>({
  get: () => guided.inputs.connectionId,
  set: (value) => {
    guided.inputs.connectionId = value;
  },
});
const brief = computed<string>({
  get: () => guided.inputs.brief,
  set: (value) => {
    guided.inputs.brief = value;
  },
});
const templateOverride = computed<string>({
  get: () => guided.inputs.template,
  set: (value) => {
    guided.inputs.template = value;
  },
});
const schemaOverride = computed<string>({
  get: () => guided.inputs.schema,
  set: (value) => {
    guided.inputs.schema = value;
  },
});

const generating = ref(false);
const generateError = ref<string | null>(null);
const previewPending = ref(false);
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewRequestSeq = 0;

const kindOptions = computed(() => {
  const scopes = settings.guidedCatalog?.scopes ?? [];
  if (scopes.length > 0) {
    return scopes.map((scope) => ({
      value: scope.kind,
      label: scope.label ?? guidedKindLabel(scope.kind),
      description: scope.description ?? '',
    }));
  }
  return GUIDED_SCOPE_KINDS.map((value) => ({
    value,
    label: guidedKindLabel(value),
    description: '',
  }));
});

const selectedKindDescription = computed(
  () => kindOptions.value.find((option) => option.value === kind.value)?.description ?? '',
);

const chatConnectionList = computed(() => chatConnections(settings.connections));

const connectionOptions = computed(() =>
  chatConnectionList.value.map((connection) => ({
    value: connection.id,
    label: connection.model ? `${connection.name} (${connection.model})` : connection.name,
  })),
);

function defaultConnectionId(): string | null {
  const chatIds = new Set(chatConnectionList.value.map((connection) => connection.id));
  const roleDefault = settings.defaultConnectionForRole('guided.connection_id');
  if (roleDefault && chatIds.has(roleDefault)) return roleDefault;
  const catalogDefault = settings.guidedCatalog?.connection_id;
  if (catalogDefault && chatIds.has(catalogDefault)) return catalogDefault;
  return chatConnectionList.value[0]?.id ?? null;
}

watch(
  () => [settings.loaded, settings.connections.map((c) => `${c.id}:${c.type}`).join(','), settings.connectionRoles],
  () => {
    const chatIds = new Set(chatConnectionList.value.map((connection) => connection.id));
    if (!guided.inputs.connectionTouched) {
      const preferred = defaultConnectionId();
      if (preferred) connectionId.value = preferred;
      return;
    }
    if (connectionId.value && !chatIds.has(connectionId.value)) {
      connectionId.value = null;
    }
  },
  { immediate: true },
);

const host = computed(() => guided.activeHost);
const hostSummary = computed(() => {
  const current = host.value;
  if (!current) return '';
  const parts = [current.surface];
  if (current.entityKind) parts.push(current.entityKind);
  if (current.entityId) parts.push(current.entityId);
  return parts.join(' / ');
});
const hostDraftText = computed(() => prettyJson(host.value?.draft ?? {}));

const schemaParse = computed(() => parseJsonObjectInput(schemaOverride.value));
const schemaError = computed(() => (schemaParse.value.ok ? null : schemaParse.value.error));

const snapshot = computed<GuidedInputSnapshot>(() => ({
  kind: kind.value,
  connectionId: connectionId.value,
  brief: brief.value,
  template: templateOverride.value,
  schema: schemaOverride.value,
  context: summarizeGuidedHostContext(host.value),
}));

const previewLoading = computed(() => guided.preview.loading || previewPending.value);
const disabledReason = computed(() =>
  generateDisabledReason({
    kind: kind.value,
    connectionId: connectionId.value,
    brief: brief.value,
    schemaError: schemaError.value,
    preview: {
      loading: previewLoading.value,
      data: guided.preview.data,
      error: guided.preview.error,
    },
  }),
);

function clearPreviewTimer(): void {
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
}

async function runPreview(seq: number): Promise<void> {
  try {
    if (!schemaParse.value.ok) {
      guided.clearPreview();
      return;
    }
    await guided.previewRequest(buildGuidedPreviewBody(snapshot.value));
  } finally {
    if (seq === previewRequestSeq) previewPending.value = false;
  }
}

function schedulePreview(): void {
  clearPreviewTimer();
  if (!schemaParse.value.ok) {
    previewRequestSeq += 1;
    guided.clearPreview();
    previewPending.value = false;
    return;
  }
  previewPending.value = true;
  const seq = ++previewRequestSeq;
  previewTimer = setTimeout(() => {
    previewTimer = null;
    void runPreview(seq);
  }, 350);
}

function onPreview(): void {
  clearPreviewTimer();
  if (!schemaParse.value.ok) {
    previewRequestSeq += 1;
    guided.clearPreview();
    previewPending.value = false;
    return;
  }
  previewPending.value = true;
  const seq = ++previewRequestSeq;
  void runPreview(seq);
}

const previewSource = computed(() =>
  JSON.stringify({
    kind: kind.value,
    connectionId: connectionId.value,
    brief: brief.value,
    template: templateOverride.value,
    schema: schemaOverride.value,
    context: summarizeGuidedHostContext(host.value),
  }),
);

watch(previewSource, () => schedulePreview(), { immediate: true });

// --- Input handlers ---------------------------------------------------------

function onKindChange(value: unknown): void {
  if (typeof value === 'string' && value.length > 0) {
    kind.value = value;
  }
}

function onConnectionChange(value: unknown): void {
  guided.inputs.connectionTouched = true;
  connectionId.value = typeof value === 'string' && value.length > 0 ? value : null;
}

function onBriefChange(value: string | null | undefined): void {
  brief.value = value ?? '';
}

function onTemplateChange(value: string | null | undefined): void {
  templateOverride.value = value ?? '';
}

function onSchemaChange(value: string | null | undefined): void {
  schemaOverride.value = value ?? '';
}

async function onGenerate(): Promise<void> {
  if (disabledReason.value !== null || generating.value) return;
  generating.value = true;
  generateError.value = null;
  try {
    const opts: GuidedGenerateOptions = {};
    if (connectionId.value) opts.connectionId = connectionId.value;
    if (templateOverride.value.trim().length > 0) opts.template = templateOverride.value;
    if (schemaOverride.value.trim().length > 0) opts.schema = schemaOverride.value.trim();
    opts.context = snapshot.value.context ?? '';
    const result = await guided.generate(kind.value, brief.value.trim(), opts);
    if (!result.ok) {
      generateError.value = result.error?.message ?? result.reason ?? 'Failed to start guided generation';
    }
  } finally {
    generating.value = false;
  }
}

// --- Requests + live announcements ------------------------------------------

const visibleRequests = computed(() => guided.requests.filter((request) => !request.dismissed));

const announcement = ref('');
const seenStatuses = new Map<string, string>();
let announceReady = false;
watch(
  () => guided.requests.map((request) => `${request.id}:${request.status}`),
  () => {
    let next = '';
    for (const request of guided.requests) {
      const prev = seenStatuses.get(request.id);
      if (prev === request.status) continue;
      seenStatuses.set(request.id, request.status);
      if (announceReady) {
        next = `Guided ${guidedKindLabel(request.kind)} request ${guidedStatusLabel(request.status)}`;
      }
    }
    if (announceReady && next) announcement.value = next;
    announceReady = true;
  },
  { immediate: true },
);

onMounted(() => {
  void settings.ensureLoaded();
});

onBeforeUnmount(() => {
  clearPreviewTimer();
});

const briefDisplay = computed(() => truncateText(brief.value, 140));
</script>

<template>
  <div class="guided-panel u-col u-gap-3 u-grow">
    <div class="u-sr-only" role="status" aria-live="polite">{{ announcement }}</div>

    <div class="guided-split u-grow">
      <section class="guided-inputs u-col u-gap-2 u-scroll-y" aria-label="Guided inputs">
        <div class="u-col u-gap-1">
          <label class="guided-label" for="guided-kind">Kind</label>
          <Select
            input-id="guided-kind"
            :model-value="kind"
            :options="kindOptions"
            option-label="label"
            option-value="value"
            :disabled="generating"
            fluid
            @update:model-value="onKindChange"
          />
          <span v-if="selectedKindDescription" class="u-muted guided-hint">
            {{ selectedKindDescription }}
          </span>
        </div>

        <div class="u-col u-gap-1">
          <label class="guided-label" for="guided-connection">Connection</label>
          <Select
            input-id="guided-connection"
            :model-value="connectionId"
            :options="connectionOptions"
            option-label="label"
            option-value="value"
            placeholder="Select a connection"
            :show-clear="true"
            :loading="settings.loading"
            :disabled="generating"
            fluid
            @update:model-value="onConnectionChange"
          />
          <span v-if="connectionOptions.length === 0" class="u-muted guided-hint">
            No connections configured. Add one in Settings > Connections.
          </span>
        </div>

        <div class="u-col u-gap-1">
          <label class="guided-label" for="guided-brief">Brief</label>
          <Textarea
            id="guided-brief"
            aria-label="Generation brief"
            :model-value="brief"
            :auto-resize="true"
            rows="4"
            :disabled="generating"
            fluid
            @update:model-value="onBriefChange"
          />
        </div>

        <div class="u-col u-gap-1">
          <span class="guided-label">Host draft context</span>
          <div class="guided-host">
            <template v-if="host">
              <span>{{ hostSummary }}</span>
              <details v-if="host.draft" class="guided-raw-details">
                <summary>Host draft JSON</summary>
                <pre>{{ hostDraftText }}</pre>
              </details>
            </template>
            <span v-else class="u-muted">
              No host draft attached; Finish will merge accepted artifacts without a host draft.
            </span>
          </div>
        </div>

        <Fieldset legend="Advanced overrides" :toggleable="true">
          <div class="u-col u-gap-2">
            <label class="guided-label" for="guided-template">Template override</label>
            <Textarea
              id="guided-template"
              aria-label="Template override"
              :model-value="templateOverride"
              :auto-resize="true"
              rows="3"
              :disabled="generating"
              fluid
              @update:model-value="onTemplateChange"
            />
            <label class="guided-label" for="guided-schema">Schema override (JSON)</label>
            <Textarea
              id="guided-schema"
              aria-label="Schema override JSON"
              :model-value="schemaOverride"
              :auto-resize="true"
              rows="3"
              :invalid="schemaError !== null"
              :disabled="generating"
              fluid
              @update:model-value="onSchemaChange"
            />
            <Message v-if="schemaError" severity="error" :closable="false">
              {{ schemaError }}
            </Message>
            <span class="u-muted guided-hint">
              Overrides apply only to this run; empty fields use the profile or shipped template
              and schema.
            </span>
          </div>
        </Fieldset>

        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Preview"
              size="small"
              severity="secondary"
              :loading="previewLoading"
              :disabled="schemaError !== null"
              @click="onPreview"
            />
            <Button
              label="Generate"
              size="small"
              :loading="generating"
              :disabled="disabledReason !== null || generating"
              :title="disabledReason ?? 'Start guided generation'"
              @click="onGenerate"
            />
          </div>
          <span v-if="disabledReason" class="guided-hint guided-block-reason" role="status">
            {{ disabledReason }}
          </span>

          <Message v-if="guided.preview.error" severity="error" :closable="false">
            {{ guided.preview.error.message }}
          </Message>
          <div
            v-else-if="guided.preview.data"
            class="guided-preview u-col u-gap-1"
            aria-label="Preview fit report"
          >
            <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
              <Tag
                :value="guided.preview.data.fits ? 'Fits' : 'Does not fit'"
                :severity="guided.preview.data.fits ? 'success' : 'danger'"
              />
              <span style="font-size: 0.78rem">
                Payload {{ guided.preview.data.prompt_tokens }} tokens
              </span>
              <span style="font-size: 0.78rem">
                Context {{ guided.preview.data.context_size }}
              </span>
              <span style="font-size: 0.78rem">
                Output cap {{ guided.preview.data.output_cap }}
              </span>
              <span class="u-muted" style="font-size: 0.78rem">
                Connection {{ guided.preview.data.connection_id }}
              </span>
            </div>
            <span v-if="guided.preview.data.reason" class="guided-hint">
              {{ guided.preview.data.reason }}
            </span>
            <span
              v-if="guided.preview.data.template_source || guided.preview.data.schema_source"
              class="u-muted guided-hint"
            >
              Template: {{ guided.preview.data.template_source }} - Schema:
              {{ guided.preview.data.schema_source }}
            </span>
            <details
              v-if="guided.preview.data.prompt"
              class="guided-raw-details"
            >
              <summary>Rendered prompt</summary>
              <pre>{{ guided.preview.data.prompt }}</pre>
            </details>
            <details
              v-if="guided.preview.data.blocks && guided.preview.data.blocks.length > 0"
              class="guided-raw-details"
            >
              <summary>Preview blocks ({{ guided.preview.data.blocks.length }})</summary>
              <ul class="guided-block-list">
                <li
                  v-for="(block, index) in guided.preview.data.blocks"
                  :key="index"
                >
                  <strong>{{ block.name ?? block.role ?? `Block ${index + 1}` }}</strong>
                  <span v-if="block.role" class="u-muted"> ({{ block.role }})</span>
                  <span v-if="block.tokens !== undefined" class="u-muted">
                    - {{ block.tokens }} tokens
                  </span>
                  <div v-if="block.text" class="guided-block-text">{{ block.text }}</div>
                </li>
              </ul>
            </details>
          </div>
        </div>

        <Message v-if="generateError" severity="error" :closable="false">
          {{ generateError }}
        </Message>
        <p v-if="briefDisplay" class="u-muted guided-hint" style="margin: 0">
          Current brief: {{ briefDisplay }}
        </p>
      </section>

      <section class="guided-requests u-col u-gap-2 u-scroll-y" aria-label="Guided requests">
        <header class="u-flex u-gap-2" style="align-items: center; justify-content: space-between">
          <strong style="font-size: 0.88rem">Requests</strong>
          <span class="u-muted" style="font-size: 0.75rem">
            {{ visibleRequests.length }} shown - {{ guided.activeRequestCount }} active
          </span>
        </header>
        <div v-if="visibleRequests.length === 0" class="u-muted guided-empty">
          No requests yet. Write a brief and press Generate.
        </div>
        <GuidedRequestCard
          v-for="request in visibleRequests"
          :key="request.id"
          :request="request"
        />
      </section>
    </div>

    <footer class="guided-footer u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
      <span class="u-muted u-grow" style="font-size: 0.78rem">
        {{ guided.activeRequestCount }} active - {{ guided.acceptedCount }} accepted
      </span>
      <Button label="Cancel" size="small" severity="secondary" text @click="emit('cancel')" />
      <Button
        :label="guided.canMerge ? `Finish and merge (${guided.acceptedCount})` : 'Finish and merge'"
        size="small"
        :disabled="!guided.canMerge"
        :title="guided.canMerge ? 'Merge accepted results into the host draft and close' : 'Accept a completed request first'"
        @click="emit('finish')"
      />
    </footer>
  </div>
</template>

<style scoped>
.guided-panel {
  min-height: 0;
  min-width: 0;
  max-height: 78vh;
}
.guided-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.85rem;
  min-height: 0;
  overflow: hidden;
}
@media (max-width: 760px) {
  .guided-split {
    grid-template-columns: minmax(0, 1fr);
    overflow-y: auto;
  }
  .guided-inputs,
  .guided-requests {
    overflow: visible;
    max-height: none;
  }
}
.guided-inputs,
.guided-requests {
  min-height: 0;
  min-width: 0;
  padding-right: 0.25rem;
}
.guided-label {
  font-size: 0.78rem;
  font-weight: 600;
}
.guided-hint {
  font-size: 0.75rem;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.guided-block-reason {
  color: var(--p-message-warn-color, inherit);
}
.guided-host {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.4rem 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.guided-preview {
  padding: 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.05));
  min-width: 0;
}
.guided-raw-details {
  font-size: 0.75rem;
  min-width: 0;
}
.guided-raw-details summary {
  cursor: pointer;
}
.guided-raw-details pre {
  margin: 0.3rem 0 0;
  padding: 0.4rem;
  border-radius: 5px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 10rem;
  overflow-y: auto;
}
.guided-block-list {
  margin: 0.3rem 0 0;
  padding-left: 1.1rem;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
}
.guided-block-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 0.72rem;
  max-height: 6rem;
  overflow-y: auto;
}
.guided-empty {
  padding: 0.75rem 0.25rem;
  font-size: 0.82rem;
}
.guided-footer {
  padding-top: 0.5rem;
  border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  flex: none;
}
</style>
