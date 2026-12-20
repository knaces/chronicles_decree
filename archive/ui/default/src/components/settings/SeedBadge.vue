<script setup lang="ts">
import { computed } from 'vue';
import { Button, Tag } from 'openvue';
import type { ProvenanceEntry } from '@/stores';
import { canResetSeed, seedBadge } from './settings-helpers';

// Seed provenance badge (Default / Edited / Missing) with a per-field reset
// button. Renders nothing when the path has no provenance entry.

const props = withDefaults(
  defineProps<{
    entry?: ProvenanceEntry | null;
    fieldLabel?: string;
    busy?: boolean;
    disabled?: boolean;
  }>(),
  {
    entry: null,
    fieldLabel: '',
    busy: false,
    disabled: false,
  },
);

const emit = defineEmits<{ (event: 'reset'): void }>();

const badge = computed(() => seedBadge(props.entry));
const canReset = computed(
  () => canResetSeed(props.entry) && !props.busy && !props.disabled,
);
const resetLabel = computed(() =>
  props.fieldLabel ? `Reset ${props.fieldLabel} to default` : 'Reset field to default',
);
</script>

<template>
  <span v-if="badge" class="seed-badge u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
    <Tag :value="badge.label" :severity="badge.severity" />
    <Button
      v-if="canReset"
      label="Reset"
      size="small"
      severity="secondary"
      outlined
      :aria-label="resetLabel"
      :disabled="!canReset"
      @click="emit('reset')"
    />
  </span>
</template>
