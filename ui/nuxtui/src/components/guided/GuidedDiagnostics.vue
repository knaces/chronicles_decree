<script setup lang="ts">
// Inline guided_invalid diagnostics: reason, finish reason, response id,
// truncation cause, validation errors, raw tail, copy actions, shorten hints.
// The single Retry action lives on GuidedRequestCard with disabled reason +
// aria-describedby. Inline only (never toast-only).
import { computed, onBeforeUnmount, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import {
  guidedInvalidReasonLabel,
  guidedShortenHint,
  guidedTruncationCauseLabel,
} from '@/stores/guided-helpers';
import type { GuidedInvalidDetails } from '@/stores/guided-helpers';

const props = defineProps<{ details: GuidedInvalidDetails }>();

const validationErrorList = computed(() => props.details.validation_errors ?? []);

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
  <div
    data-guided-diagnostics
    class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-2"
    role="group"
    aria-label="Guided output diagnostics"
  >
    <UAlert
      color="error"
      variant="subtle"
      :title="guidedInvalidReasonLabel(props.details.reason)"
      :description="props.details.message || undefined"
      data-guided-diagnostics-message
    />

    <dl class="m-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-meta">
      <dt class="text-muted">Kind</dt>
      <dd class="m-0 min-w-0 break-words text-toned" data-guided-diagnostics-kind>
        {{ props.details.kind || 'unknown' }}
      </dd>

      <dt class="text-muted">Finish reason</dt>
      <dd class="m-0 min-w-0 break-words text-toned" data-guided-diagnostics-finish-reason>
        {{ props.details.finish_reason || 'unknown' }}
      </dd>

      <dt class="text-muted">Truncation</dt>
      <dd class="m-0 min-w-0 break-words text-toned" data-guided-diagnostics-truncation>
        <template v-if="props.details.truncation_cause">
          {{ guidedTruncationCauseLabel(props.details.truncation_cause) }}
          ({{ props.details.truncation_cause }})
        </template>
        <template v-else>{{ props.details.truncated ? 'Truncated' : 'Not truncated' }}</template>
      </dd>

      <dt class="text-muted">Response id</dt>
      <dd class="m-0 flex min-w-0 flex-wrap items-center gap-1">
        <span
          data-guided-diagnostics-response-id
          class="min-w-0 break-all font-mono text-toned"
        >
          {{ props.details.response_id || 'none' }}
        </span>
        <UButton
          v-if="props.details.response_id"
          data-guided-diagnostics-copy-response
          :icon="icons.copy"
          label="Copy response id"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="copyValue('Response id', props.details.response_id)"
        />
      </dd>
    </dl>

    <div
      v-if="validationErrorList.length > 0"
      class="flex min-w-0 flex-col gap-1"
    >
      <span class="text-meta font-semibold text-highlighted">Validation errors</span>
      <ul
        data-guided-diagnostics-validation-errors
        class="m-0 flex list-none flex-col gap-1 p-0 text-meta"
      >
        <li
          v-for="(error, index) in validationErrorList"
          :key="`${error.path}:${index}`"
          data-guided-diagnostics-validation-error
          class="min-w-0 break-words text-toned"
        >
          <span class="font-mono text-highlighted">{{ error.path || '(root)' }}</span>:
          {{ error.message }}
        </li>
      </ul>
    </div>

    <div class="flex min-w-0 flex-col gap-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-meta font-semibold text-highlighted">Raw output tail</span>
        <UButton
          v-if="props.details.raw_tail"
          data-guided-diagnostics-copy-tail
          :icon="icons.copy"
          label="Copy raw tail"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="copyValue('Raw tail', props.details.raw_tail)"
        />
      </div>
      <pre
        data-guided-diagnostics-raw-tail
        class="m-0 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
      >{{ props.details.raw_tail || '(empty)' }}</pre>
    </div>

    <p data-guided-diagnostics-shorten-hint class="m-0 text-meta text-muted">
      {{ guidedShortenHint(props.details) }}
    </p>

    <span
      v-if="copyFeedback"
      data-guided-diagnostics-copy-feedback
      class="text-meta text-muted"
      role="status"
    >
      {{ copyFeedback }}
    </span>
  </div>
</template>
