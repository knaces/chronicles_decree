<script setup lang="ts">
// Dialog shell for flat overlay surfaces rendered through Nuxt UI's useOverlay
// stack (OverlayProvider mounts the per-open instance at app root). Closing
// the dialog clears the ephemeral overlayState object this instance was opened
// from (stale close events never clear a newer overlay). Exposes a footer
// target inside DialogContainer outside the body scroll so surface flows can
// pin their action bar there via `useOverlayDialogFooter`; flow busy state
// disables close/dismiss while a request is in flight.
import { computed, ref } from 'vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { closeOverlay } from '@/surfaces/overlay';
import type { OverlayState } from '@/surfaces/overlay';
import { getSurface } from '@/surfaces/registry';
import type { SurfaceContext } from '@/surfaces/types';
import {
  provideOverlayDialogFooter,
  type OverlayDialogFooterController,
} from '@/composables/overlay-dialog-footer';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    surfaceId: string;
    context?: SurfaceContext;
    /** Overlay state object this dialog instance was opened from; close only that open. */
    openedState?: OverlayState;
  }>(),
  { open: false },
);

const emit = defineEmits<{ 'update:open': [open: boolean]; close: [] }>();

const definition = computed(() => getSurface(props.surfaceId));
const title = computed(() => definition.value?.title(props.context) ?? 'Surface');
// Registry-owned overlay frame variant: centered modal by default, full-height
// right side drawer for surfaces declaring `overlayVariant: 'slideover'`.
const mode = computed(() =>
  definition.value?.overlayVariant === 'slideover' ? 'slideover' : 'modal',
);

const dialog = ref<InstanceType<typeof DialogContainer> | null>(null);
const footer: OverlayDialogFooterController = provideOverlayDialogFooter(() =>
  dialog.value?.requestClose(),
);
const footerTarget = footer.target;
const busy = computed(() => footer.busy.value);

function onOpen(open: boolean): void {
  if (!open && busy.value) return;
  emit('update:open', open);
  if (!open) {
    closeOverlay(props.openedState);
    emit('close');
  }
}
</script>

<template>
  <DialogContainer
    ref="dialog"
    :mode="mode"
    :open="open"
    :title="title"
    :closable="!busy"
    :dismissible="!busy"
    :informational="definition?.informational"
    :wide="definition?.wide"
    :unsaved="footer.unsaved.value"
    @update:open="onOpen"
  >
    <template #body>
      <div class="flex min-h-0 min-w-0 flex-1 flex-col p-3">
        <SurfaceHost v-if="open" :surface-id="surfaceId" :context="context" />
      </div>
    </template>
    <template #footer>
      <div ref="footerTarget" data-overlay-dialog-footer />
    </template>
  </DialogContainer>
</template>
