<script setup lang="ts">
// `chat.prompts` panel body, for quick access: a switch for every instruction and
// promptbook entry this chat may leave out, then those that are always on, folded.
// Chat settings hold the details and the choice of promptbook entries.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { chatSettingsPath } from '@/app/chat-route';
import { useOpenInApp } from '@/app/open-in-app';
import ReadingRow from '@/components/library/ReadingRow.vue';
import AskedTwice from '@/components/panels/AskedTwice.vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { useChatPrompts } from '@/composables/chat-prompts';
import type { PromptRow } from '@/composables/chat-prompts';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const openInApp = useOpenInApp();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? '');
const prompts = useChatPrompts(() => chatId.value);
const { instructions, entries, canChange } = prompts;

const groups = computed(() =>
  [
    { id: 'toggles.instructions', title: 'Instructions of the cards', rows: instructions.value.filter((row) => !row.required) },
    { id: 'toggles.promptbook', title: 'Promptbook entries', rows: entries.value.filter((row) => !row.gone) },
  ].filter(({ rows }) => rows.length > 0),
);
const always = computed(() => instructions.value.filter((row) => row.required));
const alwaysText = computed(() => always.value.map(({ text }) => text).join('\n\n'));

const alwaysOpen = ref(false);
const open = ref<Record<string, boolean>>({});
const id = (row: PromptRow): string => `${row.setting}:${row.key}`;
</script>

<template>
  <section data-prompts-panel aria-label="Prompts" class="flex min-w-0 flex-col gap-4 p-3">
    <PanelEmpty v-if="!chatId" :icon="icons.list" title="No chat" text="Open a chat to see its prompts." />
    <template v-else>
      <AskedTwice :chat-id="chatId" />
      <section v-for="group in groups" :key="group.id" class="min-w-0" :data-prompts-group="group.id">
        <h2 class="m-0 text-sm font-semibold text-highlighted">{{ group.title }}</h2>
        <ReadingRow
          v-for="row in group.rows"
          :key="row.key"
          :data-prompt-row="row.key"
          :name="row.name"
          :text="row.text"
          :off="!prompts.isOn(row)"
          switchable
          :saving="prompts.isSaving(row)"
          :disabled="!canChange"
          :open="open[id(row)] === true"
          @update:open="open[id(row)] = $event"
          @switch="prompts.set(row, $event)"
        />
      </section>
      <p v-if="groups.length === 0" class="m-0 text-sm text-muted">Nothing here can be switched off.</p>

      <UCollapsible v-if="always.length > 0" v-model:open="alwaysOpen" data-prompts-always class="min-w-0">
        <button
          type="button"
          class="touch-target flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
        >
          <UIcon
            :name="icons.chevronRight"
            class="size-4 shrink-0 text-muted transition-transform"
            :class="alwaysOpen && 'rotate-90'"
            aria-hidden="true"
          />
          <span class="min-w-0 flex-1 text-sm font-semibold text-highlighted">Always on ({{ always.length }})</span>
          <span class="flex shrink-0 items-center gap-1 text-meta text-muted"><TokenCount compact :text="alwaysText" /> tokens</span>
        </button>
        <template #content>
          <ReadingRow
            v-for="row in always"
            :key="row.key"
            :data-prompt-row="row.key"
            :name="row.name"
            :text="row.text"
            :open="open[id(row)] === true"
            @update:open="open[id(row)] = $event"
          />
        </template>
      </UCollapsible>

      <p class="m-0 text-meta text-muted">
        {{ entries.length === 0 ? 'No promptbook entries in this chat. Add them in' : 'Details, and which promptbook entries this chat has, are in' }}
        <UButton
          label="Chat settings"
          variant="link"
          size="xs"
          class="hit-target p-0 align-baseline text-meta underline"
          data-prompts-settings
          @click="openInApp(chatSettingsPath(chatId, 'prompts'))"
        />
      </p>
    </template>
  </section>
</template>
