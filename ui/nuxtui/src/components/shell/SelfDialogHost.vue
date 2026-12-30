<script setup lang="ts">
// Root self-dialog host: mounts the store-bound dialog surfaces (media
// lightbox, media inspector, guided generation, problem report) and the openers-bound command
// palette once at app root beside OverlayHost. The lightbox renders before the
// inspector so the inspector is topmost in the Nuxt UI/Reka overlay stack (Esc
// closes only the topmost dialog); the palette mounts last while its ephemeral
// open flag is set (App closes it on route change / leaving the shell). Popout
// windows render the same surface bodies through the route host instead.
import { computed, defineAsyncComponent } from 'vue';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { commandPaletteOpen } from '@/surfaces/openers';
import type { SurfaceContext } from '@/surfaces/types';
import { guideDialogOpen } from '@/guide/state';
import ProblemReportDialog from '@/components/overlays/ProblemReportDialog.vue';
import { useGuidedStore, useMediaStore } from '@/stores';
import { useProblemReportStore } from '@/stores/problemReport';

const GuideDialog = defineAsyncComponent(() => import('@/components/guide/GuideDialog.vue'));

const media = useMediaStore();
const guided = useGuidedStore();
const report = useProblemReportStore();

const lightboxContext = computed<SurfaceContext | null>(() => {
  const target = media.lightbox;
  if (!target) return null;
  return {
    surfaceId: 'media.lightbox',
    chatId: target.chatId,
    extra: { image: target.imageId },
  };
});

const inspectorContext = computed<SurfaceContext | null>(() => {
  const target = media.inspector;
  if (!target) return null;
  return {
    surfaceId: 'media.inspector',
    chatId: target.chatId,
    extra: { image: target.imageId },
  };
});

const guidedContext = computed<SurfaceContext | null>(() => {
  if (!guided.open) return null;
  return { surfaceId: 'guided.dialog' };
});

const paletteContext = computed<SurfaceContext | null>(() => {
  if (!commandPaletteOpen.value) return null;
  return { surfaceId: 'app.command-palette' };
});
</script>

<template>
  <span hidden data-self-dialog-host>
    <SurfaceHost
      v-if="lightboxContext"
      surface-id="media.lightbox"
      :context="lightboxContext"
    />
    <SurfaceHost
      v-if="inspectorContext"
      surface-id="media.inspector"
      :context="inspectorContext"
    />
    <SurfaceHost
      v-if="guidedContext"
      surface-id="guided.dialog"
      :context="guidedContext"
    />
    <SurfaceHost
      v-if="paletteContext"
      surface-id="app.command-palette"
      :context="paletteContext"
    />
    <GuideDialog v-if="guideDialogOpen" />
    <ProblemReportDialog v-if="report.target" />
  </span>
</template>
