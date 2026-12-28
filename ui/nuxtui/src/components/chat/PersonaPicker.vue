<script setup lang="ts">
// Who the user plays in a new chat: personas first, then the other characters,
// or nobody. A new persona can be made on the spot and is picked right away.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import LibraryCreateDialog from '@/components/library/LibraryCreateDialog.vue';
import { libraryEntityId } from '@/components/library/library-helpers';
import type { LibraryEntity } from '@/components/library/library-helpers';
import {
  characterLabel,
  characterSelectItems,
  characterSelectValue,
  characterValueFromSelect,
} from '@/components/panels/party-helpers';
import { icons } from '@/design/icons';
import { creatorsNotes, PICKER_FIELDS } from '@/shared/entities';
import { useCollectionsStore } from '@/stores';

/** A heading, or a character to pick. */
type PersonaItem = { type?: 'label'; label: string; value?: string; description?: string };

const props = withDefaults(defineProps<{ loading?: boolean; disabled?: boolean }>(), {
  loading: false,
  disabled: false,
});
const persona = defineModel<string>({ required: true });

const collections = useCollectionsStore();
const createOpen = ref(false);

const groups = computed<PersonaItem[][]>(() => {
  const option = (sheet: (typeof collections.characters)[number]) => ({
    label: characterLabel(sheet),
    value: sheet.id,
    description: creatorsNotes(sheet),
  });
  const personas = collections.characters.filter((sheet) => sheet.persona === true).map(option);
  const others = collections.characters.filter((sheet) => sheet.persona !== true).map(option);
  const known = collections.characters.some((sheet) => sheet.id === persona.value);
  return [
    characterSelectItems([], 'None', known ? '' : persona.value),
    ...(personas.length > 0 ? [[{ type: 'label' as const, label: 'Personas' }, ...personas]] : []),
    ...(others.length > 0 ? [[{ type: 'label' as const, label: 'Characters' }, ...others]] : []),
  ];
});

function onCreated(entity: LibraryEntity): void {
  persona.value = libraryEntityId(entity);
}
</script>

<template>
  <div class="flex min-w-0 items-center gap-2">
    <USelectMenu
      :filter-fields="PICKER_FIELDS"
      data-new-chat-persona
      :model-value="characterSelectValue(persona)"
      :items="groups"
      value-key="value"
      :loading="props.loading"
      :disabled="props.disabled"
      class="min-w-0 flex-1"
      @update:model-value="persona = characterValueFromSelect($event)"
    >
      <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
    </USelectMenu>
    <UButton
      data-new-chat-persona-create
      type="button"
      label="New"
      title="Create a persona"
      aria-label="Create a persona"
      :icon="icons.plus"
      color="neutral"
      variant="outline"
      class="touch-target shrink-0"
      :disabled="props.disabled"
      @click="createOpen = true"
    />
  </div>
  <LibraryCreateDialog v-model:open="createOpen" kind="characters" persona @created="onCreated" />
</template>
