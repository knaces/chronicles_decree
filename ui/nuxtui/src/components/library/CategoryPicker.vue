<script setup lang="ts">
// Which categories of the user's own music a chat plays from; none means all.
// Shows nothing while no track has a category and none is chosen.
import { computed, onMounted } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import FormField from '@/components/container/FormField.vue';
import { OWN_MUSIC_ID } from '@/shared/entity-kinds';
import { distinctWords, splitTrackTags } from '@/shared/music';
import { useLibraryStore } from '@/stores';

const props = withDefaults(
  defineProps<{ modelValue: readonly string[]; help: string; label?: string; bare?: boolean; disabled?: boolean }>(),
  { label: 'From your music', bare: false, disabled: false },
);
const emit = defineEmits<{ 'update:modelValue': [categories: string[]] }>();

const library = useLibraryStore();
const gallery = computed(() => library.galleryFor('music', OWN_MUSIC_ID));
onMounted(() => {
  if (!gallery.value.loaded && !gallery.value.loading) void library.loadEntityMedia('music', OWN_MUSIC_ID);
});
const items = computed(() =>
  distinctWords([...gallery.value.assets.map((asset) => splitTrackTags(asset.tags).categories), props.modelValue]),
);
</script>

<template>
  <component :is="bare ? 'div' : FormField" v-if="bare || items.length > 0" v-bind="bare ? {} : { label, help }">
    <USelectMenu
      :model-value="[...modelValue]"
      multiple
      clear
      :items="items"
      :disabled="disabled || items.length === 0"
      :placeholder="items.length > 0 ? 'All categories' : 'Your tracks have no categories yet'"
      :aria-label="label"
      class="w-full"
      data-music-categories
      @update:model-value="(value) => emit('update:modelValue', Array.isArray(value) ? value.map(String) : [])"
    />
  </component>
</template>
