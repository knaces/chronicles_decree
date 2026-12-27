<script setup lang="ts">
// `chat.prompts` panel body: the instructions of the universe, the characters and the
// promptbook entries this chat uses, each to read and to switch for this chat.
// A switch saves at once and reaches the prompt with the next message.
import { computed, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useOpenInApp } from '@/app/open-in-app';
import ReadingRow from '@/components/library/ReadingRow.vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import { parseBooleanMapInput, withToggle } from '@/components/settings/chat-settings-helpers';
import { characterInstructions, useChatCharacters } from '@/composables/chat-characters';
import { useChatCard } from '@/composables/chat-card';
import { promptbookOptionLabel } from '@/composables/profile-form-helpers';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { icons } from '@/design/icons';
import { scenarioLabel, useChatStore, useCollectionsStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

type ToggleSetting = 'toggles.instructions' | 'toggles.promptbook';
interface PromptRow {
  /** What the toggle setting names it by. */
  key: string;
  name: string;
  text: string;
  /** Always part of the prompt: no switch. */
  required: boolean;
  /** On unless this chat says otherwise. */
  initial: boolean;
}

const chat = useChatStore();
const collections = useCollectionsStore();
const openInApp = useOpenInApp();
const toasts = useOutcomeToasts();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? '');
const { values, universeId, card } = useChatCard(() => chatId.value);

onMounted(() => void collections.ensureLoaded('promptbook'));
watch(
  universeId,
  (id) => {
    if (id) void collections.ensureLoaded('universes');
  },
  { immediate: true },
);

const characters = useChatCharacters(() => chatId.value);
const instructions = computed<PromptRow[]>(() =>
  [
    ...[...(card.value?.data?.instructions ?? []), ...(card.value?.data?.post_instructions ?? [])]
      .map((set) => ({ ...set, label: scenarioLabel(set.name) })),
    ...characterInstructions(characters.value),
  ].map((set) => ({
    key: set.name,
    name: set.label,
    text: set.instructions,
    required: set.required === true,
    initial: set.default_toggle !== false,
  })),
);
const entries = computed<PromptRow[]>(() => {
  const refs = values.value['promptbook.refs'];
  return (Array.isArray(refs) ? refs : []).flatMap((ref) => {
    const entry = collections.promptbookEntries.find(({ id, name }) => id === ref || name === ref);
    return entry
      ? [{ key: entry.id, name: promptbookOptionLabel(entry), text: entry.text, required: false, initial: true }]
      : [];
  });
});
const groups = computed(() => [
  {
    setting: 'toggles.instructions' as const,
    title: 'Instructions of the cards',
    empty: 'The universe and the characters have no instructions.',
    rows: instructions.value,
  },
  {
    setting: 'toggles.promptbook' as const,
    title: 'Promptbook entries',
    empty: 'This chat uses no promptbook entries.',
    rows: entries.value,
  },
]);

function isOn(setting: ToggleSetting, row: PromptRow): boolean {
  return row.required || (parseBooleanMapInput(values.value[setting])?.[row.key] ?? row.initial);
}

const open = ref<Record<string, boolean>>({});
// The switches of a kind share one setting, so they save one at a time.
const saving = ref('');

async function set(setting: ToggleSetting, row: PromptRow, on: boolean): Promise<void> {
  if (saving.value) return;
  saving.value = `${setting}:${row.key}`;
  try {
    const next = withToggle(values.value[setting], row.key, on, row.initial);
    const saved = next
      ? await chat.updateSettings({ [setting]: next })
      : await chat.updateSettings({}, { clear: [setting] });
    if (!saved) toasts.failed(chat.error?.message ?? `${row.name} could not be switched`);
  } finally {
    saving.value = '';
  }
}
</script>

<template>
  <section data-prompts-panel aria-label="Prompts" class="flex min-w-0 flex-col gap-4 p-3">
    <PanelEmpty v-if="!chatId" :icon="icons.list" title="No chat" text="Open a chat to see its prompts." />
    <template v-else>
      <section v-for="group in groups" :key="group.setting" class="min-w-0" :data-prompts-group="group.setting">
        <div class="flex min-h-7 min-w-0 items-center gap-2">
          <h2 class="m-0 min-w-0 flex-1 text-sm font-semibold text-highlighted">{{ group.title }}</h2>
          <UButton
            v-if="group.setting === 'toggles.promptbook'"
            label="Open promptbook"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            data-prompts-open-promptbook
            @click="openInApp('/library/promptbook')"
          />
        </div>
        <p v-if="group.rows.length === 0" class="m-0 text-sm text-muted">{{ group.empty }}</p>
        <div
          v-for="row in group.rows"
          :key="row.key"
          class="flex min-w-0 items-start gap-2"
          :data-prompt-row="row.key"
        >
          <ReadingRow
            class="flex-1"
            :name="row.name"
            :text="row.text"
            :labels="row.required ? ['Always on'] : []"
            :off="!isOn(group.setting, row)"
            :open="open[`${group.setting}:${row.key}`] === true"
            @update:open="open[`${group.setting}:${row.key}`] = $event"
          />
          <USwitch
            v-if="!row.required && chat.settings"
            size="sm"
            class="mt-3 shrink-0"
            :model-value="isOn(group.setting, row)"
            :loading="saving === `${group.setting}:${row.key}`"
            :disabled="saving !== ''"
            :aria-label="`Use ${row.name} in this chat`"
            title="Use in this chat"
            @update:model-value="set(group.setting, row, $event === true)"
          />
        </div>
      </section>
    </template>
  </section>
</template>
