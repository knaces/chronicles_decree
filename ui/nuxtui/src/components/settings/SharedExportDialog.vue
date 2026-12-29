<script setup lang="ts">
// Settings > Shared: put one library entry or connection into the open folder.
// When the folder already has a file for it, a second press replaces that file.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FormField from '@/components/container/FormField.vue';
import { creatorsNotes, entityDisplayName, PICKER_FIELDS } from '@/shared/entities';
import { useCollectionsStore, useSettingsStore, useSharedStore } from '@/stores';
import type { CollectionKind, SharedScope } from '@/stores';

const props = defineProps<{ open: boolean; scope: SharedScope; mayReplace: boolean }>();
const emit = defineEmits<{ 'update:open': [open: boolean] }>();

const shared = useSharedStore();
const collections = useCollectionsStore();
const settings = useSettingsStore();

type ExportKind = 'universe' | 'character' | 'lorebook' | 'promptbook' | 'quick_reply' | 'connection';
const EXPORT_KINDS: Array<{ label: string; value: ExportKind; collection?: CollectionKind }> = [
  { label: 'Universe', value: 'universe', collection: 'universes' },
  { label: 'Character', value: 'character', collection: 'characters' },
  { label: 'Lorebook', value: 'lorebook', collection: 'lorebooks' },
  { label: 'Promptbook entry', value: 'promptbook', collection: 'promptbook' },
  { label: 'Quick reply', value: 'quick_reply', collection: 'quickReplies' },
  { label: 'Connection', value: 'connection' },
];
const FORMATS = [
  { label: 'JSON', value: 'json' },
  { label: 'Archive with images', value: 'archive' },
];
const kind = ref<ExportKind>('universe');
const id = ref<string | undefined>(undefined);
const format = ref<'json' | 'archive'>('json');
const exists = ref(false);
const archivable = computed(() => kind.value === 'universe' || kind.value === 'character');
const collection = computed(() => EXPORT_KINDS.find((item) => item.value === kind.value)?.collection);

const items = computed(() => {
  const from = collection.value;
  const list =
    from === undefined
      ? settings.connections
      : from === 'promptbook'
        ? collections.promptbookEntries
        : collections[from];
  return (list ?? []).map((item) => ({ label: entityDisplayName(item) || item.id, value: item.id, description: creatorsNotes(item) }));
});

watch(kind, () => {
  id.value = undefined;
  if (!archivable.value) format.value = 'json';
});
watch(
  [() => props.open, collection],
  ([open, from]) => {
    if (!open) return;
    if (from) void collections.ensureLoaded(from);
    else void settings.ensureLoaded();
  },
  { immediate: true },
);
watch([() => props.open, () => props.scope, kind, id, format], () => {
  exists.value = false;
});

async function submit(): Promise<void> {
  if (!id.value) return;
  const result = await shared.exportEntity(props.scope, {
    kind: kind.value,
    id: id.value,
    format: format.value,
    overwrite: exists.value && props.mayReplace,
  });
  exists.value = result === 'exists';
  if (result === 'done') emit('update:open', false);
}
</script>

<template>
  <DialogContainer
    :open="props.open"
    title="Add from the library"
    :dismissible="!shared.writing"
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <div data-shared-export-form class="flex min-w-0 flex-col gap-3 p-3">
        <FormField label="Kind">
          <USelect v-model="kind" data-shared-export-kind :items="EXPORT_KINDS" class="touch-target w-full" />
        </FormField>
        <FormField label="Which one">
          <USelectMenu
            :filter-fields="PICKER_FIELDS"
            v-model="id"
            data-shared-export-item
            value-key="value"
            :items="items"
            placeholder="Choose one"
            class="touch-target w-full"
          >
            <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          </USelectMenu>
        </FormField>
        <FormField v-if="archivable" label="Format" help="JSON can be read and edited. An archive also holds the pictures.">
          <USelect v-model="format" data-shared-export-format :items="FORMATS" class="touch-target w-full" />
        </FormField>
        <UAlert
          v-if="exists"
          data-shared-export-exists
          color="warning"
          variant="subtle"
          title="The folder already has a file for this."
          :description="props.mayReplace ? 'Replace puts the new one in its place.' : 'Only an administrator can replace a file in the public folder.'"
          role="alert"
        />
        <UAlert
          v-else-if="shared.writeError"
          color="error"
          variant="subtle"
          :title="shared.writeError.message"
          role="alert"
        />
      </div>
    </template>
    <template #footer="{ close }">
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton label="Cancel" color="neutral" variant="ghost" class="touch-target" :disabled="shared.writing" @click="close" />
        <UButton
          data-shared-export
          :label="exists && props.mayReplace ? 'Replace' : 'Add to folder'"
          class="touch-target"
          :loading="shared.writing"
          :disabled="!id || shared.writing || (exists && !props.mayReplace)"
          @click="submit"
        />
      </div>
    </template>
  </DialogContainer>
</template>
