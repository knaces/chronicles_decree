<script setup lang="ts">
// One guided request card: state badge, kind/host label, phase/attempt/retry
// countdown, collapsible frozen request body and raw artifact JSON, editable
// artifact draft before Accept with inline JSON parse errors, per-state
// actions (Accept/Dismiss/Retry/Cancel) with visible disabled reasons, inline
// guided_invalid diagnostics, and inline human errors with copyable ids.
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, onBeforeUnmount, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import FormField from '@/components/container/FormField.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ReportButton from '@/components/overlays/ReportButton.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import GuidedArtifactReview from './GuidedArtifactReview.vue';
import GuidedLoreList from './GuidedLoreList.vue';
import GuidedDiagnostics from './GuidedDiagnostics.vue';
import {
  computeGuidedAcceptBlockReason,
  computeGuidedRetryBlockReason,
  guidedRequestStateColor,
  guidedRequestStateLabel,
  guidedRetryCountdownLabel,
  isGuidedUniverseContentKind,
} from '@/stores/guided-helpers';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { GuidedRequest } from '@/stores/guided';

const props = defineProps<{
  request: GuidedRequest;
  nowMs: number;
  hasLiveRequest: boolean;
  hostBound: boolean;
  hostMatches: boolean;
  /** The bound host is a universe: lore and character results can join it. */
  universeHost?: boolean;
  /** Finishing adds this draft. */
  included?: boolean;
}>();

const emit = defineEmits<{
  accept: [requestId: string];
  'leave-out': [requestId: string];
  dismiss: [requestId: string];
  retry: [requestId: string];
  cancel: [requestId: string];
  'update-draft': [requestId: string, text: string];
  'save-library': [requestId: string];
}>();

const isLive = computed(
  () => props.request.state === 'queued' || props.request.state === 'running',
);
const isDone = computed(() => props.request.state === 'done');
const canShowRetry = computed(
  () => props.request.state === 'error' || props.request.state === 'cancelled',
);

const searched = computed(() => props.request.frozenBody?.web_search === true);
/** The provider named pages beyond the ones picked here. */
const providerListed = computed(() => {
  const picked = new Set(props.request.frozenBody?.sources?.map((source) => source.url));
  return props.request.sources.some((source) => !picked.has(source.url));
});

const kindLabel = computed(() => {
  if (props.request.rewrites) return `Greeting ${props.request.rewrites.index + 1}, rewritten`;
  const kind = (props.request.kind || 'guided').replaceAll('_', ' ');
  return kind.charAt(0).toUpperCase() + kind.slice(1);
});

const hostLabel = computed(() => {
  const host = props.request.host;
  if (!host) return 'No host';
  if (props.hostMatches) return '';
  if (host.book) return `For the lorebook ${host.book.name}`;
  return host.hostKind === 'universe' ? 'Another universe' : 'Another character';
});

const stateLabel = computed(() => guidedRequestStateLabel(props.request.state));
const stateColor = computed(() => guidedRequestStateColor(props.request.state));

const progressText = computed(() => {
  const request = props.request;
  if (request.state === 'queued') {
    return request.retryAfter && request.retryAfter > 0
      ? 'Waiting to retry...'
      : 'Queued, waiting to start...';
  }
  if (request.state === 'running') {
    if (request.phase) return `Phase: ${request.phase}`;
    if (request.retryAfter && request.retryAfter > 0) return 'Retrying...';
    return 'Generating...';
  }
  return '';
});

const attemptLabel = computed(() => {
  const attempt = props.request.retryAttempt;
  if (attempt === null || attempt <= 1) return '';
  return `Attempt ${attempt}`;
});

const retryCountdown = computed(() => {
  if (!isLive.value) return null;
  if (props.request.retryAfter !== null && props.request.retryAfter > 0) {
    return guidedRetryCountdownLabel(props.request.retryAtMs, props.nowMs) ?? 'Retrying...';
  }
  return null;
});

const frozenBodyJson = computed(() => {
  if (!props.request.frozenBody) return 'What was sent is no longer known here.';
  return JSON.stringify(props.request.frozenBody, null, 2);
});

const acceptBlock = computed(() =>
  computeGuidedAcceptBlockReason(props.request, {
    hasBoundHost: props.hostBound,
    hostMatches: props.hostMatches,
  }),
);

const retryBlock = computed(() =>
  computeGuidedRetryBlockReason(props.request, props.hasLiveRequest),
);

const dismissBlock = computed(() =>
  isLive.value
    ? { code: 'live', message: 'Stop the draft before discarding it.' }
    : null,
);

const resultKind = computed(() => props.request.artifactKind || props.request.kind);
/** Lorebook and character results are read as text first and can stand alone. */
const isLibraryKind = computed(() => isGuidedUniverseContentKind(resultKind.value));
const canSaveToLibrary = computed(
  () => isLibraryKind.value && isDone.value && props.universeHost === true,
);

const draftEditable = computed(
  () =>
    isDone.value &&
    ((props.hostBound && props.hostMatches) || canSaveToLibrary.value),
);

const frozenOpen = ref(false);
const rawOpen = ref(false);
const editOpen = ref(false);

function setEditOpen(value: boolean): void {
  editOpen.value = value === true;
}

function setFrozenOpen(value: boolean): void {
  frozenOpen.value = value === true;
}

function setRawOpen(value: boolean): void {
  rawOpen.value = value === true;
}

function onDraftInput(value: unknown): void {
  emit('update-draft', props.request.id, typeof value === 'string' ? value : '');
}

const cardError = computed(() =>
  props.request.error && !props.request.diagnostics ? props.request.error : null,
);
const cardErrorMeta = computed(() => formatUiErrorMeta(cardError.value));

function copyRequestId(): void {
  const requestId = cardErrorMeta.value?.requestId;
  if (requestId) void copyValue('Request id', requestId);
}

const copyFeedback = ref('');
let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

async function copyValue(label: string, value: string): Promise<void> {
  const ok = await copyToClipboard(value);
  copyFeedback.value = ok ? `${label} copied` : `Unable to copy ${label.toLowerCase()}`;
  if (feedbackTimer !== null) clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    feedbackTimer = null;
    copyFeedback.value = '';
  }, 2000);
}

onBeforeUnmount(() => {
  if (feedbackTimer !== null) {
    clearTimeout(feedbackTimer);
    feedbackTimer = null;
  }
});
</script>

<template>
  <UCard
    as="article"
    :data-guided-request="props.request.id"
    :data-guided-request-state="props.request.state"
    :data-guided-request-kind="props.request.kind"
    class="min-w-0"
    :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }"
    :aria-label="`${kindLabel} guided request`"
  >
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <span class="text-sm font-medium text-highlighted" data-guided-card-kind>
          {{ kindLabel }}
        </span>
        <UBadge
          :label="stateLabel"
          :color="stateColor"
          variant="subtle"
          size="sm"
          data-guided-card-state
        />
        <UBadge
          v-if="props.request.accepted"
          label="Kept"
          color="success"
          variant="subtle"
          size="sm"
          data-guided-card-accepted
        />
        <UBadge
          v-else-if="props.included || props.request.leftOut"
          :label="props.included ? 'Will be added' : 'Left out'"
          :color="props.included ? 'primary' : 'neutral'"
          variant="subtle"
          size="sm"
          :data-guided-card-included="props.included ? 'true' : 'false'"
        />
        <UBadge
          v-if="props.request.recovered"
          label="Recovered"
          color="neutral"
          variant="subtle"
          size="sm"
          data-guided-card-recovered
        />
      </div>
      <span
        data-guided-card-host
        class="text-meta text-muted"
      >
        {{ hostLabel }}
      </span>
    </div>

    <div
      v-if="isLive"
      class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted"
    >
      <span v-if="progressText" data-guided-card-progress role="status">{{ progressText }}</span>
      <span v-if="attemptLabel" data-guided-card-attempt>{{ attemptLabel }}</span>
      <span v-if="retryCountdown" data-guided-card-retry-countdown>{{ retryCountdown }}</span>
    </div>

    <p
      v-if="props.request.finishReason"
      data-guided-card-finish-reason
      class="m-0 text-meta text-muted"
    >
      How it ended: {{ props.request.finishReason }}
    </p>

    <UCollapsible v-if="!props.request.assembled" :open="frozenOpen" @update:open="setFrozenOpen">
      <template v-slot:default="{ open }">
        <UButton
          data-guided-card-frozen-toggle
          :icon="open ? icons.chevronDown : icons.chevronRight"
          :label="open ? 'Hide what was sent' : 'Show what was sent'"
          :aria-expanded="open"
          color="neutral"
          variant="ghost"
          size="xs"
          class="self-start touch-target"
        />
      </template>
      <template #content>
        <pre
          data-guided-card-frozen-body
          class="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
        >{{ frozenBodyJson }}</pre>
      </template>
    </UCollapsible>

    <div v-if="props.request.rawJson" class="flex min-w-0 flex-col gap-2">
      <UCollapsible v-if="!props.request.assembled" :open="rawOpen" @update:open="setRawOpen">
        <template v-slot:default="{ open }">
          <UButton
            data-guided-card-raw-toggle
            :icon="open ? icons.chevronDown : icons.chevronRight"
            :label="open ? 'Hide the original answer' : 'Show the original answer'"
            :aria-expanded="open"
            color="neutral"
            variant="ghost"
            size="xs"
            class="self-start touch-target"
          />
        </template>
        <template #content>
          <pre
            data-guided-card-raw-json
            class="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
          >{{ props.request.rawJson }}</pre>
        </template>
      </UCollapsible>

      <GuidedLoreList
        v-if="resultKind === 'lorebook' && draftEditable"
        :json="props.request.draftJson"
        @update="(json) => emit('update-draft', props.request.id, json)"
      />
      <GuidedArtifactReview
        v-else
        :kind="resultKind"
        :json="props.request.draftJson"
      />
      <UCollapsible
        :open="editOpen || props.request.draftError !== null"
        :unmount-on-hide="false"
        @update:open="setEditOpen"
      >
        <UButton
          data-guided-card-edit-toggle
          :icon="editOpen ? icons.chevronDown : icons.chevronRight"
          :label="editOpen ? 'Hide JSON editor' : 'Edit as JSON'"
          color="neutral"
          variant="ghost"
          size="xs"
          class="self-start touch-target"
        />
        <template #content>
          <FormField
            label="Result JSON"
            :help="
              draftEditable
                ? 'Your edits are what is kept.'
                : 'Only a finished draft of the open record can be edited.'
            "
          >
            <UTextarea
              data-guided-card-draft
              :model-value="props.request.draftJson"
              :rows="8"
              :disabled="!draftEditable"
              class="w-full font-mono text-meta"
              @update:model-value="onDraftInput"
            />
            <TokenCount :text="props.request.draftJson" />
          </FormField>
        </template>
      </UCollapsible>
      <p
        v-if="props.request.draftError"
        data-guided-card-json-error
        class="m-0 text-meta text-error"
        role="alert"
      >
        {{ props.request.draftError }}
      </p>
    </div>

    <div v-if="isDone && (props.request.sources.length > 0 || searched)" data-guided-card-sources>
      <h4 class="m-0 text-meta font-semibold text-highlighted">Web sources</h4>
      <ul v-if="props.request.sources.length > 0" class="m-0 list-disc pl-5 text-meta">
        <li v-for="source in props.request.sources" :key="source.url" class="min-w-0 break-words">
          <a
            :href="source.url"
            :title="source.url"
            target="_blank"
            rel="noopener noreferrer"
            class="text-primary underline"
          >{{ source.title }}</a>
        </li>
      </ul>
      <p v-if="searched && !providerListed" data-guided-card-no-sources class="m-0 text-meta text-muted">
        The provider did not say which pages its search used, or whether it searched.
      </p>
    </div>

    <GuidedDiagnostics
      v-if="props.request.diagnostics"
      :details="props.request.diagnostics"
    />

    <div
      v-if="cardErrorMeta"
      data-guided-card-error
      class="flex min-w-0 flex-col gap-1"
    >
      <UAlert
        color="error"
        variant="subtle"
        :title="cardErrorMeta.message"
        role="alert"
      />
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted">
        <span v-if="cardErrorMeta.code" data-guided-card-error-code>
          Code: {{ cardErrorMeta.code }}
        </span>
        <span v-if="cardErrorMeta.requestId" data-guided-card-error-request-id>
          Request ID: {{ cardErrorMeta.requestId }}
        </span>
        <UButton
          v-if="cardErrorMeta.requestId"
          data-guided-card-copy-request-id
          :icon="icons.copy"
          label="Copy request id"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="copyRequestId"
        />
        <ReportButton
          v-if="props.request.jobId"
          :target="{ job_id: props.request.jobId, problem: cardErrorMeta.message }"
          class="touch-target"
        />
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UButton
        v-if="!props.request.accepted"
        data-guided-card-accept
        :label="props.included ? 'Build on it' : 'Add this one'"
        size="xs"
        :color="props.included ? 'neutral' : 'primary'"
        :variant="props.included ? 'outline' : 'soft'"
        class="touch-target"
        :disabled="acceptBlock !== null"
        :aria-describedby="acceptBlock ? `${props.request.id}-accept-reason` : undefined"
        :title="props.included ? 'The next drafts see this one too' : 'Finishing adds it, and the next drafts see it'"
        @click="emit('accept', props.request.id)"
      />
      <UButton
        v-if="props.request.accepted || props.included"
        data-guided-card-leave-out
        label="Leave out"
        title="Finishing does not add this draft"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="emit('leave-out', props.request.id)"
      />
      <UButton
        v-if="canSaveToLibrary"
        data-guided-card-save-library
        :label="resultKind === 'lorebook' ? 'Save as library lorebook' : 'Save as library character'"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        :loading="props.request.saving === true"
        :disabled="props.request.saving === true || props.request.savedAs !== undefined"
        @click="emit('save-library', props.request.id)"
      />
      <UButton
        v-if="canShowRetry"
        data-guided-card-retry
        :icon="icons.refreshCw"
        label="Retry"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        :disabled="retryBlock !== null"
        :aria-describedby="retryBlock ? `${props.request.id}-retry-reason` : undefined"
        @click="emit('retry', props.request.id)"
      />
      <UButton
        data-guided-card-dismiss
        label="Discard"
        size="xs"
        color="neutral"
        variant="ghost"
        class="touch-target"
        :disabled="dismissBlock !== null"
        :aria-describedby="dismissBlock ? `${props.request.id}-dismiss-reason` : undefined"
        @click="emit('dismiss', props.request.id)"
      />
      <UButton
        v-if="isLive"
        data-guided-card-cancel
        label="Stop"
        size="xs"
        color="error"
        variant="outline"
        class="touch-target"
        @click="emit('cancel', props.request.id)"
      />
    </div>

    <div class="flex min-w-0 flex-col gap-1">
      <p
        v-if="props.request.savedAs !== undefined"
        data-guided-card-saved
        class="m-0 text-meta text-success"
        role="status"
      >
        Saved to the library as {{ props.request.savedAs }}.
      </p>
      <p
        v-if="acceptBlock"
        :id="`${props.request.id}-accept-reason`"
        data-guided-card-accept-reason
        class="m-0 text-meta text-muted"
      >
        {{ acceptBlock.message }}
      </p>
      <p
        v-if="canShowRetry && retryBlock"
        :id="`${props.request.id}-retry-reason`"
        data-guided-card-retry-reason
        class="m-0 text-meta text-muted"
      >
        {{ retryBlock.message }}
      </p>
      <p
        v-if="dismissBlock"
        :id="`${props.request.id}-dismiss-reason`"
        data-guided-card-dismiss-reason
        class="m-0 text-meta text-muted"
      >
        {{ dismissBlock.message }}
      </p>
      <span
        v-if="copyFeedback"
        data-guided-card-copy-feedback
        class="text-meta text-muted"
        role="status"
      >
        {{ copyFeedback }}
      </span>
    </div>
  </UCard>
</template>
