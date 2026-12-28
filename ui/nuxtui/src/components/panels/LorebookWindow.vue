<script setup lang="ts">
// A lorebook in a window of its own. Opened from a chat it has that chat's
// switches; without one it is only to read.
import LorebookReader from '@/components/library/lorebook/LorebookReader.vue';
import { useLoreEntrySwitches } from '@/composables/lore-entry-switches';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();
const switches = useLoreEntrySwitches(
  () => props.context?.chatId ?? '',
  () => props.context?.entityKind === 'universe',
);
</script>

<template>
  <LorebookReader :context="props.context" v-bind="switches" />
</template>
