<script setup lang="ts">
// `guided.dialog` surface: guided add. It opens at one level (universe,
// scenario, greeting, character or lorebook); left the brief and its options,
// right the drafts. A finished draft is read here, then kept to finish or to go
// on with the level below. Finishing fills the open record's editor, or creates
// the record and opens its editor; every way out asks when drafts exist.
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import ExpandablePreview from '@/components/container/ExpandablePreview.vue';
import FormField from '@/components/container/FormField.vue';
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import UStepper from '@nuxt/ui/components/Stepper.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import GuidedRequestCard from './GuidedRequestCard.vue';
import GuidedSources from './GuidedSources.vue';
import GuidedDocument from './GuidedDocument.vue';
import { icons } from '@/design/icons';
import { CHAT_STYLES, CHAT_STYLE_TAGS } from '@/shared/chat-style';
import type { SurfaceContext } from '@/surfaces/types';
import { useDocumentLoreStore, useGuidedStore } from '@/stores';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { GuidedRequest } from '@/stores/guided';

defineProps<{ context?: SurfaceContext }>();

const guided = useGuidedStore();
const reader = useDocumentLoreStore();
/** With a document attached, the lorebook step is written part by part. */
const documentMode = computed(() => guided.activeKind === 'lorebook' && reader.run !== null);
watch(
  () => [guided.open, guided.boundHost?.hostKind, guided.boundHost?.hostId],
  () => {
    if (guided.open) void reader.load();
  },
  { immediate: true },
);
const router = useRouter();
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
const levelLabel = (kind: string): string =>
  (guided.stepList.find((step) => step.kind === kind)?.label ?? kind).toLowerCase();
const rewriting = computed(() => guided.rewriteOriginal !== null);
const title = computed(() =>
  rewriting.value
    ? 'Guided rewrite: greeting'
    : `Guided add: ${levelLabel(guided.entryKind || guided.activeKind)}`,
);
const hostLabel = computed(() => {
  const binding = host.value;
  if (!binding) return 'The record this draft belongs to is not open, so it can only be read.';
  if (binding.book) return `For the lorebook ${binding.book.name}`;
  if (guided.createsHost) return '';
  const name = guided.hostValue?.name.trim() || 'Unnamed';
  return `For the ${binding.hostKind} ${name}`;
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

/** 0 is a connection without a limit of its own. */
function replyLimit(cap: number): string {
  return cap > 0 ? `${cap} tokens` : 'no limit set';
}

function blockTitle(role: string): string {
  return role === 'user' ? 'Your description' : 'Instructions and what is already there';
}

function setBlockOpen(index: number, open: boolean): void {
  blockOpen.value = { ...blockOpen.value, [index]: open };
}

function onBlockOpen(index: number, value: unknown): void {
  setBlockOpen(index, value === true);
}

const styleItems = computed(() => [
  { label: 'No preference', value: 'none' },
  ...CHAT_STYLES.filter((style) => guided.styles.includes(style)).map((style) => ({
    label: CHAT_STYLE_TAGS[style],
    value: style,
  })),
]);
const connectionItems = computed(() => guided.connectionOptions);
const stepperItems = computed(() =>
  guided.stepList.map((step) => ({
    kind: step.kind,
    title: step.label,
    // The levels below build on this one, so it comes first.
    disabled: guided.createsHost && step.kind !== guided.entryKind && !hasDraft.value,
  })),
);
/** How many drafts finishing adds. */
const draftCount = computed(() => guided.currentHostAccepted.length + guided.pendingResults.length);
/** Something is kept, or ready to be. */
const hasDraft = computed(
  () => draftCount.value > 0,
);
const finishLabel = computed(() => {
  const several = draftCount.value > 1 && !(guided.createsHost && guided.entryKind === 'universe');
  if (several) {
    return `${guided.createsHost ? 'Save' : 'Add'} ${draftCount.value} drafts and finish`;
  }
  if (guided.createsHost) return 'Save and finish';
  return rewriting.value ? 'Replace and finish' : 'Add and finish';
});
const scenarioItems = computed(() =>
  guided.greetingScenarioOptions.map((name) => ({ label: name, value: name })),
);

const generateReasonId = `${uid}-generate-reason`;
const schemaErrorId = `${uid}-schema-error`;
const finishReasonId = `${uid}-finish-reason`;

const toasts = useOutcomeToasts();
const sessionError = ref<string | null>(null);

function clearSessionError(): void {
  sessionError.value = null;
}

// --- Select/input handlers --------------------------------------------------
function onConnectionChange(value: unknown): void {
  guided.setConnectionId(value);
}

function onStepChange(value: unknown): void {
  if (typeof value !== 'string') return;
  const forward = guided.stepList.findIndex((step) => step.kind === value) > guided.activeIndex;
  if (forward) onContinue(value);
  else guided.selectStep(value);
}

function onBriefInput(value: unknown): void {
  guided.setBrief(value);
}

function onGreetingTargetChange(value: unknown): void {
  guided.setGreetingTarget(value);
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
type ConfirmKind = 'cancel-session' | 'dismiss' | 'finish';
type ConfirmRequest =
  | { kind: 'cancel-session' }
  | { kind: 'finish' }
  | { kind: 'dismiss'; requestId: string };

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
    if (request.kind === 'finish') return true;
    // Reading a document goes on with the window closed.
    if (guided.hasLiveRequest && !reader.active) {
      const result = await guided.cancelLive();
      if (!result.ok) {
        return {
          ok: false,
          error: result.error,
          reason: result.reason ?? 'Unable to stop the draft being written.',
        };
      }
    }
    return true;
  },
  onSuccess: (request) => {
    if (request.kind === 'cancel-session') guided.close();
    if (request.kind === 'finish') void finish();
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
  if (confirmKind.value === 'cancel-session') return 'Close guided add?';
  if (confirmKind.value === 'dismiss') return 'Discard this draft?';
  if (confirmKind.value === 'finish') return 'Finish without every draft?';
  return 'Confirm';
});

const confirmMessage = computed(() => {
  if (confirmKind.value === 'cancel-session') {
    if (reader.active) return 'The document goes on being read while the app stays open.';
    return guided.hasLiveRequest
      ? 'The draft being written stops. Finished drafts are kept until you reload the page.'
      : 'Nothing is added yet. The drafts are kept until you reload the page.';
  }
  if (confirmKind.value === 'finish') {
    const count = guided.unaddedDrafts.length;
    return count === 1
      ? 'One draft is not added. Finishing discards it.'
      : `${count} drafts are not added. Finishing discards them.`;
  }
  if (confirmKind.value === 'dismiss') {
    const request = guided.drafts.find(
      (entry) => confirmRequest.value?.kind === 'dismiss' && entry.id === confirmRequest.value.requestId,
    );
    if (request?.assembled) {
      return 'It was put together from your documents. To get it again they have to be read again.';
    }
    return 'You kept this draft. Discarding it leaves it out when you finish.';
  }
  return '';
});

const confirmLabel = computed(() => {
  if (confirmKind.value === 'cancel-session') {
    return guided.hasLiveRequest && !reader.active ? 'Stop and close' : 'Close';
  }
  if (confirmKind.value === 'dismiss') return 'Discard';
  if (confirmKind.value === 'finish') return 'Finish';
  return 'Confirm';
});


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
  if (guided.drafts.length === 0) {
    guided.close();
    return;
  }
  requestConfirm({ kind: 'cancel-session' });
}

function onDismiss(requestId: string): void {
  clearSessionError();
  const request = guided.drafts.find((entry) => entry.id === requestId);
  if (!request) return;
  if (request.accepted || request.assembled) {
    requestConfirm({ kind: 'dismiss', requestId });
    return;
  }
  const result = guided.dismissRequest(requestId);
  if (!result.ok) sessionError.value = result.reason ?? 'Unable to dismiss the request.';
}

function onContinue(kind: string): void {
  clearSessionError();
  const result = guided.continueTo(kind);
  if (!result.ok) sessionError.value = result.reason ?? 'Unable to keep this draft.';
}

/** Library page of each kind that guided add can create. */
const LIBRARY_KIND: Record<string, string> = {
  universe: 'universes',
  character: 'characters',
  lorebook: 'lorebooks',
};

function onFinish(): void {
  clearSessionError();
  if (finishReason.value) return;
  if (guided.unaddedDrafts.length > 0) requestConfirm({ kind: 'finish' });
  else void finish();
}

async function finish(): Promise<void> {
  const host = guided.boundHost;
  const result = await guided.finishGuided();
  if (!result.ok) {
    sessionError.value = result.reason ?? 'Unable to finish.';
    return;
  }
  if (host?.book) {
    toasts.done(`Added to ${host.book.name}`);
  } else if (result.created) {
    const { kind, id } = result.created;
    await router.push({ name: 'library', params: { kind: LIBRARY_KIND[kind], id } });
  }
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :fullscreen="true"
    :open="guided.open"
    :title="title"
    @update:open="onDialogOpen"
  >
    <template #body>
      <div
        data-guided-dialog
        class="flex min-w-0 flex-col gap-3 p-3 min-[760px]:h-full min-[760px]:min-h-0 min-[760px]:flex-row"
      >
        <section
          data-guided-inputs-pane
          aria-label="What to write"
          class="flex min-w-0 shrink-0 flex-col gap-3 min-[760px]:min-h-0 min-[760px]:flex-1 min-[760px]:shrink min-[760px]:overflow-y-auto"
        >
          <div class="flex min-w-0 flex-col gap-2">
            <p v-if="hostLabel" data-guided-host-label class="m-0 break-words text-meta text-muted">
              {{ hostLabel }}
            </p>

            <UStepper
              v-if="stepperItems.length > 1"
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
              title="The record changed"
              description="It was edited after guided add opened. Discard the kept drafts and open guided add again."
            />

            <UAlert
              v-if="catalogErrorMeta"
              data-guided-catalog-error
              color="error"
              variant="subtle"
              title="Guided add is unavailable"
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
              Loading...
            </p>
          </div>

          <div class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
            <FormField label="Connection" help="The model that writes the draft." name="guided-connection" orientation="horizontal" class="max-w-full min-w-0 flex-wrap justify-start gap-2">
              <USelectMenu
                data-guided-connection-select
                :model-value="guided.activeConnectionId"
                value-key="value"
                :items="connectionItems"
                placeholder="Select a chat connection"
                :loading="guided.settingsLoading"
                :disabled="!guided.settingsLoaded || guided.settingsLoading"
                class="w-56 max-w-full"
                @update:model-value="onConnectionChange"
              />
            </FormField>
            <template v-if="guided.isGreetingStep && !rewriting">
              <FormField
                label="Scenario" help="Where the new greetings go."
                name="guided-greeting-target"
                orientation="horizontal"
                class="max-w-full min-w-0 flex-wrap justify-start gap-2"
                data-guided-greeting-fields
              >
                <USelectMenu
                  data-guided-greeting-target
                  :model-value="guided.activeInput.greetingTargetScenario"
                  value-key="value"
                  :items="scenarioItems"
                  placeholder="Select scenario"
                  :disabled="scenarioItems.length === 0"
                  class="w-48 max-w-full"
                  @update:model-value="onGreetingTargetChange"
                />
              </FormField>
            </template>
          </div>
          <p
            v-if="guided.isGreetingStep && scenarioItems.length === 0"
            data-guided-greeting-target-empty
            class="m-0 text-meta text-muted"
          >
            Add a scenario first: a greeting belongs to one.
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

          <FormField
            v-if="guided.rewriteOriginal !== null"
            label="Greeting now"
            :help="`Of the scenario ${guided.activeInput.greetingTargetScenario}. It stays as it is until you finish with a draft.`"
          >
            <ExpandablePreview label="Greeting now">
              <p data-guided-rewrite-original class="m-0 whitespace-pre-wrap">{{ guided.rewriteOriginal }}</p>
            </ExpandablePreview>
          </FormField>

          <FormField :label="rewriting ? 'What should change' : 'Describe it'" help="The AI writes from this and from what is already there. You read the draft before anything is saved." name="guided-brief">
            <UTextarea
              data-guided-brief
              :model-value="guided.activeInput.brief"
              :rows="4"
              :placeholder="
                rewriting
                  ? 'For example: shorter, start in the storm, let her speak first.'
                  : 'A few words are enough: who, where, what mood, what must be in it.'
              "
              class="w-full"
              @update:model-value="onBriefInput"
            />
            <TokenCount :text="guided.activeInput.brief" />
          </FormField>

          <FormField
            v-if="guided.styles.length > 0"
            label="Write it for"
            help="A style of chat changes how the instructions are written, and the universe gets its tag. No preference adds nothing."
            name="guided-style"
          >
            <URadioGroup
              data-guided-style
              :model-value="guided.activeInput.style || 'none'"
              :items="styleItems"
              orientation="horizontal"
              :ui="{ fieldset: 'flex-wrap gap-x-4 gap-y-1' }"
              @update:model-value="guided.setStyle"
            />
          </FormField>

          <GuidedSources v-if="guided.researchStep" />

          <UCollapsible v-if="!documentMode" :unmount-on-hide="false" class="flex min-w-0 flex-col gap-2">
            <template v-slot:default="{ open }">
              <UButton
                data-guided-overrides-toggle
                :icon="open ? icons.chevronDown : icons.chevronRight"
                label="Advanced: change the instructions for this draft"
                color="neutral"
                variant="ghost"
                size="xs"
                class="self-start touch-target"
              />
            </template>
            <template #content>
              <div class="flex min-w-0 flex-col gap-3">
                <FormField
                  label="Instructions to the AI"
                  name="guided-template-override"
                  help="The whole text that tells the AI how to write this. Changes count for this draft only; Settings stay as they are. {{SCHEMA}} becomes the result format, {{CONTEXT}} what is already there, and {{BRIEF}} your description."
                  :error="guided.activeTemplateError ?? undefined"
                >
                  <template v-if="guided.activeInput.templateOverride !== null" #hint>
                    <UButton
                      data-guided-template-reset
                      label="Reset"
                      aria-label="Reset the instructions to those from Settings"
                      size="xs"
                      color="neutral"
                      variant="link"
                      class="-my-3 touch-target touch-square justify-center"
                      @click="onTemplateInput(null)"
                    />
                  </template>
                  <UTextarea
                    data-guided-template-override
                    :model-value="guided.templateText"
                    :rows="14"
                    class="w-full font-mono text-meta"
                    @update:model-value="onTemplateInput"
                  />
                  <TokenCount :text="guided.templateText" />
                </FormField>
                <FormField
                  label="Result format (JSON schema)"
                  name="guided-schema-override"
                  help="Which fields the AI fills in. Changes count for this draft only; make them only if you know the format."
                >
                  <template v-if="guided.activeInput.schemaOverride !== null" #hint>
                    <UButton
                      data-guided-schema-reset
                      label="Reset"
                      aria-label="Reset the result format to the one from Settings"
                      size="xs"
                      color="neutral"
                      variant="link"
                      class="-my-3 touch-target touch-square justify-center"
                      @click="onSchemaInput(null)"
                    />
                  </template>
                  <UTextarea
                    data-guided-schema-override
                    :model-value="guided.schemaText"
                    :rows="10"
                    class="w-full font-mono text-meta"
                    @update:model-value="onSchemaInput"
                  />
                  <TokenCount :text="guided.schemaText" />
                </FormField>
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
            v-if="!documentMode"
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
                The prompt has {{ fitDetails.prompt_tokens }} tokens; the context holds
                {{ fitDetails.context_size }}.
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
                  <dt class="text-muted">Longest reply</dt>
                  <dd class="m-0 min-w-0 break-words tabular-nums text-toned" data-guided-preview-output-cap>
                    {{ replyLimit(preview.output_cap) }}
                  </dd>
                </div>
              </dl>
              <div v-if="previewBlocks.length > 0" class="flex min-w-0 flex-col gap-1">
                <span class="text-meta font-semibold text-highlighted">
                  What is sent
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
                        {{ blockTitle(block.role) }}
                      </strong>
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
                          :label="open ? 'Hide text' : 'Show text'"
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
                  ? 'Describe it above to see what will be sent and whether it fits.'
                  : 'Choose a connection and enter a brief to preview the prompt.'
              }}
            </p>
          </section>

          <GuidedDocument v-if="documentMode" />
          <div v-else class="flex min-w-0 flex-col gap-1">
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
          aria-label="Drafts"
          class="flex min-w-0 shrink-0 flex-col gap-2 min-[760px]:min-h-0 min-[760px]:flex-1 min-[760px]:shrink min-[760px]:overflow-y-auto"
        >
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="m-0 text-sm font-semibold text-highlighted">Drafts</h3>
            <UBadge
              data-guided-requests-count
              :label="String(guided.drafts.length)"
              color="neutral"
              variant="subtle"
              size="sm"
            />
          </div>

          <p
            v-if="guided.drafts.length === 0"
            data-guided-requests-empty
            class="m-0 text-meta text-muted"
          >
            Nothing written yet. Describe what you want and press Generate; the draft appears here to read before anything is added.
          </p>

          <ul v-else class="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
            <li v-for="request in guided.drafts" :key="request.id" class="min-w-0">
              <GuidedRequestCard
                :request="request"
                :now-ms="nowMs"
                :has-live-request="guided.hasLiveRequest"
                :host-bound="hostBound"
                :host-matches="requestMatchesHost(request)"
                :universe-host="host?.hostKind === 'universe' && !guided.createsHost"
                @save-library="onSaveLibrary"
                :included="request.accepted || guided.pendingResults.some((entry) => entry.id === request.id)"
                @accept="onAccept"
                @leave-out="guided.leaveOut"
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
            v-if="guided.activeIndex > 0"
            @click="guided.back()"
          />
          <UButton
            v-for="step in guided.nextSteps"
            :key="step.kind"
            :data-guided-continue="step.kind"
            :label="`Continue to a ${step.label.toLowerCase()}`"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="!hasDraft || guided.saving"
            @click="onContinue(step.kind)"
          />
          <UButton
            data-guided-finish
            :label="finishLabel"
            color="primary"
            class="touch-target"
            :loading="guided.saving"
            :disabled="finishReason !== null || guided.saving"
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
    destructive
    :busy="confirmBusy"
    :error="confirmError"
    :confirm-disabled="confirmDisabled"
    :confirm-disabled-reason="confirmDisabledReason"
    @update:open="onConfirmOpen"
    @confirm="confirmAction"
    @cancel="closeConfirm"
  />
</template>
