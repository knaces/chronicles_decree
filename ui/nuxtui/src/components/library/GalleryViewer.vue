<script setup lang="ts">
// One card picture at full size, with the others of the gallery a step away.
import { computed, ref, watch } from 'vue';
import { useEventListener } from '@vueuse/core';
import DialogContainer from '@/components/container/DialogContainer.vue';
import VariantPager from '@/components/chat/VariantPager.vue';
import ZoomControls from '@/components/media/ZoomControls.vue';
import ZoomStage from '@/components/media/ZoomStage.vue';
import { isEditableTarget, isTopmostDialog, shortcutBlocked } from '@/app/hotkeys';

export interface GalleryPicture {
  id: string;
  src: string;
  label: string;
  note: string;
}

const props = defineProps<{ pictures: readonly GalleryPicture[] }>();
/** The picture shown; null is closed. */
const shownId = defineModel<string | null>('shownId', { required: true });

const root = ref<HTMLElement | null>(null);
const stage = ref<InstanceType<typeof ZoomStage> | null>(null);
const scale = ref(1);
const failed = ref(false);

const index = computed(() => props.pictures.findIndex((picture) => picture.id === shownId.value));
const picture = computed(() => props.pictures[index.value] ?? null);
watch(() => picture.value?.src, () => {
  failed.value = false;
});

function step(delta: -1 | 1): void {
  shownId.value = props.pictures[index.value + delta]?.id ?? shownId.value;
}

const KEYS: Record<string, () => void> = {
  ArrowLeft: () => step(-1),
  ArrowRight: () => step(1),
  '+': () => stage.value?.zoomIn(),
  '=': () => stage.value?.zoomIn(),
  '-': () => stage.value?.zoomOut(),
  '0': () => stage.value?.reset(),
};

useEventListener(window, 'keydown', (event) => {
  const action = KEYS[event.key];
  if (!action || !isTopmostDialog(root.value) || isEditableTarget(event.target)) return;
  if (shortcutBlocked(event, event.key)) return;
  event.preventDefault();
  action();
});
</script>

<template>
  <DialogContainer
    :open="picture !== null"
    title="Picture"
    informational
    fullscreen
    @update:open="shownId = null"
  >
    <template #body>
      <div v-if="picture" ref="root" data-gallery-viewer class="flex h-full min-h-0 min-w-0 flex-col gap-2 p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <VariantPager
            v-if="props.pictures.length > 1"
            :index="index"
            :total="props.pictures.length"
            noun="picture"
            @step="step"
          />
          <span class="flex-1" />
          <ZoomControls
            :scale="scale"
            @in="stage?.zoomIn()"
            @out="stage?.zoomOut()"
            @reset="stage?.reset()"
          />
        </div>
        <div class="min-h-0 flex-1 overflow-hidden rounded-md bg-elevated">
          <p v-if="failed" role="status" class="m-0 p-4 text-center text-sm text-muted">Image unavailable</p>
          <ZoomStage v-else ref="stage" v-model:scale="scale" :reset-key="picture.id">
            <img
              :key="picture.id"
              :src="picture.src"
              :alt="picture.label"
              draggable="false"
              data-gallery-viewer-img
              class="max-h-full max-w-full object-contain"
              @error="failed = true"
            />
          </ZoomStage>
        </div>
        <p v-if="picture.note" class="m-0 truncate text-meta text-muted">{{ picture.note }}</p>
      </div>
    </template>
  </DialogContainer>
</template>
