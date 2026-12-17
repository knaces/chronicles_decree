<script setup lang="ts">
import type { SurfaceContext } from '@/surfaces';
import MediaLightbox from '../media/MediaLightbox.vue';

// Surface entry for the lightbox. The media lightbox owns its OpenVue Dialog
// bound to the media store, so mounting this surface globally (shell overlay
// host) or in a popout route renders the same store-driven lightbox.

defineProps<{ context?: SurfaceContext }>();
</script>

<template>
  <MediaLightbox :context="context" />
</template>
