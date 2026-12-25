<script setup lang="ts">
// Review of one manual compression: asks for a shorter version of `original` on
// mount, shows it for correction beside the original, and hands the accepted
// text to the host. Nothing is stored here; the host saves through the entry's
// ordinary update.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { previewCompression, useManualCompression } from '@/stores';
import type { UiError } from '@/stores';
import { formatUiErrorText } from '@/shared/errors';

const props = withDefaults(
  defineProps<{
    original: string;
    applyLabel: string;
    applyNote?: string;
    dismissLabel?: string;
    busy?: boolean;
    /** Why the result cannot be used right now (host validation, save error). */
    error?: string;
  }>(),
  { applyNote: '', dismissLabel: 'Keep original', busy: false, error: '' },
);

const emit = defineEmits<{ apply: [text: string]; dismiss: [] }>();

const manual = useManualCompression();
const sent = ref('');
const result = ref('');
const loading = ref(false);
const failure = ref<UiError | null>(null);
let request = 0;

async function run(): Promise<void> {
  const current = ++request;
  sent.value = props.original;
  result.value = '';
  failure.value = null;
  loading.value = true;
  const out = await previewCompression(sent.value);
  if (current !== request) return;
  loading.value = false;
  if (out.ok) result.value = out.text;
  else failure.value = out.error;
}

onMounted(run);
onBeforeUnmount(() => {
  request += 1;
});

const changed = computed(() => !loading.value && props.original !== sent.value);
const ready = computed(() => !loading.value && failure.value === null);
const hasMacros = computed(() => sent.value.includes('{{'));
const canApply = computed(
  () => ready.value && !changed.value && !props.busy && result.value.trim().length > 0,
);
const failureTitle = computed(() => {
  if (failure.value?.code === 'not_configured') return 'Compression is not set up';
  if (failure.value?.code === 'busy') return 'Compression is not ready yet';
  return 'Could not compress this text';
});

function onResult(value: unknown): void {
  result.value = typeof value === 'string' ? value : '';
}
</script>

<template>
  <section
    data-compress-review
    aria-label="Compression review"
    class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
  >
    <p v-if="loading" data-compress-loading class="m-0 text-sm text-muted" role="status">
      Compressing...
      <template v-if="manual.method === 'browser'">
        This runs in your browser; the first use downloads the model and can take a while.
      </template>
    </p>
    <UAlert
      v-else-if="failure"
      data-compress-error
      color="error"
      variant="subtle"
      :title="failureTitle"
      :description="formatUiErrorText(failure)"
      role="alert"
    />
    <template v-else>
      <UAlert
        v-if="hasMacros"
        data-compress-macros
        color="warning"
        variant="subtle"
        title="The original uses {{ }} macros. Check that the result still has them where they belong."
        role="status"
      />
      <div class="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3">
        <FormField :label="`Original (${sent.length} characters)`">
          <UTextarea data-compress-original :model-value="sent" :rows="8" readonly class="w-full" />
        </FormField>
        <FormField :label="`Compressed, editable (${result.length} characters)`">
          <UTextarea
            data-compress-result
            :model-value="result"
            :rows="8"
            :disabled="busy"
            class="w-full"
            @update:model-value="onResult"
          />
        </FormField>
      </div>
      <p data-compress-notice class="m-0 text-xs text-warning">
        Using the compressed text replaces the original. Entries have no version history, so the
        longer text cannot be restored. {{ applyNote }}
      </p>
    </template>
    <UAlert
      v-if="changed"
      data-compress-changed
      color="warning"
      variant="subtle"
      title="The text changed since it was compressed. Compress again."
      role="status"
    />
    <UAlert v-if="error" data-compress-host-error color="error" variant="subtle" :title="error" role="alert" />
    <div class="flex flex-wrap items-center gap-2">
      <UButton
        v-if="ready && !changed"
        data-compress-apply
        type="button"
        :label="applyLabel"
        :loading="busy"
        :disabled="!canApply"
        class="touch-target"
        @click="emit('apply', result)"
      />
      <UButton
        v-if="!loading && (failure || changed)"
        data-compress-retry
        type="button"
        label="Compress again"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="run"
      />
      <UButton
        data-compress-dismiss
        type="button"
        :label="dismissLabel"
        color="neutral"
        variant="ghost"
        class="touch-target"
        :disabled="busy"
        @click="emit('dismiss')"
      />
    </div>
  </section>
</template>
