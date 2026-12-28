<script setup lang="ts">
// A lorebook to read, not to change: one of the library or the one a universe
// carries. Search, what decides that an entry joins the prompt, its size, and
// its text when opened. The same body serves a dialog and a window of its own.
// With `switches` each entry can be on or off for one chat, by the server's
// `toggles.lore_entries`; the lorebook itself never changes.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ListPane from '@/components/container/ListPane.vue';
import ReadingRow from '@/components/library/ReadingRow.vue';
import LorebookSize from '@/components/panels/LorebookSize.vue';
import { withToggles } from '@/components/settings/chat-settings-helpers';
import {
  bookSizeLines,
  entryDescription,
  entryKeywords,
  ALWAYS_ACTIVE_LABEL,
  entryReadingLabels,
  entrySpecFlags,
  filterBookEntries,
} from '@/components/panels/lore-helpers';
import type { BookSize, EntryRecord, UniverseLoreEntry } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { entityDisplayName } from '@/shared/entities';
import {
  CHAT_CONNECTION_ROLE,
  useCollectionsStore,
  useLibraryStore,
  useSettingsStore,
  useTokenCountsStore,
} from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

type ReadEntry = EntryRecord | UniverseLoreEntry;

const props = withDefaults(
  defineProps<{
    context?: SurfaceContext;
    /** What the chat says itself, by entry; absent without a chat. */
    switches?: Record<string, boolean>;
    /** The chat leaves the whole lorebook out. */
    bookOff?: boolean;
    disabled?: boolean;
  }>(),
  { context: undefined, switches: undefined, bookOff: false, disabled: false },
);
const emit = defineEmits<{ 'update:switches': [next: Record<string, boolean>] }>();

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
const connection = computed(() => settings.connectionById(settings.chatConnectionFor(CHAT_CONNECTION_ROLE)));
const contextSize = computed(() => connection.value?.context_size);

const entries = computed<ReadEntry[]>(() => {
  const list: ReadEntry[] = ofUniverse.value
    ? (universe.value?.data?.lorebook ?? [])
    : library.entriesForBook(id.value);
  return [...list].sort((a, b) => a.position - b.position);
});
const search = ref('');
const shown = computed(() => filterBookEntries(entries.value, search.value));

/** The names of the entries for `toggles.lore_entries`, with what the lorebook says. */
function switchOf(entry: ReadEntry): { name: string; initial: boolean } {
  return {
    name: 'id' in entry ? `book:${entry.id}` : `card:${entry.key}`,
    initial: entrySpecFlags(entry).enabled,
  };
}
function isOn(entry: ReadEntry): boolean {
  const { name, initial } = switchOf(entry);
  return props.switches?.[name] ?? initial;
}
function set(list: readonly ReadEntry[], on: boolean): void {
  emit('update:switches', withToggles(props.switches, list.map(switchOf), on));
}
const onCount = computed(() => entries.value.filter(isOn).length);
/** Tokens of each text, for the size of what a chat has on; the server sizes whole lorebooks. */
const counts = useTokenCountsStore();
const tokens = ref<ReadonlyMap<string, number>>(new Map());
let counting = 0;
watch(
  [
    () => (props.switches ? entries.value.map(entryDescription) : []),
    () => [connection.value?.id, connection.value?.model, connection.value?.tokenizer].join('|'),
  ],
  async ([texts]) => {
    const turn = ++counting;
    try {
      const counted = await Promise.all(
        [...new Set(texts)].map(async (text): Promise<[string, number]> => [
          text,
          text.trim() ? (await counts.count(text, connection.value?.id ?? null)).count : 0,
        ]),
      );
      if (turn === counting) tokens.value = new Map(counted);
    } catch {
      if (turn === counting) tokens.value = new Map();
    }
  },
  { immediate: true },
);
function sizeOf(list: readonly ReadEntry[]): BookSize {
  const sum = (part: readonly ReadEntry[]) =>
    part.reduce((total, entry) => total + (tokens.value.get(entryDescription(entry)) ?? 0), 0);
  const always = list.filter((entry) => labels(entry).includes(ALWAYS_ACTIVE_LABEL));
  const ignoring = list.filter((entry) => entrySpecFlags(entry).ignoreBudget);
  return {
    entries: list.length,
    tokens: sum(list),
    always_entries: always.length,
    always_tokens: sum(always),
    ignore_budget_entries: ignoring.length,
    ignore_budget_tokens: sum(ignoring),
  };
}
/** For a chat, what it has on; the whole lorebook is in the tooltip. */
const chatSize = computed(() =>
  props.switches && entries.value.every((entry) => tokens.value.has(entryDescription(entry)))
    ? { on: sizeOf(entries.value.filter(isOn)), whole: `Whole lorebook: ${bookSizeLines(sizeOf(entries.value)).total}` }
    : undefined,
);

/** The switch says that an entry is off, so its labels say the rest. */
function labels(entry: ReadEntry): string[] {
  if (!props.switches) return entryReadingLabels(entry);
  return entryReadingLabels({ key: entry.key, spec: { ...(entry.spec as object), enabled: true } });
}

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
          placeholder="Search all entries"
          aria-label="Search entries"
          :ui="{ base: 'touch-target' }"
          class="w-full max-w-md"
        />
        <template v-if="size && size.entries > 0">
          <LorebookSize v-if="!props.switches" :size="size" :context-size="contextSize" />
          <LorebookSize v-else-if="chatSize" :size="chatSize.on" :context-size="contextSize" :title="chatSize.whole" />
        </template>
        <div v-if="props.switches && entries.length > 0" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <p data-lorebook-reader-chat class="m-0 min-w-0 flex-1 basis-56 text-xs text-muted">
            <span class="font-medium text-default">{{ onCount }} of {{ entries.length }} on in this chat.</span>
            The switches count for this chat only; the lorebook stays as it is.
            <span v-if="props.bookOff" class="text-warning">The whole lorebook is off for this chat, so none of them is used.</span>
          </p>
          <div class="flex shrink-0 gap-1">
            <UButton
              v-for="on in [true, false]"
              :key="String(on)"
              :data-lorebook-reader-all="on ? 'on' : 'off'"
              :label="`${search.trim() ? 'Found' : 'All'} ${on ? 'on' : 'off'}`"
              :title="`Switch ${search.trim() ? 'the entries found' : 'all entries'} ${on ? 'on' : 'off'} for this chat`"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :disabled="props.disabled || shown.every((entry) => isOn(entry) === on)"
              @click="set(shown, on)"
            />
          </div>
        </div>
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
        :labels="labels(asEntry(item))"
        :keywords="entryKeywords(asEntry(item))"
        :off="!isOn(asEntry(item))"
        :switchable="props.switches !== undefined"
        :disabled="props.disabled"
        @switch="set([asEntry(item)], $event)"
        :open="open.has(entryKey(item))"
        @update:open="toggle(asEntry(item))"
      />
    </template>
  </ListPane>
</template>
