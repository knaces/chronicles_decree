<script setup lang="ts">
// The starred entries about one party member, on their card: the same entries as
// under their name in the Lore panel. "Add note" makes one in the chat's lorebook.
import { ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormSection from '@/components/container/FormSection.vue';
import StarredFoldAll from './StarredFoldAll.vue';
import StarredList from './StarredList.vue';
import { useStarredNotes } from '@/composables/starred-notes';
import { icons } from '@/design/icons';

const props = defineProps<{ characterId: string; name: string }>();

const notes = useStarredNotes(() => props.characterId);
const { items } = notes;
const section = ref<InstanceType<typeof FormSection> | null>(null);

function add(): void {
  section.value?.show();
  // The new note takes the cursor, which a section that is still closed refuses.
  requestAnimationFrame(() => notes.add());
}
defineExpose({ add });
</script>

<template>
  <!-- The form around the party neither gets Enter from here nor its save. -->
  <form data-member-notes @submit.prevent.stop>
    <FormSection
      ref="section"
      title="Starred"
      row
      closed
      :summary="items.map(({ row, note }) => row?.key || note.title).filter(Boolean).join(', ') || 'None'"
      body-class="flex min-w-0 flex-col gap-2"
    >
      <template #actions>
        <StarredFoldAll :notes="notes" />
        <UButton
          data-member-add-note
          :icon="icons.plus"
          label="Add note"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target"
          :title="`A note about ${name} for this chat`"
          @click="add"
        />
      </template>
      <p v-if="items.length === 0" class="m-0 text-sm text-muted">
        Nothing yet. A note about {{ name }} stays in this chat, and rests while they are not in the party.
      </p>
      <StarredList v-else :items="items" :notes="notes" />
    </FormSection>
  </form>
</template>
