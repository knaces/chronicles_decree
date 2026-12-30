<script setup lang="ts">
// The footer of a form that saves by itself (`use-auto-save.ts`): whether the
// last change is saved, and the way back.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import type { AutoSave } from '@/composables/use-auto-save';
import { icons } from '@/design/icons';
import ContainerFooter from './ContainerFooter.vue';

const props = withDefaults(defineProps<{ auto: AutoSave; idle?: string; /** Something is not right yet, so it is not saved. */ waiting?: boolean }>(), {
  idle: 'Changes are saved as you make them',
});

const state = computed(() => props.auto.state.value);
const waits = computed(() => props.waiting && (state.value === 'idle' || state.value === 'saved'));
const text = computed(() => {
  if (waits.value) return 'Not saved yet: check the marked field';
  switch (state.value) {
    case 'saving':
      return 'Saving';
    case 'saved':
      return 'Saved';
    case 'failed':
      return '';
    default:
      return props.idle;
  }
});
const error = computed(() => (state.value === 'failed' ? `Not saved: ${props.auto.error.value}` : ''));
</script>

<template>
  <ContainerFooter data-auto-save :data-state="state" :error="error">
    <template #status>
      <span role="status" class="flex min-w-0 items-center gap-1.5 text-xs text-muted">
        <UIcon v-if="state === 'saved' && !waits" :name="icons.check" class="size-4 shrink-0 text-success" aria-hidden="true" />
        {{ text }}
      </span>
    </template>
    <UButton
      v-if="state === 'failed'"
      data-auto-save-retry
      label="Try again"
      size="sm"
      color="neutral"
      variant="outline"
      class="touch-target"
      @click="props.auto.flush()"
    />
    <UButton
      v-if="props.auto.canUndo.value"
      data-auto-save-undo
      label="Undo"
      title="Take back the last change. Press again for the one before"
      :icon="icons.rotateCcw"
      size="sm"
      color="neutral"
      variant="ghost"
      class="touch-target"
      :disabled="state === 'saving'"
      @click="props.auto.undo()"
    />
  </ContainerFooter>
</template>
