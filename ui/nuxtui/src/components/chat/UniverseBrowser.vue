<script setup lang="ts">
// The universes to start a chat with, as cards to search, sort and narrow down
// by tags and favorites. The search box has the focus: the arrow keys move the
// marked card and Enter picks it. Not on a touch screen, whose keyboard would cover the cards.
import { computed, ref, watch } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UToggle from '@nuxt/ui/components/Toggle.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import ListPane from '@/components/container/ListPane.vue';
import {
  LIBRARY_ADAPTERS,
  libraryListItems,
  tagsInUse,
} from '@/components/library/library-helpers';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import TagFilter from '@/components/library/TagFilter.vue';
import type { Card } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useAvatarsStore, useCollectionsStore, useRetiredTagGroups, useUiStateStore } from '@/stores';
import type { LibrarySort } from '@/stores';
import { recommendedFirst, styleTagsFirst } from '@/shared/chat-style';
import type { ChatStyle } from '@/shared/chat-style';
import { creatorsNotes } from '@/shared/entities';
import { countLabel } from './new-chat-helpers';

const CARD_WIDTH = 250;

const props = defineProps<{ selected: Card | null; chatType?: ChatStyle | undefined }>();
const emit = defineEmits<{ pick: [id: string]; keep: [] }>();

const adapter = LIBRARY_ADAPTERS.universes;
const avatars = useAvatarsStore();
const collections = useCollectionsStore();
const uiState = useUiStateStore();

const touch = useMediaQuery('(pointer: coarse)');
const search = ref('');
const tags = ref<string[]>([]);
useRetiredTagGroups([{ kind: 'universes', tags: () => tags.value, set: (left) => (tags.value = left) }]);
const favoritesOnly = ref(false);
const sort = ref<LibrarySort>('favorite');
const sortItems = [{ label: 'Favorites first', value: 'favorite' }, ...adapter.sortOptions];

const favorites = computed(() => collections.favoriteIds('universes'));
const shown = computed(() => {
  const cards = libraryListItems('universes', collections.universes, {
    search: search.value,
    tags: tags.value,
    tagMenu: uiState.prefs.tagMenu,
    filter: '',
    favoritesOnly: favoritesOnly.value,
    sort: sort.value,
    favorites: favorites.value,
  }) as Card[];
  // Only a party chat asks for something most universes were not written for.
  return props.chatType === 'party' ? recommendedFirst(cards, 'party') : cards;
});
const listKey = computed(() =>
  JSON.stringify([search.value, tags.value, favoritesOnly.value, sort.value, props.chatType]),
);

const allTags = computed(() => 
  styleTagsFirst(tagsInUse(collections.universes, uiState.prefs.tagMenu), ({ tag }) => tag),
);

const loading = computed(() => collections.loading.universes);
const error = computed(() => collections.errors.universes?.message ?? null);
const none = computed(() => collections.loaded.universes && collections.universes.length === 0);
const filtering = computed(
  () => search.value.trim() !== '' || tags.value.length > 0 || favoritesOnly.value,
);

const pane = ref<InstanceType<typeof ListPane> | null>(null);
/** Id of the card Enter picks. */
const markedId = ref(props.selected?.id ?? '');
const marked = computed(() =>
  Math.max(0, shown.value.findIndex((card) => card.id === markedId.value)),
);
watch(listKey, () => (markedId.value = ''));

function clearFilters(): void {
  search.value = '';
  tags.value = [];
  favoritesOnly.value = false;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    const card = shown.value[marked.value];
    if (card) emit('pick', card.id);
    return;
  }
  const perLine = pane.value?.columns ?? 1;
  // Left and right belong to the text while there is some.
  const sideways = search.value === '' ? { ArrowLeft: -1, ArrowRight: 1 } : {};
  const step = ({ ArrowUp: -perLine, ArrowDown: perLine, ...sideways } as Record<string, number>)[event.key];
  if (step === undefined) return;
  event.preventDefault();
  const card = shown.value[marked.value + step];
  if (!card) return;
  markedId.value = card.id;
  void pane.value?.reveal(card.id);
}

function asCard(item: unknown): Card {
  return item as Card;
}
function cardKey(item: unknown): string {
  return asCard(item).id;
}
function isFavorite(card: Card): boolean {
  return favorites.value.has(card.id);
}
function favoriteLabel(card: Card): string {
  return `${isFavorite(card) ? 'Remove from' : 'Add to'} favorites: ${adapter.label(card)}`;
}
function contents(card: Card): string {
  return [
    countLabel(card.data?.scenarios?.length ?? 0, 'scenario'),
    countLabel(card.data?.characters?.length ?? 0, 'character'),
  ]
    .filter(Boolean)
    .join(', ');
}
</script>

<template>
  <ListPane
    ref="pane"
    data-universe-browser
    class="h-[min(34rem,68dvh)]! max-md:h-[78dvh]! overflow-hidden rounded-md border"
    title="Choose a universe"
    full-width
    frameless
    :rows="shown.length > 0 ? shown : undefined"
    :row-key="cardKey"
    :row-height="64"
    :column-width="CARD_WIDTH"
    :scroll-reset-key="listKey"
  >
    <template #actions>
      <span data-universe-count class="text-meta text-muted">
        {{ filtering ? `${shown.length} of ${collections.universes.length}` : adapter.countText(shown.length) }}
      </span>
      <UButton
        v-if="selected"
        data-universe-keep
        label="Keep current"
        :title="`Go on with ${adapter.label(selected)}`"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="emit('keep')"
      />
    </template>
    <template #search>
      <div class="flex min-w-0 flex-col gap-2">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <UInput
            v-model="search"
            data-universe-search
            type="search"
            :autofocus="!touch"
            :icon="icons.search"
            placeholder="Search"
            title="Searches name, tag and scenario"
            aria-label="Search universes"
            :aria-activedescendant="shown[marked] ? `universe-card-${shown[marked]!.id}` : undefined"
            :ui="{ base: 'touch-target' }"
            class="min-w-0 flex-1 basis-48"
            @keydown="onKeydown"
          />
          <UToggle
            v-model="favoritesOnly"
            data-universe-favorites
            :icon="icons.star"
            label="Favorites"
            title="Show only favorites"
            variant="outline"
            active-color="warning"
            class="touch-target"
            :ui="{ label: 'max-md:sr-only' }"
          />
          <USelect
            v-model="sort"
            data-universe-sort
            :items="sortItems"
            aria-label="Sort by"
            title="Sort the universes"
            class="touch-target min-w-0 max-w-48 flex-1 basis-32"
          />
          <TagFilter v-model="tags" :tags="allTags" />
        </div>
      </div>
    </template>
    <template v-if="error" #filters>
      <UAlert color="error" variant="subtle" title="Universes unavailable" :description="error" role="alert">
        <template #actions>
          <UButton
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            :loading="loading"
            @click="collections.refresh('universes')"
          />
        </template>
      </UAlert>
    </template>
    <template #rows>
      <div v-if="loading && collections.universes.length === 0" aria-busy="true" class="flex flex-col gap-2">
        <span class="sr-only">Loading universes...</span>
        <USkeleton v-for="n in 3" :key="n" class="h-16 w-full" />
      </div>
      <UAlert v-else-if="none" color="info" variant="subtle" title="No universes yet.">
        <template #description>
          <ULink to="/library/universes" :active="true" class="underline">Create a universe</ULink>
        </template>
      </UAlert>
      <div v-else-if="filtering" data-universe-no-match class="flex flex-col items-start gap-2 p-1">
        <p class="m-0 text-sm text-muted">No universe matches.</p>
        <UButton
          label="Clear search and filters"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="clearFilters"
        />
      </div>
    </template>
    <template #row="{ item, index }">
      <article
        :data-universe-card="asCard(item).id"
        :data-marked="index === marked ? '' : undefined"
        class="relative flex min-w-0 flex-col gap-1 rounded-lg border p-2.5 transition-colors hover:bg-accented/75"
        :class="[
          index === marked ? 'border-primary' : 'border-default',
          asCard(item).id === selected?.id ? 'bg-primary/10' : 'bg-default',
        ]"
      >
        <div class="flex min-w-0 items-start gap-2">
          <EntityAvatar
            :src="avatars.urlFor('universe', asCard(item).id)"
            :name="adapter.label(asCard(item))"
            class="size-11"
          />
          <!-- The whole card picks the universe; the star stays above it. -->
          <button
            :id="`universe-card-${asCard(item).id}`"
            type="button"
            :title="creatorsNotes(asCard(item)) || undefined"
            class="min-w-0 flex-1 cursor-pointer text-left after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-primary"
            @click="emit('pick', asCard(item).id)"
          >
            <span class="block text-sm font-semibold wrap-anywhere text-highlighted">{{ adapter.label(asCard(item)) }}</span>
            <span class="block text-xs text-muted">{{ contents(asCard(item)) || 'No scenarios' }}</span>
          </button>
          <UButton
            :data-universe-favorite="asCard(item).id"
            :icon="icons.star"
            :color="isFavorite(asCard(item)) ? 'warning' : 'neutral'"
            :variant="isFavorite(asCard(item)) ? 'soft' : 'ghost'"
            size="xs"
            square
            class="touch-target touch-square relative z-10 -me-1 -mt-1 justify-center"
            :aria-pressed="isFavorite(asCard(item))"
            :aria-label="favoriteLabel(asCard(item))"
            :title="favoriteLabel(asCard(item))"
            @click="collections.setFavorite('universes', asCard(item).id, !isFavorite(asCard(item)))"
          />
        </div>
        <CreatorsNotes class="text-xs text-muted" :text="creatorsNotes(asCard(item))" />
        <!-- One line on a phone. -->
        <p v-if="asCard(item).tags?.length" class="m-0 truncate text-xs text-muted md:hidden">{{ asCard(item).tags!.join(', ') }}</p>
        <div v-if="asCard(item).tags?.length" class="flex min-w-0 flex-wrap gap-1 max-md:hidden">
          <UBadge
            v-for="tag in asCard(item).tags"
            :key="tag"
            :label="tag"
            color="neutral"
            variant="subtle"
            size="sm"
            class="max-w-full"
          />
        </div>
      </article>
    </template>
  </ListPane>
</template>
