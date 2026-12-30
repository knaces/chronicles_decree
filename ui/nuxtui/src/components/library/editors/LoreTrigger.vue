<script setup lang="ts">
// How a lore entry gets into the prompt: one icon per trigger, in the order
// they are checked; the tooltip has the whole sentence. Only what is sent every
// turn has the main color.
import { computed } from 'vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { entryJoinSentence, entryTriggerKinds, normalizeLoreSpec } from '@/composables/entry-form';
import type { EntryTriggerKind, EntryVariant } from '@/composables/entry-form';
import { TRIGGER_ICONS } from '@/composables/trigger-icons';

const props = withDefaults(defineProps<{ spec: unknown; variant?: EntryVariant }>(), { variant: 'lorebook' });

const TONES: Partial<Record<EntryTriggerKind, string>> = {
  always: 'text-primary',
  off: 'text-dimmed',
  never: 'text-warning',
};

const spec = computed(() => normalizeLoreSpec(props.spec, props.variant));
const kinds = computed(() => entryTriggerKinds(spec.value));
const sentence = computed(() => entryJoinSentence(spec.value));
</script>

<template>
  <span role="img" :aria-label="sentence" :title="sentence" :data-lore-trigger="kinds.join(' ')" class="inline-flex shrink-0 gap-0.5">
    <UIcon v-for="kind in kinds" :key="kind" :name="TRIGGER_ICONS[kind]" class="size-4" :class="TONES[kind] ?? 'text-toned'" />
  </span>
</template>
