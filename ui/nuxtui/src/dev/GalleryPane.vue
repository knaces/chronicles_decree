<script setup lang="ts">
// Local gallery demo pane body for SplitPaneLayout slots. The layout slot scope
// supplies the collapse callback; this component only renders representative
// title/body content and a 44px collapse button.
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';

defineProps<{
  title: string;
  body: string;
  collapsible?: boolean;
}>();

const emit = defineEmits<{ collapse: [] }>();

function collapse(): void {
  emit('collapse');
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default px-3 py-1">
      <h3 class="truncate text-compact font-semibold text-highlighted">{{ title }}</h3>
      <UButton
        v-if="collapsible"
        :icon="icons.panelLeftClose"
        color="neutral"
        variant="ghost"
        square
        class="min-h-11 min-w-11"
        :aria-label="`Collapse ${title}`"
        @click="collapse"
      />
    </div>
    <div class="min-h-0 flex-1 p-3">
      <p class="text-compact text-muted">{{ body }}</p>
    </div>
  </div>
</template>
