<script setup lang="ts">
// The sections inside open and close together (see SectionToggles) and are
// remembered under `id`. Renders nothing of its own.
import { provideSectionGroup } from './sections';

const props = defineProps<{ id: string }>();
provideSectionGroup(props.id);
</script>

<template>
  <slot />
</template>
