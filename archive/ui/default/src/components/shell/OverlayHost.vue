<script setup lang="ts">
// Shell overlay host: mounts the global self-dialogs once (lightbox, media
// inspector, guided dialog) and renders flat overlay surfaces in an OpenVue
// Dialog bound to the ephemeral overlay state.
import { computed, defineAsyncComponent, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Dialog } from 'openvue';
import { closeOverlay, getSurface, overlayState } from '@/surfaces';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { useGuidedStore, useMediaStore } from '@/stores';

// Self-dialog surfaces are lazy and mounted only while their store flag is
// open; dialog state lives in the stores, so unmount on close is safe.
const Lightbox = defineAsyncComponent(() => import('@/components/surfaces/Lightbox.vue'));
const MediaInspector = defineAsyncComponent(
  () => import('@/components/surfaces/MediaInspector.vue'),
);
const GuidedDialog = defineAsyncComponent(() => import('@/components/surfaces/GuidedDialog.vue'));

const route = useRoute();
const media = useMediaStore();
const guided = useGuidedStore();

const overlay = computed(() => overlayState.value);
const definition = computed(() =>
  overlay.value ? getSurface(overlay.value.surfaceId) : undefined,
);
const title = computed(() =>
  definition.value ? definition.value.title(overlay.value?.context) : 'Surface',
);
const dialogVisible = computed(
  () => overlay.value !== null && definition.value !== undefined && definition.value.selfDialog !== true,
);

function onVisible(value: boolean): void {
  if (!value) closeOverlay();
}

// Route changes dismiss flat overlays (examples: open a chat from search).
watch(
  () => route.path,
  () => closeOverlay(),
);
</script>

<template>
  <Lightbox v-if="media.lightbox.open" />
  <MediaInspector v-if="media.inspector.open" />
  <GuidedDialog v-if="guided.open" />

  <Dialog
    :visible="dialogVisible"
    modal
    :header="title"
    :style="{ width: 'min(52rem, 94vw)' }"
    :breakpoints="{ '960px': '94vw' }"
    @update:visible="onVisible"
  >
    <div
      v-if="overlay"
      style="display: flex; flex-direction: column; height: 70vh; min-height: 12rem"
    >
      <SurfaceHost :surface-id="overlay.surfaceId" :context="overlay.context" />
    </div>
  </Dialog>
</template>
