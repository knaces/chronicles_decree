<script setup lang="ts">
// The pictures a stored value names. They fill the width they are given, so a
// wider panel or window shows them larger; a press opens one at full size. A
// name that no gallery has shows as text.
import { computed, ref } from 'vue';
import GalleryViewer from '@/components/library/GalleryViewer.vue';
import type { StatePicture } from '@/components/context/state-view';
import { useChatStore } from '@/stores';

const props = defineProps<{
  items: readonly StatePicture[];
  /** `large` is what a layout is about, `medium` a field of a card, `small` one of several, `thumb` a table cell. */
  size: 'large' | 'medium' | 'small' | 'thumb';
}>();

const chat = useChatStore();
const SIZES = {
  large: 'max-h-[min(24rem,60vh)] max-w-full',
  medium: 'max-h-56 max-w-full',
  small: 'aspect-square w-full object-cover',
  thumb: 'size-12 object-cover',
} as const;
const LISTS = {
  large: 'flex flex-col gap-2',
  medium: 'flex flex-col gap-2',
  small: 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,5rem),1fr))] gap-2',
  thumb: 'flex flex-wrap gap-1',
} as const;

const shown = computed(() =>
  props.items.map((item, index) => ({
    id: String(index),
    label: item.name,
    note: '',
    src: item.picture ? chat.expressionUrl(item.picture.entity_kind, item.picture.entity_id, item.picture.media_id) : '',
  })),
);
const found = computed(() => shown.value.filter((item) => item.src));
const failed = ref<string[]>([]);
const viewed = ref<string | null>(null);
</script>

<template>
  <span class="min-w-0" :class="LISTS[size]" data-state-pictures>
    <template v-for="item in shown" :key="item.id">
      <button
        v-if="item.src && !failed.includes(item.src)"
        type="button"
        class="min-w-0 max-w-full cursor-zoom-in rounded-md p-0 focus-visible:outline-2 focus-visible:outline-primary"
        :class="size === 'large' || size === 'medium' ? 'mx-auto' : ''"
        :title="item.label"
        :aria-label="`View ${item.label} at full size`"
        data-state-picture
        @click="viewed = item.id"
      >
        <img :src="item.src" :alt="item.label" loading="lazy" class="block rounded-md bg-elevated" :class="SIZES[size]" @error="failed.push(item.src)" />
      </button>
      <span v-else class="min-w-0 break-words text-meta text-muted" data-state-picture-missing>{{ item.label }}</span>
    </template>
    <GalleryViewer v-if="viewed !== null" v-model:shown-id="viewed" :pictures="found" />
  </span>
</template>
