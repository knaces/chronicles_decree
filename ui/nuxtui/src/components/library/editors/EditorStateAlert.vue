<script setup lang="ts">
// Non-ready EntityEditorShell state alerts (missing / load error / loading).
// Shared by the bare page-detail state and the window-chrome state shell.
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';

withDefaults(
  defineProps<{
    kind: string;
    loadState: 'ready' | 'loading' | 'error' | 'missing';
    loadError?: string;
    missingText?: string;
    missingDeleted?: boolean;
  }>(),
  {
    loadError: '',
    missingText: '',
    missingDeleted: false,
  },
);

const emit = defineEmits<{ retryLoad: [] }>();
</script>

<template>
  <div
    v-if="loadState === 'missing'"
    data-editor-missing
    :data-editor-kind="kind"
    :data-editor-missing-deleted="missingDeleted ? 'true' : 'false'"
    class="flex min-w-0 flex-col p-4"
  >
    <UAlert
      color="warning"
      variant="subtle"
      :title="missingText || `This ${kind} was not found.`"
      :description="missingDeleted ? 'This record was deleted. Choose another record from the list.' : undefined"
      role="alert"
    >
      <template #actions>
        <slot name="actions" />
        <UButton
          v-if="!missingDeleted"
          data-editor-missing-retry
          label="Retry"
          size="sm"
          color="neutral"
          variant="outline"
          @click="emit('retryLoad')"
        />
      </template>
    </UAlert>
  </div>
  <div
    v-else-if="loadState === 'error'"
    data-editor-load-error
    :data-editor-kind="kind"
    class="flex min-w-0 flex-col p-4"
  >
    <UAlert
      color="error"
      variant="subtle"
      :title="loadError || `Failed to load this ${kind}.`"
      role="alert"
    >
      <template #actions>
        <slot name="actions" />
        <UButton
          data-editor-load-retry
          label="Retry"
          size="sm"
          color="error"
          variant="outline"
          @click="emit('retryLoad')"
        />
      </template>
    </UAlert>
  </div>
  <div
    v-else-if="loadState === 'loading'"
    data-editor-loading
    :data-editor-kind="kind"
    class="flex min-w-0 flex-col p-4"
  >
    <UAlert
      color="info"
      variant="subtle"
      :title="`Loading ${kind}...`"
      role="status"
      aria-busy="true"
    >
      <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    </UAlert>
  </div>
</template>
