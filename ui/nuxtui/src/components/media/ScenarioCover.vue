<script setup lang="ts">
// The cover of a scenario, where it is picked or read. A press shows the whole
// picture. Nothing without a cover, or when its picture is gone.
import { computed, ref, watch } from 'vue';
import GalleryViewer from '@/components/library/GalleryViewer.vue';
import { useAvatarsStore } from '@/stores';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ universeId: string; scenario: string; label: string }>();

const avatars = useAvatarsStore();
const src = computed(() => avatars.coverFor(props.universeId, props.scenario));
const failed = ref(false);
const shownId = ref<string | null>(null);
watch(src, () => {
  failed.value = false;
  shownId.value = null;
});
</script>

<template>
  <button
    v-if="src && !failed"
    v-bind="$attrs"
    type="button"
    data-scenario-cover
    class="block w-full cursor-zoom-in overflow-hidden rounded-md border border-default p-0 focus-visible:outline-2 focus-visible:outline-primary"
    title="View the whole picture"
    :aria-label="`View the cover of ${label}`"
    @click="shownId = src"
  >
    <img :src="src" alt="" class="block h-32 w-full bg-elevated object-cover" @error="failed = true" />
  </button>
  <GalleryViewer v-if="shownId" v-model:shown-id="shownId" :pictures="[{ id: src, src, label, note: '' }]" />
</template>
