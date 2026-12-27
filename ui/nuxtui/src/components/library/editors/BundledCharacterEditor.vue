<script setup lang="ts">
// One character bundled with a universe: the fields of the character editor
// over an item of the universe draft, and its pictures once the universe is saved.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import EntityGallery from '@/components/library/EntityGallery.vue';
import type { Character } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { bundledCharacterMediaId } from '@/shared/universe-characters';
import CharacterBehavior from './CharacterBehavior.vue';
import CharacterIdentityFields from './CharacterIdentityFields.vue';
import CharacterSheetFields from './CharacterSheetFields.vue';
import { bundledCharacterDraft, bundledCharacterFromDraft, characterPictureCard } from './editor-helpers';
import type { CharacterDraftValue } from './editor-helpers';

const props = withDefaults(
  defineProps<{
    character: Character;
    universeId: string;
    /** The stored universe has this character, so it can hold pictures. */
    saved: boolean;
    nameError?: string;
  }>(),
  { nameError: '' },
);
const emit = defineEmits<{ update: [mutator: (prev: Character) => Character] }>();

const value = computed(() => bundledCharacterDraft(props.character));
const picturesOpen = ref(false);

function update(mutator: (prev: CharacterDraftValue) => CharacterDraftValue): void {
  emit('update', (prev) => bundledCharacterFromDraft(prev.key, mutator(bundledCharacterDraft(prev))));
}
</script>

<template>
  <div class="@container flex min-w-0 flex-col gap-4" :data-bundled-character="props.character.key">
    <CharacterIdentityFields :value="value" :name-error="props.nameError" @update="update" />
    <CharacterSheetFields :value="value" :list-key="`character-${props.character.key}`" @update="update" />
    <CharacterBehavior :value="value" :card="{ universe_id: props.saved ? props.universeId : '', character: true }" @update="update" />
    <p v-if="!props.saved" data-bundled-character-unsaved class="m-0 text-xs text-muted">
      Save the universe to add pictures of this character.
    </p>
    <template v-else>
      <UButton
        data-bundled-character-pictures
        :label="picturesOpen ? 'Hide pictures' : 'Pictures'"
        :icon="picturesOpen ? icons.chevronDown : icons.chevronRight"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target self-start"
        :aria-expanded="picturesOpen"
        @click="picturesOpen = !picturesOpen"
      />
      <EntityGallery
        v-if="picturesOpen"
        entity-kind="universe"
        :entity-id="bundledCharacterMediaId(props.universeId, props.character.key)"
        :entity-label="value.name"
        :card="() => characterPictureCard(value)"
      />
    </template>
  </div>
</template>
