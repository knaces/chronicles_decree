<script setup lang="ts">
// The one "Guided add" button, beside the plain New or Add of a level.
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';

defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ click: [] }>();
</script>

<template>
  <UTooltip text="Describe it and the AI writes a draft for you to review">
    <UButton
      data-guided-add
      :icon="icons.draftMessage"
      label="Guided add"
      size="sm"
      color="primary"
      variant="soft"
      class="touch-target"
      :disabled="disabled"
      @click="emit('click')"
    />
  </UTooltip>
</template>
