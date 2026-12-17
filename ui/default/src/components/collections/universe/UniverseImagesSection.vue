<script setup lang="ts">
import { computed } from 'vue';
import { useCollectionsStore } from '@/stores';
import EntityGallery from '../EntityGallery.vue';

// Universe Images section: entity gallery (upload, tags/note, delete) over the
// saved universe. Card data has no image_style field; scenario image_style is
// edited on each scenario and profile image defaults stay the fallback.

const collections = useCollectionsStore();

const value = computed<Record<string, unknown>>(
  () => collections.workspace('universes').draft?.value ?? {},
);
const entityId = computed(() =>
  typeof value.value.id === 'string' && value.value.id.length > 0 ? value.value.id : null,
);
</script>

<template>
  <div class="u-col u-gap-3">
    <p class="u-muted" style="margin: 0; font-size: 0.85rem">
      Gallery assets attach to the saved universe. Scenario image styles are edited per scenario
      in General; profile image defaults stay the fallback.
    </p>
    <EntityGallery kind="universes" :entity-id="entityId" />
  </div>
</template>
