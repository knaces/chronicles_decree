<script setup lang="ts">
// How a lore entry gets into the prompt, as one icon in front of its name; the
// tooltip has the whole sentence. Only what is sent every turn has the main color.
import { computed } from 'vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { entryJoinSentence, entryTriggerKind, normalizeLoreSpec } from '@/composables/entry-form';
import type { EntryTriggerKind, EntryVariant } from '@/composables/entry-form';
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';

const props = withDefaults(defineProps<{ spec: unknown; variant?: EntryVariant }>(), { variant: 'lorebook' });

const LOOKS: Record<EntryTriggerKind, { icon: IconRef; tone: string }> = {
  always: { icon: icons.pin, tone: 'text-primary' },
  keywords: { icon: icons.key, tone: 'text-toned' },
  relevance: { icon: icons.meaning, tone: 'text-toned' },
  timed: { icon: icons.clock, tone: 'text-toned' },
  off: { icon: icons.circleMinus, tone: 'text-dimmed' },
  never: { icon: icons.warning, tone: 'text-warning' },
};

const spec = computed(() => normalizeLoreSpec(props.spec, props.variant));
const kind = computed(() => entryTriggerKind(spec.value));
const sentence = computed(() => entryJoinSentence(spec.value));
</script>

<template>
  <span role="img" :aria-label="sentence" :title="sentence" :data-lore-trigger="kind" class="inline-flex shrink-0">
    <UIcon :name="LOOKS[kind].icon" class="size-4" :class="LOOKS[kind].tone" />
  </span>
</template>
