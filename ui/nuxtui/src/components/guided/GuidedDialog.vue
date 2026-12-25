<script setup lang="ts">
// `guided.dialog` self-dialog surface body: host-bound fullscreen guided
// generation dialog. Left pane: catalog stepper, connection picker (default only
// from the Guided profile role when it resolves), brief, greeting target/mode,
// optional template/schema overrides, debounced preview/fit readout, Generate
// with explicit disabled reason. Right pane (>=760px): session request cards.
// Footer: Cancel session (guarded close) / Back / Next / Finish; every dismiss
// trigger (X/Esc/overlay/Cancel) routes through requestCloseSession -> confirm
// cancel-session when requests exist, direct close when none. The dialog owns
// its DialogContainer; Finish only mutates the host draft via the drafts store
// (host Save remains the only server writer).
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UStepper from '@nuxt/ui/components/Stepper.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import GuidedRequestCard from './GuidedRequestCard.vue';
import GuidedSources from './GuidedSources.vue';
import { icons } from '@/design/icons';
import type { SurfaceContext } from '@/surfaces/types';
import { useGuidedStore } from '@/stores';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { GuidedRequest } from '@/stores/guided';

defineProps<{ context?: SurfaceContext }>();

const guided = useGuidedStore();
const uid = useId();

const nowMs = ref(Date.now());
let clockTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  clockTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
  void guided.init();
});

onBeforeUnmount(() => {
  if (clockTimer !== null) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
});

// --- View projections -------------------------------------------------------
const host = computed(() => guided.boundHost);
const hostBound = computed(() => host.value !== null);
const hostLabel = computed(() => {
  const binding = host.value;
  if (!binding) return 'No host bound (read-only)';
  const kindLabel = binding.hostKind === 'universe' ? 'Universe' : 'Character';
  const value = guided.hostValue;
  const name = value && value.name.trim().length > 0 ? value.name.trim() : '(unnamed)';
  return `${kindLabel}: ${name}`;
});
const showStaleHost = computed(() => hostBound.value && guided.staleHost);
const catalogError = computed(() => guided.catalogError);
const settingsError = computed(() => guided.settingsError);
const catalogErrorMeta = computed(() => formatUiErrorMeta(catalogError.value));
const settingsErrorMeta = computed(() => formatUiErrorMeta(settingsError.value));
const catalogErrorDescription = computed(() => {
  const meta = catalogErrorMeta.value;
  return meta ? [meta.message, meta.meta].filter(Boolean).join(' - ') : '';
});
const settingsErrorDescription = computed(() => {
  const meta = settingsErrorMeta.value;
  return meta ? [meta.message, meta.meta].filter(Boolean).join(' - ') : '';
});
const connectionWarning = computed(() => guided.connectionWarning);
const generateReason = computed(() => guided.generateBlockReason);
const isLastStep = computed(() => guided.activeIndex >= guided.stepList.length - 1);
const previewConnectionName = computed(() => {
  const id = preview.value?.connection_id;
  return connectionItems.value.find((item) => item.value === id)?.label ?? 'unknown';
});
const finishReason = computed(() => guided.finishBlockReason);
const preview = computed(() => guided.previewResult);
const previewError = computed(() => guided.previewError);
const previewLoading = computed(() => guided.previewLoading);
const fitDetails = computed(() => guided.previewFitError);
const previewErrorMeta = computed(() => formatUiErrorMeta(previewError.value));
const previewBlocks = computed(() => preview.value?.blocks ?? []);
const blockOpen = ref<Record<number, boolean>>({});

function setBlockOpen(index: number, open: boolean): void {
  blockOpen.value = { ...blockOpen.value, [index]: open };
}

function onBlockOpen(index: number, value: unknown): void {
  setBlockOpen(index, value === true);
}

const connectionItems = computed(() => guided.connectionOptions);
const stepperItems = computed(() =>
  guided.stepList.map((step) => ({ kind: step.kind, title: step.label })),
);
const scenarioItems = computed(() =>
  guided.greetingScenarioOptions.map((name) => ({ label: name, value: name })),
);
const greetingModeItems = [
  { label: 'Append greetings', value: 'append' },
  { label: 'Replace greetings', value: 'replace' },
];

const generateReasonId = `${uid}-generate-reason`;
const schemaErrorId = `${uid}-schema-error`;
const finishReasonId = `${uid}-finish-reason`;

const sessionError = ref<string | null>(null);

function clearSessionError(): void {
  sessionError.value = null;
}

// --- Select/input handlers --------------------------------------------------
function onConnectionChange(value: unknown): void {
  guided.setConnectionId(value);
}

function onStepChange(value: unknown): void {
  if (typeof value === 'string') guided.selectStep(value);
}

function onBriefInput(value: unknown): void {
  guided.setBrief(value);
}

function onGreetingTargetChange(value: unknown): void {
  guided.setGreetingTarget(value);
}

function onGreetingModeChange(value: unknown): void {
  guided.setGreetingMode(value);
}

function onTemplateInput(value: unknown): void {
  guided.setTemplateOverride(value);
}

function onSchemaInput(value: unknown): void {
  guided.setSchemaOverride(value);
}

// --- Dialog open/close ------------------------------------------------------
// The DialogContainer stays controlled by `guided.open`; every dismiss path
// (header X, Esc, overlay dismiss, footer Cancel) routes through the single
// requestCloseSession guard instead of closing directly. The X/Esc/overlay
// event only fires the guard; guided.close() remains the low-level closer.
function onDialogOpen(value: boolean): void {
  if (value || !guided.open) return;
  requestCloseSession();
}

// --- Card actions -----------------------------------------------------------
function requestMatchesHost(request: GuidedRequest): boolean {
  const binding = host.value;
  if (!binding || !request.host) return false;
  return (
    binding.hostKind === request.host.hostKind && binding.hostId === request.host.hostId
  );
}

async function onGenerate(): Promise<void> {
  clearSessionError();
  const result = await guided.generateCard();
  if (!result.ok) {
    sessionError.value =
      result.reason ?? result.error?.message ?? 'Unable to start the guided request.';
  }
}

function onAccept(requestId: string): void {
  clearSessionError();
  const result = guided.acceptRequest(requestId);
  if (!result.ok) sessionError.value = result.reason ?? 'Unable to accept the result.';
}

async function onRetry(requestId: string): Promise<void> {
  clearSessionError();
  const result = await guided.retryRequest(requestId);
  if (!result.ok) {
    sessionError.value =
      result.reason ?? result.error?.message ?? 'Unable to retry the request.';
  }
}

async function onSaveLibrary(requestId: string): Promise<void> {
  clearSessionError();
  const result = await guided.saveToLibrary(requestId);
  if (!result.ok) sessionError.value = result.reason ?? 'Unable to save to the library.';
}

async function onCancelRequest(requestId: string): Promise<void> {
  clearSessionError();
  const result = await guided.cancelRequest(requestId);
  if (!result.ok) {
    sessionError.value =
      result.error?.message ?? result.reason ?? 'Unable to cancel the guided request.';
  }
}

function onUpdateDraft(requestId: string, text: string): void {
  guided.setRequestDraft(requestId, text);
}

// --- Confirm dialog (single instance) ---------------------------------------
type ConfirmKind = 'cancel-session' | 'dismiss' | 'finish-universe';
type ConfirmRequest =
  | { kind: 'cancel-session' }
  | { kind: 'dismiss'; requestId: string }
  | { kind: 'finish-universe' };

const deletion = useConfirmDelete<ConfirmRequest>({
  fallbackMessage: 'Unable to complete guided action.',
  run: async (request) => {
    if (request.kind === 'dismiss') {
      const result = guided.dismissRequest(request.requestId);
      if (!result.ok) {
        return { ok: false, reason: result.reason ?? 'Unable to dismiss the request.' };
      }
      return true;
    }
    if (request.kind === 'cancel-session') {
      if (guided.hasLiveRequest) {
        const result = await guided.cancelLive();
        if (!result.ok) {
          return {
            ok: false,
            error: result.error,
            reason: result.reason ?? 'Unable to cancel the active guided card.',
          };
        }
      }
      return true;
    }
    const result = guided.finishGuided();
    if (!result.ok) {
      return { ok: false, reason: result.reason ?? 'Unable to apply guided results.' };
    }
    return true;
  },
  onSuccess: (request) => {
    if (request.kind === 'cancel-session') guided.close();
  },
});
const {
  open: confirmOpen,
  payload: confirmRequest,
  busy: confirmBusy,
  error: confirmError,
  confirmDisabled,
  disabledReason: confirmDisabledReason,
  request: requestConfirm,
  cancel: closeConfirm,
  onOpen: onConfirmOpen,
  confirm: confirmAction,
} = deletion;

const confirmKind = computed<ConfirmKind | null>(() => confirmRequest.value?.kind ?? null);

const confirmTitle = computed(() => {
  if (confirmKind.value === 'cancel-session') return 'Cancel guided session';
  if (confirmKind.value === 'dismiss') return 'Discard accepted result';
  if (confirmKind.value === 'finish-universe') return 'Apply universe result';
  return 'Confirm';
});

const confirmMessage = computed(() => {
  if (confirmKind.value === 'cancel-session') {
    return guided.hasLiveRequest
      ? 'Close this guided session and cancel the active guided card? Request cards stay available when you reopen guided generation.'
      : 'Close this guided session? Request cards stay available when you reopen guided generation.';
  }
  if (confirmKind.value === 'dismiss') {
    return 'Dismissing this card removes its accepted result from Finish. The host draft is unchanged.';
  }
  if (confirmKind.value === 'finish-universe') {
    const names = guided.hostExistingScenarios;
    const preserved = names.length > 0 ? names.join(', ') : '(none)';
    return `Applying this universe result replaces the host shell (name, identity, tags, note, example, instructions, and post instructions) and preserves the rest of the card. Existing scenarios preserved: ${preserved}. Lorebook, cast, regex, and extensions are preserved. The host draft stays unsaved until you Save it.`;
  }
  return '';
});

const confirmLabel = computed(() => {
  if (confirmKind.value === 'cancel-session') {
    return guided.hasLiveRequest ? 'Cancel and close' : 'Close';
  }
  if (confirmKind.value === 'dismiss') return 'Discard';
  if (confirmKind.value === 'finish-universe') return 'Apply and finish';
  return 'Confirm';
});

const confirmDestructive = computed(() => confirmKind.value !== 'finish-universe');

/**
 * Single close guard for every dismiss path (X, Esc, overlay, Cancel): confirm
 * `cancel-session` when session requests exist (cancelling a live card inside
 * the confirm; failures keep the confirm open with an inline error), close
 * directly when zero requests exist. Busy/active confirms block re-entry and
 * double-close.
 */
function requestCloseSession(): void {
  if (confirmBusy.value || confirmOpen.value) return;
  clearSessionError();
  if (guided.requests.length === 0) {
    guided.close();
    return;
  }
  requestConfirm({ kind: 'cancel-session' });
}

function onDismiss(requestId: string): void {
  clearSessionError();
  const request = guided.requests.find((entry) => entry.id === requestId);
  if (!request) return;
  if (request.accepted) {
    requestConfirm({ kind: 'dismiss', requestId });
    return;
  }
  const result = guided.dismissRequest(requestId);
  if (!result.ok) sessionError.value = result.reason ?? 'Unable to dismiss the request.';
}

function onFinish(): void {
  clearSessionError();
  if (finishReason.value) return;
  if (guided.needsUniverseConfirm) {
    requestConfirm({ kind: 'finish-universe' });
    return;
  }
  const result = guided.finishGuided();
  if (!result.ok) {
    sessionError.value = result.reason ?? 'Unable to apply guided results.';
  }
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :fullscreen="true"
    :open="guided.open"
    title="Guided generation"
    @update:open="onDialogOpen"
  >
    <template #body>
      <div
        data-guided-dialog
        class="flex min-w-0 flex-col gap-3 p-3 min-[760px]:h-full min-[760px]:min-h-0 min-[760px]:flex-row"
      >
        <section
          data-guided-inputs-pane
          aria-label="Guided generation inputs"
          class="flex min-w-0 shrink-0 flex-col gap-3 min-[760px]:min-h-0 min-[760px]:flex-1 min-[760px]:shrink min-[760px]:overflow-y-auto"
        >
          <div class="flex min-w-0 flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span
                data-guided-host-label
                class="min-w-0 break-words text-meta font-semibold text-highlighted"
              >
                {{ hostLabel }}
              </span>
            </div>

            <UStepper
              aria-label="Guided steps"
              :items="stepperItems"
              value-key="kind"
              :model-value="guided.activeKind ?? undefined"
              :linear="false"
              size="sm"
              :ui="{
                header: 'min-w-0 overflow-x-auto px-1 py-1',
                item: 'min-w-0',
                title: 'text-xs whitespace-normal wrap-anywhere',
                trigger: 'touch-target group-data-[state=completed]:bg-elevated group-data-[state=completed]:text-muted',
                separator: 'group-data-[state=completed]:bg-accented',
              }"
              @update:model-value="onStepChange"
            />

            <UAlert
              v-if="showStaleHost"
              data-guided-stale-host
              color="warning"
              variant="subtle"
              title="Host draft changed"
              description="The host draft changed after this guided session began. Accepted results cannot be merged until you dismiss them and reopen guided generation."
            />

            <UAlert
              v-if="catalogErrorMeta"
              data-guided-catalog-error
              color="error"
              variant="subtle"
              title="Guided catalog unavailable"
              :description="catalogErrorDescription"
              role="alert"
            >
              <template #actions>
                <UButton
                  data-guided-catalog-retry
                  label="Retry"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  :loading="guided.catalogLoading"
                  @click="guided.retryCatalog()"
                />
              </template>
            </UAlert>
            <p
              v-else-if="guided.catalogLoading && !guided.catalogLoaded"
              data-guided-catalog-loading
              class="m-0 text-meta text-muted"
              role="status"
            >
              Loading guided catalog...
            </p>
          </div>

          <div class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
            <UFormField label="Connection" name="guided-connection" orientation="horizontal" class="justify-start gap-2">
              <USelect
                data-guided-connection-select
                :model-value="guided.activeConnectionId"
                :items="connectionItems"
                placeholder="Select a chat connection"
                :loading="guided.settingsLoading"
                :disabled="!guided.settingsLoaded || guided.settingsLoading"
                class="w-56 max-w-full"
                @update:model-value="onConnectionChange"
              />
            </UFormField>
            <template v-if="guided.isGreetingStep">
              <UFormField
                label="Target scenario"
                name="guided-greeting-target"
                orientation="horizontal"
                class="justify-start gap-2"
                data-guided-greeting-fields
              >
                <USelect
                  data-guided-greeting-target
                  :model-value="guided.activeInput.greetingTargetScenario"
                  :items="scenarioItems"
                  placeholder="Select scenario"
                  :disabled="scenarioItems.length === 0"
                  class="w-48 max-w-full"
                  @update:model-value="onGreetingTargetChange"
                />
              </UFormField>
              <UFormField
                label="Greeting mode"
                name="guided-greeting-mode"
                orientation="horizontal"
                class="justify-start gap-2"
              >
                <USelect
                  data-guided-greeting-mode
                  :model-value="guided.activeInput.greetingMode"
                  :items="greetingModeItems"
                  class="w-48 max-w-full"
                  @update:model-value="onGreetingModeChange"
                />
              </UFormField>
            </template>
          </div>
          <p
            v-if="guided.isGreetingStep && scenarioItems.length === 0"
            data-guided-greeting-target-empty
            class="m-0 text-meta text-muted"
          >
            Add a scenario to the host draft before generating greetings.
          </p>

          <div v-if="settingsErrorMeta" data-guided-settings-error role="alert">
            <UAlert
              color="error"
              variant="subtle"
              title="Connections unavailable"
              :description="settingsErrorDescription"
            >
              <template #actions>
                <UButton
                  data-guided-settings-retry
                  label="Retry"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  :loading="guided.settingsLoading"
                  @click="guided.retryConnections()"
                />
              </template>
            </UAlert>
          </div>
          <UAlert
            v-else-if="connectionWarning"
            data-guided-connection-warning
            color="warning"
            variant="subtle"
            :title="connectionWarning ?? undefined"
          />

          <UFormField label="Brief" name="guided-brief">
            <UTextarea
              data-guided-brief
              :model-value="guided.activeInput.brief"
              :rows="4"
              placeholder="Describe what to generate..."
              class="w-full"
              @update:model-value="onBriefInput"
            />
            <TokenCount :text="guided.activeInput.brief" />
          </UFormField>

          <GuidedSources v-if="guided.researchStep" />

          <UCollapsible :unmount-on-hide="false" class="flex min-w-0 flex-col gap-2">
            <template v-slot:default="{ open }">
              <UButton
                data-guided-overrides-toggle
                :icon="open ? icons.chevronDown : icons.chevronRight"
                label="Template and schema overrides"
                color="neutral"
                variant="ghost"
                size="xs"
                class="self-start touch-target"
              />
            </template>
            <template #content>
              <div class="flex min-w-0 flex-col gap-3">
            <UFormField
              label="Template override (optional)"
              name="guided-template-override"
              help="Leave blank to use the profile or shipped template. Non-blank overrides apply only to this request."
            >
              <UTextarea
                data-guided-template-override
                :model-value="guided.activeInput.templateOverride"
                :rows="3"
                placeholder="Optional one-shot template override"
                class="w-full font-mono text-meta"
                @update:model-value="onTemplateInput"
              />
              <TokenCount :text="guided.activeInput.templateOverride" />
            </UFormField>
            <UFormField
              label="Schema override JSON (optional)"
              name="guided-schema-override"
              help="Leave blank to use the profile or shipped schema. Must be a JSON object."
            >
              <UTextarea
                data-guided-schema-override
                :model-value="guided.activeInput.schemaOverride"
                :rows="3"
                placeholder="Optional one-shot JSON schema override"
                class="w-full font-mono text-meta"
                @update:model-value="onSchemaInput"
              />
              <TokenCount :text="guided.activeInput.schemaOverride" />
            </UFormField>
              </div>
            </template>
          </UCollapsible>
            <UAlert
              v-if="guided.activeSchemaError"
              :id="schemaErrorId"
              data-guided-schema-error
              color="error"
              variant="subtle"
              :title="guided.activeSchemaError"
              role="alert"
            />

          <section
            data-guided-preview
            aria-label="Prompt preview and fit"
            class="flex min-w-0 flex-col gap-2"
          >
            <h3 class="m-0 text-sm font-semibold text-highlighted">Preview and fit</h3>

            <p
              v-if="previewLoading"
              data-guided-preview-loading
              class="m-0 text-meta text-muted"
              role="status"
            >
              Checking prompt fit...
            </p>

            <template v-else-if="previewErrorMeta">
              <UAlert
                data-guided-preview-error
                color="error"
                variant="subtle"
                :title="previewErrorMeta?.message"
                :description="previewErrorMeta?.meta || undefined"
                role="alert"
              >
                <template #actions>
                  <UButton
                    data-guided-preview-retry
                    label="Retry preview"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    class="touch-target"
                    @click="guided.retryPreview()"
                  />
                </template>
              </UAlert>
              <p
                v-if="fitDetails"
                data-guided-fit-details
                class="m-0 text-meta text-muted"
              >
                Prompt tokens {{ fitDetails.prompt_tokens }} / output cap
                {{ fitDetails.output_cap }} / context size {{ fitDetails.context_size }}
              </p>
            </template>

            <template v-else-if="preview">
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <UBadge
                  data-guided-preview-fits
                  :label="preview.fits === false ? 'Does not fit' : 'Prompt fits'"
                  :color="preview.fits === false ? 'error' : 'success'"
                  variant="subtle"
                  size="sm"
                />
                <span class="text-meta text-muted" data-guided-preview-connection>
                  Connection: {{ previewConnectionName }}
                </span>
                <UButton
                  data-guided-preview-refresh
                  :icon="icons.refreshCw"
                  label="Refresh preview"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  class="touch-target"
                  @click="guided.retryPreview()"
                />
              </div>
              <p
                v-if="preview.fits === false && preview.reason"
                data-guided-preview-reason
                class="m-0 text-meta text-error"
              >
                {{ preview.reason }}
              </p>
              <dl class="m-0 flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-meta">
                <div class="flex min-w-0 gap-1">
                  <dt class="text-muted">Prompt tokens</dt>
                  <dd class="m-0 min-w-0 break-words tabular-nums text-toned" data-guided-preview-tokens>
                    {{ preview.prompt_tokens }}
                  </dd>
                </div>
                <div class="flex min-w-0 gap-1">
                  <dt class="text-muted">Context size</dt>
                  <dd class="m-0 min-w-0 break-words tabular-nums text-toned" data-guided-preview-context-size>
                    {{ preview.context_size }}
                  </dd>
                </div>
                <div class="flex min-w-0 gap-1">
                  <dt class="text-muted">Output cap</dt>
                  <dd class="m-0 min-w-0 break-words tabular-nums text-toned" data-guided-preview-output-cap>
                    {{ preview.output_cap }}
                  </dd>
                </div>
                <div class="flex min-w-0 gap-1">
                  <dt class="text-muted">Template source</dt>
                  <dd class="m-0 min-w-0 break-words tabular-nums text-toned" data-guided-preview-template-source>
                    {{ preview.template_source }}
                  </dd>
                </div>
                <div class="flex min-w-0 gap-1">
                  <dt class="text-muted">Schema source</dt>
                  <dd class="m-0 min-w-0 break-words tabular-nums text-toned" data-guided-preview-schema-source>
                    {{ preview.schema_source }}
                  </dd>
                </div>
              </dl>
              <div v-if="previewBlocks.length > 0" class="flex min-w-0 flex-col gap-1">
                <span class="text-meta font-semibold text-highlighted">
                  Prompt blocks ({{ previewBlocks.length }})
                </span>
                <ol
                  data-guided-preview-blocks
                  class="m-0 flex list-none flex-col gap-1 p-0"
                >
                  <li
                    v-for="(block, index) in previewBlocks"
                    :key="`${block.name}:${index}`"
                    data-guided-preview-block
                    class="flex min-w-0 flex-col gap-1 rounded-md border border-default p-2"
                  >
                    <div class="flex min-w-0 flex-wrap items-center gap-1">
                      <strong class="min-w-0 break-words text-meta text-highlighted">
                        {{ block.name }}
                      </strong>
                      <UBadge
                        :label="block.role"
                        color="neutral"
                        variant="subtle"
                        size="sm"
                      />
                      <span class="text-meta tabular-nums text-muted">
                        {{ block.tokens }} tokens
                      </span>
                    </div>
                    <UCollapsible
                      v-if="block.text"
                      :open="blockOpen[index] === true"
                      @update:open="onBlockOpen(index, $event)"
                    >
                      <template v-slot:default="{ open }">
                        <UButton
                          data-guided-preview-block-toggle
                          :icon="open ? icons.chevronDown : icons.chevronRight"
                          :label="open ? 'Hide block text' : 'Show block text'"
                          :aria-expanded="open"
                          color="neutral"
                          variant="ghost"
                          size="xs"
                          class="self-start touch-target"
                        />
                      </template>
                      <template #content>
                        <pre
                          data-guided-preview-block-text
                          class="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
                        >{{ block.text }}</pre>
                      </template>
                    </UCollapsible>
                  </li>
                </ol>
              </div>
            </template>

            <p
              v-else
              data-guided-preview-idle
              class="m-0 text-meta text-muted"
            >
              {{
                guided.activeConnectionId
                  ? 'Enter a brief to preview the prompt and fit.'
                  : 'Choose a connection and enter a brief to preview the prompt.'
              }}
            </p>
          </section>

          <div class="flex min-w-0 flex-col gap-1">
            <UButton
              data-guided-generate
              :icon="icons.play"
              label="Generate"
              color="primary"
              class="touch-target self-start"
              :loading="guided.submitting"
              :disabled="generateReason !== null || guided.submitting"
              :aria-describedby="generateReason ? generateReasonId : undefined"
              @click="onGenerate"
            />
            <p
              v-if="generateReason"
              :id="generateReasonId"
              data-guided-generate-reason
              class="m-0 text-meta text-muted"
              role="status"
            >
              {{ generateReason.message }}
            </p>
          </div>
        </section>

        <section
          data-guided-requests-pane
          aria-label="Guided requests"
          class="flex min-w-0 shrink-0 flex-col gap-2 min-[760px]:min-h-0 min-[760px]:flex-1 min-[760px]:shrink min-[760px]:overflow-y-auto"
        >
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="m-0 text-sm font-semibold text-highlighted">Requests</h3>
            <UBadge
              data-guided-requests-count
              :label="String(guided.requests.length)"
              color="neutral"
              variant="subtle"
              size="sm"
            />
          </div>

          <p
            v-if="guided.requests.length === 0"
            data-guided-requests-empty
            class="m-0 text-meta text-muted"
          >
            No guided requests yet. Generated requests appear as cards here.
          </p>

          <ul v-else class="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
            <li v-for="request in guided.requests" :key="request.id" class="min-w-0">
              <GuidedRequestCard
                :request="request"
                :now-ms="nowMs"
                :has-live-request="guided.hasLiveRequest"
                :host-bound="hostBound"
                :host-matches="requestMatchesHost(request)"
                :universe-host="host?.hostKind === 'universe'"
                @save-library="onSaveLibrary"
                @accept="onAccept"
                @dismiss="onDismiss"
                @retry="onRetry"
                @cancel="onCancelRequest"
                @update-draft="onUpdateDraft"
              />
            </li>
          </ul>
        </section>
      </div>
    </template>

    <template #footer>
      <div
        data-guided-footer
        class="flex flex-wrap items-center justify-between gap-2 border-t border-default p-2"
      >
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <UButton
            data-guided-cancel-session
            label="Cancel"
            color="neutral"
            variant="ghost"
            class="touch-target"
            @click="requestCloseSession"
          />
          <span
            v-if="sessionError"
            data-guided-action-error
            class="text-meta text-error"
            role="alert"
          >
            {{ sessionError }}
          </span>
        </div>

        <div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <UButton
            data-guided-back
            label="Back"
            color="neutral"
            variant="ghost"
            class="touch-target"
            :disabled="guided.activeIndex <= 0"
            @click="guided.back()"
          />
          <UButton
            data-guided-next
            label="Next"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="isLastStep"
            @click="guided.next()"
          />
          <UButton
            data-guided-finish
            label="Finish"
            color="primary"
            class="touch-target"
            :disabled="finishReason !== null"
            :aria-describedby="finishReason ? finishReasonId : undefined"
            @click="onFinish"
          />
          <span
            v-if="finishReason"
            :id="finishReasonId"
            data-guided-finish-reason
            class="text-meta text-muted"
            role="status"
          >
            {{ finishReason.message }}
          </span>
        </div>
      </div>
    </template>
  </DialogContainer>

  <ConfirmDialog
    :open="confirmOpen"
    :title="confirmTitle"
    :message="confirmMessage"
    :confirm-label="confirmLabel"
    :destructive="confirmDestructive"
    :busy="confirmBusy"
    :error="confirmError"
    :confirm-disabled="confirmDisabled"
    :confirm-disabled-reason="confirmDisabledReason"
    @update:open="onConfirmOpen"
    @confirm="confirmAction"
    @cancel="closeConfirm"
  />
</template>
