<script setup lang="ts">
// The round picture that tells who someone is at a glance, or their initials.
// Tall pictures show their top, where the face is. `openable` lets a click show
// the whole picture. The size comes from the caller's class.
import { ref, watch } from 'vue';
import GalleryViewer from '@/components/library/GalleryViewer.vue';
import { initials } from '@/shared/initials';

const props = defineProps<{ src: string; name: string; openable?: boolean }>();

const shownId = ref<string | null>(null);
const failed = ref(false);
watch(
  () => props.src,
  () => (failed.value = false),
);
const picture = 'size-full object-cover object-top';
</script>

<template>
  <span
    data-avatar
    class="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-accented text-xs font-semibold text-highlighted has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-primary"
  >
    <template v-if="props.src && !failed">
      <button
        v-if="props.openable"
        type="button"
        class="size-full cursor-zoom-in p-0 outline-none"
        :aria-label="`View the picture of ${props.name}`"
        :title="`View the picture of ${props.name}`"
        @click.stop="shownId = props.src"
      >
        <img :src="props.src" alt="" loading="lazy" :class="picture" @error="failed = true" />
      </button>
      <img v-else :src="props.src" alt="" loading="lazy" :class="picture" @error="failed = true" />
      <GalleryViewer
        v-if="shownId"
        v-model:shown-id="shownId"
        :pictures="[{ id: props.src, src: props.src, label: props.name, note: '' }]"
      />
    </template>
    <span v-else aria-hidden="true">{{ initials(props.name) }}</span>
  </span>
</template>
