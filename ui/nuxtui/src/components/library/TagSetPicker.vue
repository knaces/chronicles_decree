<script setup lang="ts">
// Saved tag sets for gallery pictures: apply one into the tags being edited,
// save the current tags under a name, or delete a set. Sets live in the synced
// `ui.prefs.galleryTagSets` preference.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import { icons } from '@/design/icons';
import { useUiStateStore } from '@/stores';
import { parseTagsText } from './editors/editor-helpers';
import { galleryTagsError } from './gallery-helpers';

const props = defineProps<{ tags: string[]; disabled?: boolean }>();
const emit = defineEmits<{ apply: [tags: string[]] }>();

const uiState = useUiStateStore();
const sets = computed(() => uiState.prefs.galleryTagSets);
const name = ref('');
const canSave = computed(
  () =>
    name.value.trim() !== '' && props.tags.length > 0 && galleryTagsError(props.tags) === null,
);

function apply(tags: readonly string[]): void {
  emit('apply', parseTagsText([...props.tags, ...tags].join('\n')));
}

/** Saving under an existing name replaces that set. */
async function save(): Promise<void> {
  if (!canSave.value) return;
  const next = name.value.trim();
  const others = sets.value.filter((set) => set.name !== next);
  if (await uiState.setPref('galleryTagSets', [...others, { name: next, tags: [...props.tags] }])) {
    name.value = '';
  }
}

function remove(setName: string): void {
  void uiState.setPref(
    'galleryTagSets',
    sets.value.filter((set) => set.name !== setName),
  );
}
</script>

<template>
  <div data-tag-sets class="flex min-w-0 flex-wrap items-center gap-2">
    <span v-if="sets.length > 0" class="text-xs text-muted">Tag sets</span>
    <span v-for="set in sets" :key="set.name" class="inline-flex items-center">
      <UButton
        :data-tag-set="set.name"
        :label="set.name"
        :title="set.tags.join(', ')"
        size="xs"
        color="neutral"
        variant="outline"
        :disabled="disabled"
        class="touch-target"
        @click="apply(set.tags)"
      />
      <UButton
        :data-tag-set-delete="set.name"
        :icon="icons.close"
        :aria-label="`Delete tag set ${set.name}`"
        :title="`Delete tag set ${set.name}`"
        size="xs"
        color="neutral"
        variant="ghost"
        :disabled="disabled"
        class="touch-target"
        @click="remove(set.name)"
      />
    </span>
    <UInput
      v-model="name"
      data-tag-set-name
      placeholder="Set name"
      aria-label="Tag set name"
      title="Name to keep these tags under, to add them again later"
      size="sm"
      :disabled="disabled"
      class="w-36"
      @keydown.enter.prevent="save"
    />
    <UButton
      data-tag-set-save
      label="Save as set"
      size="xs"
      color="neutral"
      variant="soft"
      :disabled="disabled || !canSave"
      class="touch-target"
      @click="save"
    />
  </div>
</template>
