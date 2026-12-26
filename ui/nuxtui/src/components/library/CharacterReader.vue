<script setup lang="ts">
// A character of a universe to read, not to change: what it sends to the model,
// when, and how large that is. The same body serves a dialog and a window of its
// own.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ListPane from '@/components/container/ListPane.vue';
import { useCollectionsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';
import { characterTexts, namedSheet } from './character-reading';
import type { CharacterText } from './character-reading';
import ContentSize from './editors/ContentSize.vue';
import { CHARACTER_SIZE_HELP, CHARACTER_SIZE_WHEN, sheetSizeParts } from './editors/content-size';
import ReadingRow from './ReadingRow.vue';

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const character = computed(() =>
  collections.universes
    .find((card) => card.id === props.context?.entityId)
    ?.data?.characters?.find((item) => item.key === props.context?.extra?.character),
);
const sheet = computed(() =>
  character.value ? namedSheet(character.value.data, character.value.name) : null,
);
const texts = computed(() =>
  character.value && sheet.value ? characterTexts(sheet.value, character.value.name) : [],
);

const loading = ref(true);
const error = ref('');
async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  await collections.ensureLoaded('universes');
  if (!character.value) {
    error.value = collections.errors.universes?.message ?? 'This character no longer exists.';
  }
  loading.value = false;
}
onMounted(() => void load());

/** The description is what most come to read. */
const open = ref<ReadonlySet<string>>(new Set(['description']));
function setOpen(key: string, on: boolean): void {
  const next = new Set(open.value);
  if (on) next.add(key);
  else next.delete(key);
  open.value = next;
}
function asText(item: unknown): CharacterText {
  return item as CharacterText;
}
</script>

<template>
  <ListPane
    data-character-reader
    :title="character?.name ?? 'Character'"
    full-width
    :rows="texts.length > 0 ? texts : undefined"
    :row-key="(item: unknown) => asText(item).key"
    :row-height="44"
  >
    <template v-if="sheet" #search>
      <ContentSize
        :parts="sheetSizeParts(sheet)"
        :when="CHARACTER_SIZE_WHEN"
        :help="CHARACTER_SIZE_HELP"
        reading
      />
    </template>
    <template v-if="error" #filters>
      <UAlert color="error" variant="subtle" title="Character unavailable" :description="error" role="alert">
        <template #actions>
          <UButton
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            :loading="loading"
            @click="load"
          />
        </template>
      </UAlert>
    </template>
    <template #rows>
      <p v-if="!error" class="m-0 p-2 text-sm text-muted" role="status">
        {{ loading ? 'Loading the character...' : 'This character sends no text.' }}
      </p>
    </template>
    <template #row="{ item }">
      <ReadingRow
        :data-character-reader-text="asText(item).key"
        :name="asText(item).name"
        :text="asText(item).text"
        :labels="asText(item).labels"
        :keywords="asText(item).keywords"
        :off="asText(item).off"
        :open="open.has(asText(item).key)"
        @update:open="setOpen(asText(item).key, $event)"
      />
    </template>
  </ListPane>
</template>
