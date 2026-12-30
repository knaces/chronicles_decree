<script setup lang="ts">
// A state in a list of facts: color and icon say at a glance whether it needs
// attention, the word says what it is.
import UBadge from '@nuxt/ui/components/Badge.vue';
import { icons } from '@/design/icons';

export type StatusTone = 'good' | 'bad' | 'attention' | 'off';

defineProps<{ tone: StatusTone; label: string }>();

const LOOK = {
  good: { color: 'success', icon: icons.circleCheck },
  bad: { color: 'error', icon: icons.circleX },
  attention: { color: 'warning', icon: icons.warning },
  off: { color: 'neutral', icon: icons.circleMinus },
} as const;
</script>

<template>
  <UBadge :label="label" :icon="LOOK[tone].icon" :color="LOOK[tone].color" variant="subtle" size="sm" />
</template>
