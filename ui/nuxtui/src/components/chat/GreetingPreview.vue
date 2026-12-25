<script setup lang="ts">
// A greeting or reply as the chat will show it: formatted, with names filled in.
import { computed } from 'vue';
import ExpandablePreview from '@/components/container/ExpandablePreview.vue';
import { injectViewMacros, startingViewMacros } from '@/composables/view-macros';
import { useCollectionsStore, useSettingsStore } from '@/stores';
import { entityDisplayName } from '@/shared/entities';
import { getByPath } from '@/stores/helpers';
import type { Card } from '@/contracts/wire.generated';
import MarkdownProse from './MarkdownProse.vue';

const props = withDefaults(
  defineProps<{ text: string; universe: Card | null; label?: string }>(),
  { label: 'Opening message' },
);

const collections = useCollectionsStore();
const settings = useSettingsStore();
const chatMacros = injectViewMacros();
const macros = computed(() => {
  if (chatMacros.value) return chatMacros.value;
  const id = getByPath(settings.effectiveValues, 'party.user_character_id');
  const user = (collections.characters ?? []).find((entry) => entry.id === id);
  return startingViewMacros(
    props.universe ? entityDisplayName(props.universe) : '',
    user ? entityDisplayName(user) : '',
  );
});
</script>

<template>
  <ExpandablePreview :label="props.label">
    <MarkdownProse :text="props.text" :macros="macros" />
  </ExpandablePreview>
</template>
