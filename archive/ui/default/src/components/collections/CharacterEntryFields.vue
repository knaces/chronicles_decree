<script setup lang="ts">
import { computed } from 'vue';
import { Fieldset } from 'openvue';
import { useCollectionsStore } from '@/stores';
import type { CollectionKind } from '@/stores';
import { getPathValue, isPlainObject } from './collection-helpers';
import LoreEntrySpecEditor from '../lorebook/LoreEntrySpecEditor.vue';

// Editor for one character sheet insertion block (description or notes). Uses
// the shared lore.Spec structured editor with the variant defaults called out.

const props = withDefaults(
  defineProps<{
    kind: CollectionKind;
    pathPrefix: string;
    legend?: string;
    contentLabel?: string;
    variant?: 'character-description' | 'character-notes';
  }>(),
  {
    legend: 'Entry',
    contentLabel: 'Description',
    variant: 'character-description',
  },
);

const collections = useCollectionsStore();

const value = computed<Record<string, unknown>>(
  () => collections.workspace(props.kind).draft?.value ?? {},
);
const entry = computed<Record<string, unknown>>(() => {
  const raw = getPathValue(value.value, props.pathPrefix);
  const base = isPlainObject(raw) ? raw : {};
  return typeof base.description === 'string' ? base : { ...base, description: '' };
});

const variantHint = computed(() =>
  props.variant === 'character-notes'
    ? 'Defaults: transient, fuzzy {{self}} keyword, chat-only surface and scan scope. Advanced fields override these defaults.'
    : 'Defaults: enabled, every turn (always-on), surfaces chat + active party. Advanced fields override these defaults.',
);

function setSpec(next: Record<string, unknown>): void {
  collections.setField(props.kind, props.pathPrefix, {
    ...next,
    description: typeof next.description === 'string' ? next.description : '',
  });
}
</script>

<template>
  <Fieldset :legend="legend">
    <div class="u-col u-gap-2">
      <span class="u-muted" style="font-size: 0.78rem">{{ variantHint }}</span>
      <LoreEntrySpecEditor
        :model-value="entry"
        :path-prefix="pathPrefix"
        :description-label="contentLabel"
        @update:model-value="setSpec"
      />
    </div>
  </Fieldset>
</template>
