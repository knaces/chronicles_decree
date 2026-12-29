<script setup lang="ts">
// Open or fold every starred entry of a list at once.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import type { StarredNotes } from '@/composables/starred-notes';
import { icons } from '@/design/icons';

const props = defineProps<{ notes: StarredNotes }>();

const ids = computed(() => props.notes.items.value.map(({ note }) => note.id));
const anyFolded = computed(() => ids.value.some((id) => !props.notes.open.value.has(id)));
</script>

<template>
  <UButton
    v-if="ids.length > 1"
    data-starred-fold-all
    :icon="anyFolded ? icons.chevronsDown : icons.chevronsUp"
    size="xs"
    square
    color="neutral"
    variant="ghost"
    class="touch-target touch-square"
    :title="anyFolded ? 'Expand all' : 'Collapse all'"
    :aria-label="`${anyFolded ? 'Expand' : 'Collapse'} all starred entries`"
    @click="notes.setOpen(ids, anyFolded)"
  />
</template>
