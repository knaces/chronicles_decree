<script setup lang="ts">
// The one "Guided add" button, beside the plain New or Add of a level.
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';

withDefaults(defineProps<{ disabled?: boolean; label?: string; hint?: string }>(), {
  label: 'Guided add',
  hint: 'Describe it and the AI writes a draft for you to review',
});
const emit = defineEmits<{ click: [] }>();
</script>

<template>
  <UTooltip :text="hint">
    <UButton
      data-guided-add
      :icon="icons.draftMessage"
      :label="label"
      size="sm"
      color="primary"
      variant="soft"
      class="touch-target"
      :disabled="disabled"
      @click="emit('click')"
    />
  </UTooltip>
</template>
