<script setup lang="ts">
// "From this universe" in the party panel: the characters bundled with the
// chat's universe. Adding one makes sure it is in the library and hands it to
// the panel, which adds it like any other character.
import { computed, ref, watch } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import { universeCharacterItems } from '@/components/library/universe-character-items';
import type { UniverseCharacterItem } from '@/components/library/universe-character-items';
import { icons } from '@/design/icons';
import { useCollectionsStore, useLibraryStore } from '@/stores';

const props = withDefaults(
  defineProps<{
    universeId: string;
    /** Names of the characters already in the party. */
    memberNames: readonly string[];
    disabled?: boolean;
  }>(),
  { disabled: false },
);
const emit = defineEmits<{ add: [characters: { id: string; display_name: string }[]] }>();

const collections = useCollectionsStore();
const library = useLibraryStore();

const card = computed(() => collections.universes.find((entry) => entry.id === props.universeId) ?? null);
watch(
  () => props.universeId,
  (id) => {
    if (id) void collections.ensureLoaded('universes');
  },
  { immediate: true },
);

const items = computed(() => universeCharacterItems(card.value));
const missing = computed(() => items.value.filter((item) => !props.memberNames.includes(item.name)));
const adding = ref('');
const error = ref('');

async function add(picked: UniverseCharacterItem[], busy: string): Promise<void> {
  if (adding.value) return;
  adding.value = busy;
  error.value = '';
  const universeId = props.universeId;
  try {
    const ids = await library.addUniverseCharacters(universeId, picked.map((item) => item.key));
    if (universeId !== props.universeId) return;
    // The library list catches up later, so the names come from the card.
    if (ids) emit('add', ids.map((id, index) => ({ id, display_name: picked[index]?.name ?? '' })));
    else error.value = library.error?.message ?? 'Unable to add the character.';
  } finally {
    adding.value = '';
  }
}
</script>

<template>
  <UCard
    v-if="items.length > 0"
    data-party-universe-characters
    :ui="{ body: 'flex min-w-0 flex-col gap-2 p-3 sm:p-3' }"
    class="min-w-0 border-dashed"
  >
    <div class="flex min-w-0 items-center gap-2">
      <span class="flex-1 text-sm font-medium text-highlighted">From this universe</span>
      <UButton
        v-if="missing.length > 1"
        data-party-universe-add-all
        label="Add all"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        :loading="adding === '*'"
        :disabled="props.disabled || adding !== ''"
        @click="add(missing, '*')"
      />
    </div>
    <p class="m-0 text-meta text-muted">Adding one also puts it in your library, unless it is already there.</p>
    <ul class="m-0 flex list-none flex-col gap-1 p-0">
      <li
        v-for="item in items"
        :key="item.key"
        :data-party-universe-character="item.key"
        class="flex min-w-0 items-center gap-2"
      >
        <span class="min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm" :title="item.summary || item.name">{{ item.name }}</span>
        <UBadge
          v-if="props.memberNames.includes(item.name)"
          label="In the party"
          size="sm"
          color="neutral"
          variant="subtle"
        />
        <UButton
          v-else
          :data-party-universe-add="item.key"
          :icon="icons.plus"
          label="Add"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          :aria-label="`Add ${item.name}`"
          :loading="adding === item.key"
          :disabled="props.disabled || adding !== ''"
          @click="add([item], item.key)"
        />
      </li>
    </ul>
    <p v-if="error" data-party-universe-error class="m-0 text-meta text-error" role="alert">{{ error }}</p>
  </UCard>
</template>
