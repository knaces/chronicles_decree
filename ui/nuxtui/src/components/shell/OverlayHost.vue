<script setup lang="ts">
// Shell overlay host: mounted once at app root (inside UApp, whose
// OverlayProvider renders the Nuxt UI useOverlay stack). Bridges the ephemeral
// flat overlay state and the session store's step-up prompt onto `useOverlay`.
//
// Instance model: every open (flat overlay or step-up) creates a fresh
// per-open overlay instance with `destroyOnClose: true` (unique vendor id). A
// close only closes that instance; OverlayProvider's after:leave unmount
// removes that exact instance from the stack, so a delayed after:leave from a
// previous close can never close or unmount a reopened overlay (the reopened
// overlay has its own instance). Flat overlay close events are scoped to the
// state object that opened the dialog (OverlaySurfaceDialog `openedState`), so
// a stale close never clears a newer overlay. Route changes (`route.fullPath`,
// including query-only navigation) dismiss flat overlays. StepUpDialog stays
// bound to session.stepUpOpen under the same per-open instance model.
import { onBeforeUnmount, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useOverlay } from '@nuxt/ui/composables/useOverlay';
import { useSessionStore } from '@/stores';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import OverlaySurfaceDialog from './OverlaySurfaceDialog.vue';
import StepUpDialog from './StepUpDialog.vue';

type OverlayStack = ReturnType<typeof useOverlay>;
type OverlayInstance = ReturnType<OverlayStack['create']>;

const route = useRoute();
const session = useSessionStore();
const stack = useOverlay();

let activeSurface: OverlayInstance | null = null;
let activeStepUp: OverlayInstance | null = null;

function closeInstance(instance: OverlayInstance | null): void {
  if (!instance) return;
  // A rapid close->reopen can let a previous instance's after:leave unmount it
  // before a queued watcher closes it; vendor close throws for removed ids.
  if (!stack.overlays.some((entry) => entry.id === instance.id)) return;
  instance.close();
}

watch(
  () => overlayState.value,
  (state) => {
    const previous = activeSurface;
    activeSurface = null;
    closeInstance(previous);
    if (!state) return;
    const instance = stack.create(OverlaySurfaceDialog, { destroyOnClose: true });
    activeSurface = instance;
    instance.open({
      surfaceId: state.surfaceId,
      context: state.context,
      openedState: state,
    });
  },
  { immediate: true },
);

watch(
  () => session.stepUpOpen,
  (open) => {
    const previous = activeStepUp;
    activeStepUp = null;
    closeInstance(previous);
    if (!open) return;
    const instance = stack.create(StepUpDialog, { destroyOnClose: true });
    activeStepUp = instance;
    instance.open();
  },
  { immediate: true },
);

watch(
  () => route.fullPath,
  () => closeOverlay(),
);

onBeforeUnmount(() => {
  const surface = activeSurface;
  const stepUp = activeStepUp;
  activeSurface = null;
  activeStepUp = null;
  closeInstance(surface);
  closeInstance(stepUp);
});
</script>

<template>
  <span hidden data-overlay-host />
</template>
