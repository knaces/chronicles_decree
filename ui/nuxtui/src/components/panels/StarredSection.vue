<script setup lang="ts">
// `chat.lore` Starred: every starred lorebook entry of this chat, those about a
// character under their name. The star is quick access only: an entry keeps its
// settings with and without it. "Add note" makes a starred entry in the chat's
// lorebook with the defaults of a note: every turn, at the end of the prompt and
// outside the lore budget.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import StarredFoldAll from './StarredFoldAll.vue';
import StarredList from './StarredList.vue';
import { useChatSwitches } from '@/composables/chat-switches';
import { CHAT_SOURCE } from '@/composables/lore-rows';
import { useStarredNotes } from '@/composables/starred-notes';
import { icons } from '@/design/icons';

const lorebookOff = useChatSwitches('toggles.lorebook');
const notes = useStarredNotes();
const { items, groups, add } = notes;
const ownOff = computed(
  () =>
    lorebookOff.switches()[CHAT_SOURCE] === false &&
    items.value.some(({ note }) => note.book_scope === 'chat' || note.entry_id === ''),
);
</script>

<template>
  <section data-starred-section class="flex min-w-0 flex-col gap-2" aria-labelledby="lore-starred-heading">
    <div class="flex min-h-7 flex-wrap items-center gap-1.5">
      <h2 id="lore-starred-heading" class="m-0 text-sm font-semibold text-highlighted">Starred</h2>
      <FieldHelp
        guide="lorebooks"
        label="Starred"
        text="Lorebook entries with a star, here for quick access, in the order the AI reads them. Add note makes a new one that the AI reads on every turn, outside the lore budget; Advanced changes that. A star changes nothing about an entry: take it away and the entry stays in the lorebook."
      />
      <div class="ms-auto flex items-center gap-1">
        <StarredFoldAll :notes="notes" />
      </div>
    </div>

    <p v-if="ownOff" data-starred-off class="m-0 text-xs text-warning">
      The lorebook of this chat is off, so its starred entries are not sent to the AI.
    </p>
    <section
      v-for="group in groups"
      :key="group.character?.id ?? ''"
      :data-starred-group="group.character?.id ?? ''"
      :aria-label="group.character ? `Notes about ${group.character.name}` : 'Notes of this chat'"
      class="flex min-w-0 flex-col gap-1.5 border-t border-default pt-2"
    >
      <div class="flex min-w-0 items-center gap-2">
        <h3 class="m-0 min-w-0 flex-1 text-sm font-medium text-default wrap-anywhere">
          {{ group.character?.name ?? 'This chat' }}
          <span v-if="group.character?.away" class="text-xs font-normal text-warning">not in the party</span>
        </h3>
        <UButton
          v-if="!group.character?.away"
          :data-starred-create-open="group.character?.id ?? ''"
          :icon="icons.plus"
          label="Add note"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target shrink-0"
          :title="group.character ? `A note about ${group.character.name}, kept in this chat` : 'A note the AI reads on every turn'"
          @click="add(group.character?.id ?? '')"
        />
      </div>
      <p v-if="!group.character && group.items.length === 0" data-starred-empty class="m-0 text-sm text-muted">
        Nothing yet. Add a note for what the AI must not forget, or star an entry of a lorebook.
      </p>
      <StarredList v-if="group.items.length > 0" :items="group.items" :notes="notes" />
    </section>
  </section>
</template>
