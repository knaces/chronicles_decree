<script setup lang="ts">
// How a lore entry reaches the prompt, in two words, with the explanation in
// its tooltip.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import { entryIsTransient, normalizeLoreSpec } from '@/composables/entry-form';
import type { EntryVariant } from '@/composables/entry-form';

const props = defineProps<{ spec: unknown; variant: EntryVariant; entryKey: string }>();

const kind = computed(() => {
  const spec = normalizeLoreSpec(props.spec, props.variant, props.entryKey);
  if (!spec.enabled) return { label: 'Triggers off', help: 'Nothing triggers it, so it is not sent as lore.' };
  return entryIsTransient(spec)
    ? {
        label: 'Transient lore',
        help: 'A lorebook entry sent fresh at the end of the prompt on each turn it joins. It does not stay in the history.',
      }
    : {
        label: 'Normal lore',
        help: 'An ordinary lorebook entry. Once it joins, it stays in the part of the prompt the provider can reuse: with the other lore, or in the chat history at the turn it joined.',
      };
});
</script>

<template>
  <WithHelp :label="kind.label" :text="kind.help">
    <UBadge :label="kind.label" color="neutral" variant="subtle" size="sm" class="whitespace-nowrap" data-lore-kind />
  </WithHelp>
</template>
