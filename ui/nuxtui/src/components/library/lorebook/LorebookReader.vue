<script setup lang="ts">
// A lorebook to read, not to change: one of the library or the one a universe
// carries. Search, what decides that an entry joins the prompt, its size, and
// its text when opened. The same body serves a dialog and a window of its own.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ListPane from '@/components/container/ListPane.vue';
import ReadingRow from '@/components/library/ReadingRow.vue';
import LorebookSize from '@/components/panels/LorebookSize.vue';
import {
  entryDescription,
  entryKeywords,
  entryReadingLabels,
  entrySpecFlags,
  filterBookEntries,
} from '@/components/panels/lore-helpers';
import type { EntryRecord, UniverseLoreEntry } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { entityDisplayName } from '@/shared/entities';
import { CHAT_CONNECTION_ROLE, useCollectionsStore, useLibraryStore, useSettingsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

type ReadEntry = EntryRecord | UniverseLoreEntry;

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const library = useLibraryStore();
const settings = useSettingsStore();

const id = computed(() => props.context?.entityId ?? '');
const ofUniverse = computed(() => props.context?.entityKind === 'universe');
const universe = computed(() =>
  ofUniverse.value ? collections.universes.find((card) => card.id === id.value) : undefined,
);
const book = computed(() =>
  ofUniverse.value ? undefined : collections.lorebooks.find((item) => item.id === id.value),
);
const owner = computed(() => universe.value ?? book.value);
const title = computed(() => {
  if (!owner.value) return 'Lorebook';
  const name = entityDisplayName(owner.value) || id.value;
  return ofUniverse.value ? `Lorebook of ${name}` : name;
});
const size = computed(() => universe.value?.lorebook_size ?? book.value?.size);
const contextSize = computed(
  () => settings.connectionById(settings.chatConnectionFor(CHAT_CONNECTION_ROLE))?.context_size,
);

const entries = computed<ReadEntry[]>(() => {
  const list: ReadEntry[] = ofUniverse.value
    ? (universe.value?.data?.lorebook ?? [])
    : library.entriesForBook(id.value);
  return [...list].sort((a, b) => a.position - b.position);
});
const search = ref('');
const shown = computed(() => filterBookEntries(entries.value, search.value));

const loading = ref(true);
const error = ref('');
async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  const kind = ofUniverse.value ? 'universes' : 'lorebooks';
  await collections.ensureLoaded(kind);
  if (!ofUniverse.value && !(await library.loadLorebookEntries(id.value))) {
    error.value = library.error?.message ?? 'The entries could not be loaded.';
    library.clearError();
  } else if (!owner.value) {
    error.value = collections.errors[kind]?.message ?? 'This lorebook no longer exists.';
  }
  loading.value = false;
}
onMounted(() => {
  void settings.ensureLoaded();
  void load();
});

const open = ref<ReadonlySet<string>>(new Set());
function toggle(entry: ReadEntry): void {
  const next = new Set(open.value);
  if (!next.delete(entryKey(entry))) next.add(entryKey(entry));
  open.value = next;
}

function asEntry(item: unknown): ReadEntry {
  return item as ReadEntry;
}
function entryKey(item: unknown): string {
  const entry = asEntry(item);
  return 'id' in entry ? String(entry.id) : entry.key;
}
</script>

<template>
  <ListPane
    data-lorebook-reader
    :title="title"
    full-width
    :rows="shown.length > 0 ? shown : undefined"
    :row-key="entryKey"
    :row-height="44"
    :scroll-reset-key="search"
  >
    <template #search>
      <div class="flex min-w-0 flex-col gap-2">
        <UInput
          v-model="search"
          data-lorebook-reader-search
          type="search"
          :icon="icons.search"
          placeholder="Search names, texts and keywords"
          aria-label="Search entries"
          :ui="{ base: 'touch-target' }"
          class="w-full max-w-md"
        />
        <LorebookSize v-if="size && size.entries > 0" :size="size" :context-size="contextSize" />
      </div>
    </template>
    <template v-if="error" #filters>
      <UAlert color="error" variant="subtle" title="Lorebook unavailable" :description="error" role="alert">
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
        {{ loading && entries.length === 0 ? 'Loading entries...' : entries.length === 0 ? 'This lorebook is empty.' : 'No entry matches.' }}
      </p>
    </template>
    <template #row="{ item }">
      <ReadingRow
        :data-lorebook-reader-entry="asEntry(item).key"
        :name="asEntry(item).key"
        :text="entryDescription(asEntry(item))"
        :labels="entryReadingLabels(asEntry(item))"
        :keywords="entryKeywords(asEntry(item))"
        :off="!entrySpecFlags(asEntry(item)).enabled"
        :open="open.has(entryKey(item))"
        @update:open="toggle(asEntry(item))"
      />
    </template>
  </ListPane>
</template>
