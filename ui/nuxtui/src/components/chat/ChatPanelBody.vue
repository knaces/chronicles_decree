<script setup lang="ts">
// One logical surface instance, independent of the current visual panel slot.
import { watch } from 'vue';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';

const props = defineProps<{
  surfaceId: string;
  chatId: string;
  target: HTMLElement | null;
  footerTarget: HTMLElement | null;
  active: boolean;
}>();

const footer = provideOverlayDialogFooter();
watch(() => props.footerTarget, (target) => { footer.target.value = target; }, { immediate: true });
</script>

<template>
  <Teleport :to="target">
    <SurfaceHost
      v-show="active && target"
      :surface-id="surfaceId"
      :context="{ surfaceId, chatId }"
      :active="active && !!target"
      :inert="!active || !target ? true : undefined"
      :aria-hidden="!active || !target ? 'true' : undefined"
      flow
    />
  </Teleport>
</template>
