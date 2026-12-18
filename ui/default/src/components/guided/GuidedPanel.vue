<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Button,
  Fieldset,
  InlineMessage,
  Message,
  Select,
  SelectButton,
  Tag,
  Textarea,
  useConfirm,
} from 'openvue';
import { useGuidedStore, useSettingsStore } from '@/stores';
import type { GuidedGenerateOptions } from '@/stores';
import type { GuidedGreetingMode, GuidedScopeKind } from '@/stores';
import {
  buildGuidedPreviewBody,
  generateDisabledReason,
  guidedFinishState,
  guidedGenerateTargetError,
  guidedKindChain,
  guidedKindLabel,
  guidedScenarioTargets,
  guidedStatusLabel,
  parseJsonObjectInput,
  preferredGuidedConnection,
  projectGuidedHostContext,
  stepHasAcceptedResult,
  summarizeGuidedHostContext,
} from './guided-helpers';
import type { GuidedInputSnapshot } from './guided-helpers';
import GuidedRequestCard from './GuidedRequestCard.vue';
import { prettyJson, truncateText } from '../surfaces/surface-utils';
import { chatConnections } from '../collections/collection-helpers';
import type { GuidedMergeOptions } from '../collections/collection-helpers';

// Guided generation split view: stepper-driven inputs pane (host-derived
// kind/target chain, connection, brief, greeting target/mode, host draft
// context projected with accepted results, advanced overrides, debounced
// preview fit report, Generate with explicit disabled reason) and requests
// pane (one card per session request). Finish merges accepted results into the
// bound host draft via the store (never writes the server).

const emit = defineEmits<{
  (e: 'finish'): void;
  (e: 'cancel'): void;
}>();

const settings = useSettingsStore();
const guided = useGuidedStore();
const confirm = useConfirm();

// Inputs live in the guided store so closing the dialog (X/Escape) and
// reopening keeps the in-progress brief, connection, step, and overrides.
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
const targetScenario = computed<string | null>({
  get: () => guided.inputs.targetScenario,
  set: (value) => {
    guided.inputs.targetScenario = value;
  },
});
const greetingMode = computed<GuidedGreetingMode>({
  get: () => guided.inputs.greetingMode,
  set: (value) => {
    guided.inputs.greetingMode = value;
  },
});

const generating = ref(false);
const generateError = ref<string | null>(null);
const previewPending = ref(false);
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewRequestSeq = 0;

const catalogScopes = computed(() => settings.guidedCatalog?.scopes ?? []);
const steps = computed(() => guidedKindChain(guided.activeHost, catalogScopes.value));
const allowedKinds = computed(() => steps.value.map((step) => step.kind));
const currentStepIndex = computed(() => steps.value.findIndex((step) => step.kind === kind.value));
const currentStep = computed(() => steps.value[currentStepIndex.value] ?? null);
const nextStep = computed(
  () => steps.value[currentStepIndex.value + 1] ?? null,
);

watch(
  () => [allowedKinds.value.join(','), kind.value],
  () => {
    if (allowedKinds.value.length === 0) return;
    if (!allowedKinds.value.includes(kind.value)) {
      kind.value = allowedKinds.value[0] as GuidedScopeKind;
    }
  },
  { immediate: true },
);

const chatConnectionList = computed(() => chatConnections(settings.connections));

const connectionOptions = computed(() =>
  chatConnectionList.value.map((connection) => ({
    value: connection.id,
    label: connection.model ? `${connection.name} (${connection.model})` : connection.name,
  })),
);

function defaultConnectionId(): string | null {
  return preferredGuidedConnection(
    chatConnectionList.value,
    settings.defaultConnectionForRole('guided.connection_id'),
  );
}

const noGuidedConnection = computed(
  () => connectionOptions.value.length > 0 && !connectionId.value,
);

watch(
  () => [settings.loaded, settings.connections.map((c) => `${c.id}:${c.type}`).join(','), settings.connectionRoles],
  () => {
    const chatIds = new Set(chatConnectionList.value.map((connection) => connection.id));
    if (!guided.inputs.connectionTouched) {
      connectionId.value = defaultConnectionId();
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

const mergeOptions = computed<GuidedMergeOptions>(() => ({
  greetingMode: greetingMode.value,
  greetingTarget: targetScenario.value,
}));
const projectedHost = computed(() =>
  projectGuidedHostContext(host.value, guided.requests, mergeOptions.value),
);
const contextSummary = computed(() => summarizeGuidedHostContext(projectedHost.value));

const scenarioTargets = computed(() => guidedScenarioTargets(host.value, guided.requests));
const targetError = computed(() =>
  guidedGenerateTargetError(kind.value, scenarioTargets.value, targetScenario.value),
);

watch(
  () => [kind.value, targetScenario.value, scenarioTargets.value.map((t) => t.value).join('|')],
  () => {
    if (kind.value !== 'greeting') return;
    if (
      targetScenario.value &&
      scenarioTargets.value.some((target) => target.value === targetScenario.value)
    ) {
      return;
    }
    const next = scenarioTargets.value[0]?.value ?? null;
    if (next !== targetScenario.value) targetScenario.value = next;
  },
  { immediate: true },
);

const snapshot = computed<GuidedInputSnapshot>(() => ({
  kind: kind.value,
  connectionId: connectionId.value,
  brief: brief.value,
  template: templateOverride.value,
  schema: schemaOverride.value,
  context: contextSummary.value,
}));

const previewLoading = computed(() => guided.preview.loading || previewPending.value);
const disabledReason = computed(() =>
  generateDisabledReason({
    kind: kind.value,
    allowedKinds: allowedKinds.value,
    connectionId: connectionId.value,
    brief: brief.value,
    schemaError: schemaError.value,
    targetError: targetError.value,
    preview: {
      loading: previewLoading.value,
      data: guided.preview.data,
      error: guided.preview.error,
    },
  }),
);

const stepAccepted = computed(() => stepHasAcceptedResult(guided.requests, kind.value));
const canGoBack = computed(() => currentStepIndex.value > 0);
const canGoNext = computed(
  () =>
    currentStepIndex.value >= 0 &&
    currentStepIndex.value < steps.value.length - 1 &&
    stepAccepted.value,
);

function goBack(): void {
  if (!canGoBack.value) return;
  const previous = steps.value[currentStepIndex.value - 1];
  if (previous) kind.value = previous.kind;
}

function goNext(): void {
  if (!canGoNext.value) return;
  const next = steps.value[currentStepIndex.value + 1];
  if (next) kind.value = next.kind;
}

const finishState = computed(() =>
  guidedFinishState({
    requests: guided.requests,
    host: host.value,
    options: mergeOptions.value,
    hostSummary: guided.hostSummary,
    hostStale: guided.staleHost,
  }),
);

function requestFinish(): void {
  if (!finishState.value.canFinish) return;
  if (finishState.value.requiresConfirm) {
    confirm.require({
      header: 'Finish guided generation',
      message: finishState.value.confirmMessage ?? 'Replace the universe shell?',
      acceptLabel: 'Finish and merge',
      rejectLabel: 'Cancel',
      accept: () => emit('finish'),
    });
    return;
  }
  emit('finish');
}

function clearPreviewTimer(): void {
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
}

function previewBlocked(): boolean {
  return !schemaParse.value.ok || !connectionId.value;
}

function invalidatePreview(): void {
  previewRequestSeq += 1;
  guided.clearPreview();
  previewPending.value = false;
}

async function runPreview(seq: number): Promise<void> {
  try {
    if (previewBlocked()) {
      invalidatePreview();
      return;
    }
    await guided.previewRequest(buildGuidedPreviewBody(snapshot.value));
  } finally {
    if (seq === previewRequestSeq) previewPending.value = false;
  }
}

function schedulePreview(): void {
  clearPreviewTimer();
  if (previewBlocked()) {
    invalidatePreview();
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
  if (previewBlocked()) {
    invalidatePreview();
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
    context: contextSummary.value,
  }),
);

watch(previewSource, () => schedulePreview(), { immediate: true });

// --- Input handlers ---------------------------------------------------------

const greetingModeOptions: Array<{ label: string; value: GuidedGreetingMode }> = [
  { label: 'Replace', value: 'replace' },
  { label: 'Append', value: 'append' },
];

function onTargetChange(value: unknown): void {
  targetScenario.value = typeof value === 'string' && value.length > 0 ? value : null;
}

function onGreetingModeChange(value: unknown): void {
  if (value === 'append' || value === 'replace') greetingMode.value = value;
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
    opts.hostSnapshot = guided.hostSummary;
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
          <span class="guided-label">Stepper</span>
          <div
            class="u-flex u-gap-1"
            style="flex-wrap: wrap; align-items: center"
            role="list"
            aria-label="Guided steps"
          >
            <Tag
              v-for="(step, index) in steps"
              :key="step.kind"
              :value="`${index + 1}. ${step.label}`"
              :severity="
                step.kind === kind
                  ? 'info'
                  : stepHasAcceptedResult(guided.requests, step.kind)
                    ? 'success'
                    : 'secondary'
              "
            />
          </div>
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Back"
              size="small"
              severity="secondary"
              outlined
              :disabled="!canGoBack"
              @click="goBack"
            />
            <Button
              label="Next"
              size="small"
              severity="secondary"
              outlined
              :disabled="!canGoNext"
              :title="
                canGoNext
                  ? `Continue to ${nextStep?.label ?? 'next step'}`
                  : stepAccepted
                    ? 'No next step'
                    : 'Accept a completed result for this step first'
              "
              @click="goNext"
            />
            <span v-if="currentStep?.description" class="u-muted guided-hint">
              {{ currentStep.description }}
            </span>
          </div>
          <span v-if="!stepAccepted && nextStep" class="u-muted guided-hint">
            Accept a completed result in this step to enable Next.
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
          <InlineMessage v-else-if="noGuidedConnection" severity="warn">
            No Guided default is set. Pick a connection for this run or set the Guided role in
            Settings > Roles.
          </InlineMessage>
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

        <div v-if="kind === 'greeting'" class="u-col u-gap-2">
          <div class="u-col u-gap-1">
            <label class="guided-label" for="guided-target">Target scenario</label>
            <Select
              input-id="guided-target"
              :model-value="targetScenario"
              :options="scenarioTargets"
              option-label="label"
              option-value="value"
              placeholder="Select a scenario"
              :disabled="generating"
              fluid
              @update:model-value="onTargetChange"
            />
            <span v-if="scenarioTargets.length === 0" class="u-muted guided-hint">
              No scenarios in the host draft or accepted results. Add or accept a scenario
              first.
            </span>
          </div>
          <div class="u-col u-gap-1">
            <span class="guided-label">Greeting merge mode</span>
            <SelectButton
              :model-value="greetingMode"
              :options="greetingModeOptions"
              option-label="label"
              option-value="value"
              :allow-empty="false"
              :disabled="generating"
              @update:model-value="onGreetingModeChange"
            />
            <span class="u-muted guided-hint">
              Replace overwrites the target scenario's greetings; Append keeps existing
              greetings and adds the generated ones.
            </span>
          </div>
        </div>

        <div class="u-col u-gap-1">
          <span class="guided-label">Host draft context</span>
          <Message v-if="!host" severity="warn" :closable="false" size="small">
            No host draft attached; guided results cannot be merged until a host draft is
            available.
          </Message>
          <Message v-else-if="guided.staleHost" severity="warn" :closable="false" size="small">
            Host draft changed since these requests were created; Finish is disabled until the
            host draft matches again.
          </Message>
          <div class="guided-host">
            <template v-if="host">
              <span>{{ hostSummary }}</span>
              <span v-if="guided.acceptedCount > 0" class="u-muted">
                Context includes {{ guided.acceptedCount }} accepted result(s) projected into the
                host draft.
              </span>
              <Fieldset
                v-if="host.draft"
                legend="Host draft JSON"
                :toggleable="true"
                :collapsed="true"
                class="guided-raw-details"
              >
                <pre>{{ hostDraftText }}</pre>
              </Fieldset>
            </template>
            <span v-else class="u-muted">Finish requires a host draft to merge into.</span>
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
            <Fieldset
              v-if="guided.preview.data.prompt"
              legend="Rendered prompt"
              :toggleable="true"
              :collapsed="true"
              class="guided-raw-details"
            >
              <pre>{{ guided.preview.data.prompt }}</pre>
            </Fieldset>
            <Fieldset
              v-if="guided.preview.data.blocks && guided.preview.data.blocks.length > 0"
              :legend="`Preview blocks (${guided.preview.data.blocks.length})`"
              :toggleable="true"
              :collapsed="true"
              class="guided-raw-details"
            >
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
            </Fieldset>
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
        <span
          v-if="!finishState.canFinish && guided.requestCount > 0"
          class="guided-block-reason"
          role="status"
        >
          - {{ finishState.reason }}
        </span>
      </span>
      <Button label="Cancel" size="small" severity="secondary" text @click="emit('cancel')" />
      <Button
        :label="
          guided.acceptedCount > 0
            ? `Finish and merge (${guided.acceptedCount})`
            : 'Finish and merge'
        "
        size="small"
        :disabled="!finishState.canFinish"
        :title="finishState.reason ?? 'Merge accepted results into the host draft and close'"
        @click="requestFinish"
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
