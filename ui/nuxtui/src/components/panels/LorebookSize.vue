<script setup lang="ts">
// What a lorebook holds, and how much of it reaches every prompt. It informs:
// entries that ignore the budget get a calm mark once they are a lot for the
// context, nothing more.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import { IGNORE_BUDGET_HELP, IGNORE_BUDGET_LABEL } from '@/composables/entry-form';
import type { BookSize } from '@/contracts/wire.generated';
import { bookSizeLines } from './lore-helpers';

const props = defineProps<{
  size: BookSize;
  contextSize?: number;
  /** Most tokens lore may take in the open chat. */
  loreLimit?: number;
}>();

const lines = computed(() =>
  bookSizeLines(props.size, { contextSize: props.contextSize, loreLimit: props.loreLimit }),
);
</script>

<template>
  <div data-lorebook-size class="flex min-w-0 flex-col gap-0.5 text-xs text-muted">
    <p class="m-0">{{ lines.total }}</p>
    <p v-if="lines.always" class="m-0">{{ lines.always }}</p>
    <div v-if="lines.ignoreBudget" class="flex min-w-0 flex-wrap items-center gap-1.5">
      <span>{{ lines.ignoreBudget }}</span>
      <FieldHelp :label="IGNORE_BUDGET_LABEL" :text="IGNORE_BUDGET_HELP" />
      <UBadge
        v-if="lines.large"
        data-lorebook-size-large
        label="A lot"
        :title="lines.large"
        color="warning"
        variant="subtle"
        size="sm"
      />
    </div>
  </div>
</template>
