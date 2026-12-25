<script setup lang="ts">
// Test button of an API or connection editor, in the form footer. The outcome
// is a toast (see useConnectionTestAction); the reason of a failure stays here.
import UButton from '@nuxt/ui/components/Button.vue';

const props = withDefaults(
  defineProps<{
    label?: string;
    testing: boolean;
    disabled: boolean;
    /** Why it cannot run now, or what it leaves out. */
    note: string;
    failure: string;
  }>(),
  { label: 'Test' },
);
const emit = defineEmits<{ run: [] }>();
</script>

<template>
  <div data-editor-test-group class="flex min-w-0 flex-wrap items-center gap-2">
    <span
      v-if="props.failure"
      data-editor-test-result
      data-test-outcome="failure"
      role="alert"
      class="min-w-0 text-sm text-error wrap-anywhere"
    >
      {{ props.failure }}
    </span>
    <span v-if="props.note" data-editor-test-reason class="min-w-0 text-xs text-muted" role="status">
      {{ props.note }}
    </span>
    <UButton
      data-editor-test
      :label="props.label"
      color="neutral"
      variant="subtle"
      class="touch-target"
      :loading="props.testing"
      :disabled="props.disabled"
      @click="emit('run')"
    />
  </div>
</template>
