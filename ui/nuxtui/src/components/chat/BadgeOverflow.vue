<script setup lang="ts">
// The badges in the head of a message, written or still arriving: the first few
// stand in the line, the others behind a "+N" button.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { splitBadges } from './helpers';

const props = defineProps<{
  badges: Parameters<typeof splitBadges>[0];
  /** Name under which focus returns to the button. */
  focusField: string;
}>();
const emit = defineEmits<{ open: [open: boolean] }>();

const parts = computed(() => splitBadges(props.badges));
</script>

<template>
  <UBadge
    v-for="badge in parts.visible"
    :key="badge.label"
    :label="badge.label"
    :color="badge.severity"
    variant="subtle"
    size="sm"
  />
  <UPopover v-if="parts.hidden.length > 0" @update:open="(open: boolean) => emit('open', open)">
    <UButton
      :label="`+${parts.hidden.length}`"
      size="xs"
      color="neutral"
      variant="ghost"
      class="touch-target touch-square"
      :data-focus-field="props.focusField"
      :aria-label="`Show ${parts.hidden.length} more badges`"
    />
    <template #content>
      <div class="flex flex-col gap-2 p-2" aria-label="More badges">
        <UBadge
          v-for="badge in parts.hidden"
          :key="badge.label"
          :label="badge.label"
          :color="badge.severity"
          variant="subtle"
          size="sm"
        />
      </div>
    </template>
  </UPopover>
</template>
