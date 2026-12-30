<script setup lang="ts">
// The two changes of a party member that are asked for first: another character,
// or another name in this chat. The menu of the member opens it.
import { computed, ref } from 'vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FormField from '@/components/container/FormField.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { PICKER_FIELDS } from '@/shared/entities';
import { renameText } from '@/shared/party-run';
import { useCollectionsStore } from '@/stores';
import { characterSelectItems } from './party-helpers';

const props = defineProps<{
  name: string;
  characterId: string;
  /** Resolves to what went wrong, or ''. */
  rename: (name: string, tell: boolean) => Promise<string>;
}>();
const emit = defineEmits<{ character: [id: string] }>();

const collections = useCollectionsStore();
const asked = ref<'character' | 'name' | null>(null);
const newName = ref('');
const newCharacter = ref('');
const tell = ref(true);
const busy = ref(false);
const error = ref('');

function open(what: 'character' | 'name'): void {
  newName.value = props.name;
  newCharacter.value = props.characterId;
  tell.value = true;
  error.value = '';
  asked.value = what;
}
defineExpose({ open });

const renaming = computed(() => asked.value === 'name');
const characters = computed(() => characterSelectItems(collections.characters, '', props.characterId).slice(1));
const wanted = computed(() => newName.value.trim());
const unchanged = computed(() =>
  renaming.value ? !wanted.value || wanted.value === props.name : !newCharacter.value || newCharacter.value === props.characterId,
);
const effect = computed(() => {
  if (!renaming.value) return 'The new character takes over this place in the party, with its triggers and settings. Earlier replies stay as they are.';
  if (!tell.value) return 'The name is corrected everywhere, in earlier replies too. The words of the messages stay as they are.';
  return `This line joins the story: "${renameText({ from: props.name, to: wanted.value || '...' })}" Earlier replies keep the old name. Deleting the line takes the new name back.`;
});

async function confirm(): Promise<void> {
  if (busy.value || unchanged.value) return;
  if (!renaming.value) {
    emit('character', newCharacter.value);
    asked.value = null;
    return;
  }
  busy.value = true;
  error.value = await props.rename(wanted.value, tell.value);
  busy.value = false;
  if (!error.value) asked.value = null;
}
</script>

<template>
  <ConfirmDialog
    :open="asked !== null"
    :title="renaming ? `Rename ${props.name} in this chat` : `Change the character of ${props.name}`"
    :confirm-label="renaming ? 'Rename' : 'Change'"
    :confirm-disabled="unchanged"
    :busy="busy"
    :error="error || null"
    @confirm="confirm"
    @cancel="asked = null"
  >
    <form data-member-change class="flex flex-col gap-3" @submit.prevent.stop="confirm">
      <template v-if="renaming">
        <FormField label="New name" name="member-new-name" help="Only in this chat. The character in the library keeps its name.">
          <UInput v-model="newName" data-member-new-name autofocus class="w-full" />
        </FormField>
        <UCheckbox v-model="tell" data-member-rename-tell label="Tell the AI about the change" />
      </template>
      <FormField v-else label="Character" name="member-new-character">
        <USelectMenu
          v-model="newCharacter"
          data-member-new-character
          value-key="value"
          :filter-fields="PICKER_FIELDS"
          :items="characters"
          :loading="collections.loading.characters && !collections.loaded.characters"
          class="w-full"
        >
          <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
        </USelectMenu>
      </FormField>
      <p data-member-change-effect class="m-0 text-sm text-muted">{{ effect }}</p>
    </form>
  </ConfirmDialog>
</template>
