<script setup lang="ts">
// `chat.card` panel body: the universe card and scenario this chat plays, to
// read while playing. It is edited in the library; what the chat can switch is
// in the Prompts, Lore and Party panels.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useOpenInApp } from '@/app/open-in-app';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import ChatLoreReader from './ChatLoreReader.vue';
import type { ToRead } from '@/components/library/ReaderDialog.vue';
import ScenarioCover from '@/components/media/ScenarioCover.vue';
import ReadingRow from '@/components/library/ReadingRow.vue';
import { universeCharacterItems } from '@/components/library/universe-character-items';
import { useChatCard } from '@/composables/chat-card';
import { icons } from '@/design/icons';
import { useChatStore, useCollectionsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const collections = useCollectionsStore();
const openInApp = useOpenInApp();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? '');
const { universeId, scenario, card, cardName, scenarioName } = useChatCard(() => chatId.value);

watch(
  universeId,
  (id) => {
    if (id) void collections.ensureLoaded('universes');
  },
  { immediate: true },
);

const scene = computed(() => card.value?.data?.scenarios?.find((entry) => entry.name === scenario.value));
const texts = computed(() =>
  [
    { name: 'Note of the card', text: card.value?.data?.note ?? '' },
    { name: 'Scenario', text: scene.value?.instruction ?? '' },
    { name: 'Scenario, after the messages', text: scene.value?.post_instruction ?? '' },
    { name: 'Example', text: card.value?.data?.example ?? '' },
  ].filter(({ text }) => text.trim() !== ''),
);
const openTexts = ref<Record<string, boolean>>({});
const characters = computed(() => universeCharacterItems(card.value));
const entries = computed(() => card.value?.data?.lorebook?.length ?? 0);
const reading = ref<ToRead | null>(null);

function editCard(): void {
  void openInApp(`/library/universes/${encodeURIComponent(universeId.value)}`);
}
</script>

<template>
  <section data-card-panel aria-label="Card" class="flex min-w-0 flex-col gap-4 p-3">
    <PanelEmpty
      v-if="!universeId"
      :icon="icons.globe"
      title="No card"
      text="This chat was started without a universe card."
    />
    <USkeleton v-else-if="!card && collections.loading.universes" class="h-20 w-full" />
    <PanelEmpty
      v-else-if="!card"
      :icon="icons.globe"
      title="Card not found"
      text="The universe card of this chat is no longer in the library."
    />
    <template v-else>
      <div class="flex min-w-0 flex-wrap items-start gap-2">
        <div class="min-w-0 flex-1 basis-40">
          <h2 data-card-name class="m-0 text-sm font-semibold wrap-anywhere text-highlighted">{{ cardName }}</h2>
          <p v-if="scenarioName" data-card-scenario class="m-0 text-sm wrap-anywhere text-muted">{{ scenarioName }}</p>
        </div>
        <UButton
          :icon="icons.pencil"
          label="Edit card"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target"
          data-card-edit
          @click="editCard"
        />
      </div>

      <ScenarioCover :universe-id="universeId" :scenario="scenario" :label="scenarioName" />

      <div v-if="texts.length > 0" class="min-w-0">
        <ReadingRow
          v-for="entry in texts"
          :key="entry.name"
          :name="entry.name"
          :text="entry.text"
          :open="openTexts[entry.name] === true"
          @update:open="openTexts[entry.name] = $event"
        />
      </div>

      <section v-if="characters.length > 0" class="flex min-w-0 flex-col gap-1" aria-label="Characters of the card">
        <h3 class="m-0 text-sm font-semibold text-highlighted">Characters</h3>
        <ul class="m-0 flex min-w-0 list-none flex-col p-0">
          <li v-for="item in characters" :key="item.key" class="min-w-0">
            <UButton
              :icon="icons.user"
              color="neutral"
              variant="ghost"
              class="touch-target w-full justify-start text-left"
              :title="item.summary || item.name"
              :data-card-character="item.key"
              @click="reading = { kind: 'character', universeId, key: item.key }"
            >
              <span class="min-w-0 line-clamp-2 wrap-anywhere">{{ item.name }}</span>
            </UButton>
          </li>
        </ul>
      </section>

      <UButton
        v-if="entries > 0"
        :icon="icons.book"
        :label="`Read its lorebook (${entries === 1 ? '1 entry' : `${entries} entries`})`"
        color="neutral"
        variant="outline"
        size="sm"
        class="touch-target self-start"
        data-card-lorebook
        @click="reading = { kind: 'universe', id: universeId }"
      />
    </template>
    <ChatLoreReader v-model="reading" :chat-id="chatId" />
  </section>
</template>
