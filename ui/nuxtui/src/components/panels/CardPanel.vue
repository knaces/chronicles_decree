<script setup lang="ts">
// `chat.card` panel body: the universe card and scenario this chat plays, to
// read while playing. It is edited in the library. Its instructions are at home
// in the Prompts panel and its lore in the Lorebooks dialog; here is one line to each.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { chatLorebooksPath } from '@/app/chat-route';
import { useOpenInApp } from '@/app/open-in-app';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import CardAbout from './CardAbout.vue';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import ReaderDialog from '@/components/library/ReaderDialog.vue';
import type { ToRead } from '@/components/library/ReaderDialog.vue';
import ScenarioCover from '@/components/media/ScenarioCover.vue';
import ReadingRow from '@/components/library/ReadingRow.vue';
import { universeCharacterItems } from '@/components/library/universe-character-items';
import { useChatCard } from '@/composables/chat-card';
import { onText, useLoreRows } from '@/composables/lore-rows';
import { icons } from '@/design/icons';
import { useChatLoreStore, useChatStore, useCollectionsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const collections = useCollectionsStore();
const openInApp = useOpenInApp();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? '');
const { universeId, scenario, card, cardName, scenarioName, scenarioGone } = useChatCard(() => chatId.value);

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
    { name: 'Scenario', text: scene.value?.instruction ?? '' },
    { name: 'Scenario, after the messages', text: scene.value?.post_instruction ?? '' },
    { name: 'Example', text: card.value?.data?.example ?? '' },
  ].filter(({ text }) => text.trim() !== ''),
);
const openTexts = ref<Record<string, boolean>>({});
const characters = computed(() => universeCharacterItems(card.value));

const lore = useChatLoreStore();
const { rows } = useLoreRows();
watch(chatId, (id) => id && void lore.load(id), { immediate: true });
const instructionText = computed(() => {
  const sets = [...(card.value?.data?.instructions ?? []), ...(card.value?.data?.post_instructions ?? [])];
  const optional = sets.filter((set) => set.required !== true).length;
  const count = sets.length === 1 ? '1 instruction' : `${sets.length} instructions`;
  return optional > 0 ? `${count}, ${optional} optional` : count;
});
const panel = useChatPanelToggle();
function openHome(surface: string): void {
  if (surface === 'chat.lorebooks') void openInApp(chatLorebooksPath(chatId.value));
  else panel.showPanel(chatId.value, surface);
}
/** The other homes of what the chat plays. */
const elsewhere = computed(() => [
  { surface: 'chat.prompts', icon: icons.list, label: instructionText.value, title: 'Read and switch them in Prompts' },
  { surface: 'chat.lorebooks', icon: icons.book, label: `Lorebooks of this chat (${onText(rows.value)})`, title: 'Read, change and switch their entries' },
]);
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
          <p v-if="scenarioGone" data-card-scenario-gone class="m-0 text-sm wrap-anywhere text-warning">
            The card has no scenario of this name any more, so its instructions are not sent. Pick one with Change
            scenario in the chat menu.
          </p>
        </div>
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

      <ul data-card-elsewhere class="m-0 list-none divide-y divide-default rounded-lg border border-default p-0">
        <li v-for="line in elsewhere" :key="line.surface">
          <button
            type="button"
            class="touch-target flex w-full min-w-0 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
            :title="line.title"
            :data-card-open="line.surface"
            @click="openHome(line.surface)"
          >
            <UIcon :name="line.icon" class="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span class="min-w-0 flex-1 wrap-anywhere text-default">{{ line.label }}</span>
            <UIcon :name="icons.chevronRight" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
          </button>
        </li>
      </ul>

      <CardAbout :key="card.id" :card="card" />

      <div class="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted">
        <UButton
          label="Edit in library"
          size="sm"
          color="neutral"
          variant="link"
          class="touch-target px-0"
          data-card-edit
          @click="editCard"
        />
        <span>Changes the card for every chat that uses it.</span>
      </div>
    </template>
    <ReaderDialog v-model="reading" />
  </section>
</template>
